import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS, loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { activityRuns, maintenanceRuns } from '../src/db/schema.js';
import { activityFeed, flushActivity, publishActivity, publishActivityNow, reconcileActivityRuns, scheduledJobs, startActivityRun, sweepStaleActivity } from '../src/server/activity/store.js';
import { saveSettings } from '../src/settings/store.js';
import { createMaintenance } from '../src/server/maintenance/scheduler.js';

const DAY = 86_400_000;
const NOW = 50_000_000;

function hostSys() {
  const d = mkdtempSync(join(tmpdir(), 'sys-'));
  for (const b of ['sda', 'sdb', 'nvme0n1']) mkdirSync(join(d, 'block', b), { recursive: true });
  return d;
}

describe('activity store', () => {
  it('steps in order, closing and guard against a second close', async () => {
    let now = NOW;
    const { deps } = await makeApp({ clock: () => now });
    const run = startActivityRun(deps, { kind: 'update', target: 'container:sonarr', userId: 1, by: 'admin' });
    run.step('Download the new image');
    run.step('Stop sonarr');
    let row = deps.db.select().from(activityRuns).get()!;
    expect(row.status).toBe('running');
    expect(row.steps).toEqual([
      { label: 'Download the new image', at: NOW, ok: true },
      { label: 'Stop sonarr', at: NOW, ok: null },
    ]);
    run.done();
    row = deps.db.select().from(activityRuns).get()!;
    expect(row.status).toBe('passed');
    expect(row.finishedAt).toBe(NOW);
    expect(row.steps!.every((s) => s.ok)).toBe(true);
    now += 1000;
    run.done();
    run.fail('tarde');
    expect(deps.db.select().from(activityRuns).get()!.finishedAt).toBe(NOW);
  });

  it('failure: marks the step and saves the error; 30-day retention', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    deps.db.insert(activityRuns).values({ kind: 'clean', target: 'docker', status: 'passed', startedAt: NOW - 31 * DAY }).run();
    const run = startActivityRun(deps, { kind: 'delete', target: 'container:x', userId: 1, by: 'admin' });
    run.step('Delete x');
    run.fail('Docker returned an error');
    const rows = deps.db.select().from(activityRuns).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'failed', error: 'Docker returned an error' });
    expect(rows[0].steps).toEqual([{ label: 'Delete x', at: NOW, ok: false }]);
  });

  it('publishes to activity.now only if there are subscribers: the full feed to the administrator and a sanitised one to family users', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    const sent: { topic: string; payload: unknown; audience?: string }[] = [];
    const hub = { publish: (topic: string, payload: unknown, audience?: string) => void sent.push({ topic, payload, audience }), hasSubscribers: () => false, add: () => { throw new Error('no'); }, remove: () => undefined, size: () => 0 };
    startActivityRun({ ...deps, hub }, { kind: 'clean', target: 'docker', userId: null, by: null });
    flushActivity({ ...deps, hub });
    expect(sent).toHaveLength(0);
    const hub2 = { ...hub, hasSubscribers: () => true };
    publishActivityNow({ ...deps, hub: hub2 });
    expect(sent.map((m) => m.audience).sort()).toEqual(['admin', 'family']);
    expect(sent.every((m) => m.topic === 'activity.now')).toBe(true);
    const feed = sent.find((m) => m.audience === 'admin')!.payload as { running: { title: string }[]; scheduled: unknown[]; history: unknown[] };
    expect(feed.running[0].title).toBe('Docker cleanup');
    expect(feed.scheduled).toHaveLength(5);
    // By default family users only see Home and Media: a Docker cleanup does not reach them.
    const fam = sent.find((m) => m.audience === 'family')!.payload as { running: unknown[]; scheduled: unknown[] };
    expect(fam.running).toHaveLength(0);
    expect(fam.scheduled).toHaveLength(0);
  });

  it('merges the publications of one action (start, step and end) into one', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    const sent: string[] = [];
    const hub = { publish: (t: string) => void sent.push(t), hasSubscribers: () => true, add: () => { throw new Error('no'); }, remove: () => undefined, size: () => 0 };
    const d = { ...deps, hub };
    const run = startActivityRun(d, { kind: 'casa', target: 'casa:x', userId: 1, by: 'admin', details: { title: 'X · Encender' } });
    run.step('Encender');
    run.done();
    expect(sent).toHaveLength(0);
    flushActivity(d);
    expect(sent).toHaveLength(2); // admin + family, once each
    flushActivity(d);
    expect(sent).toHaveLength(2);
  });
});

describe('activity feed', () => {
  it('mixes actions and launches, paginates the history and describes the scheduled ones', async () => {
    let now = NOW;
    const { deps } = await makeApp({ clock: () => now });
    const a = startActivityRun(deps, { kind: 'update', target: 'container:sonarr', userId: 1, by: 'admin' });
    a.step('Download the new image');
    a.done();
    now += 1000;
    const b = startActivityRun(deps, { kind: 'rollback', target: 'container:sonarr', userId: 1, by: 'admin' });
    b.fail('sin respaldo');
    deps.db.insert(activityRuns).values({ kind: 'clean', target: 'docker', status: 'passed', by: 'admin', startedAt: NOW - 2 * DAY, finishedAt: NOW - 2 * DAY + 1000 }).run();
    const feed = activityFeed({ db: deps.db }, 'admin', { historyLimit: 2 });
    expect(feed.running).toHaveLength(0);
    expect(feed.history.map((h) => h.title)).toEqual(['sonarr · Roll back to the previous version', 'sonarr · Update']);
    expect(feed.more).toBe(true);
    const older = activityFeed({ db: deps.db }, 'admin', { historyLimit: 10, before: NOW + 2000 });
    expect(older.history.map((h) => h.title)).toEqual(['sonarr · Roll back to the previous version', 'sonarr · Update', 'Docker cleanup']);
    expect(older.more).toBe(false);
    const jobs = scheduledJobs({ db: deps.db });
    expect(jobs.map((j) => j.key)).toEqual(['smart_short', 'smart_long', 'raid_check', 'updates', 'smart_read']);
    expect(jobs[0]).toMatchObject({ title: 'SMART short test', active: true });
    expect(jobs[2]).toMatchObject({ title: 'RAID check', active: false, nextAt: null });
  });
});

describe('GET /api/server/activity', () => {
  it('family users see it if the administrator opens Docker to them; an update leaves its steps in the history', async () => {
    const docker = demoDocker();
    docker.self = 'ddd444ddd444';
    const { app, deps } = await makeApp({ docker, clock: () => NOW });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const admin = await adminCookie(app);
    const family = await loginCookie(app, 'ana', FAMILY_PASS);
    const r = await app.inject({ method: 'POST', url: '/api/admin/docker/containers/sonarr/update', headers: { cookie: admin } });
    expect(r.statusCode).toBe(204);
    // By default family users only see Home and Media: Docker stays out until it is opened in Settings.
    expect((await app.inject({ method: 'GET', url: '/api/server/activity', headers: { cookie: family } })).json().history).toHaveLength(0);
    saveSettings(deps.db, { activityFamily: ['docker'] });
    const feed = await app.inject({ method: 'GET', url: '/api/server/activity', headers: { cookie: family } });
    expect(feed.statusCode).toBe(200);
    const body = feed.json();
    expect(body.history[0]).toMatchObject({ kind: 'update', title: 'sonarr · Update', status: 'passed', by: 'admin' });
    expect(body.history[0].steps.map((s: { label: string }) => s.label)).toEqual([
      'Download the new image', 'Save a copy of the old image', 'Stop sonarr', 'Rename the old one',
      'Create the new container', 'Start', 'Delete the old container', 'Check the version',
    ]);
    const fail = await app.inject({ method: 'GET', url: '/api/server/activity?before=1', headers: { cookie: family } });
    expect(fail.json().history).toHaveLength(0);
  });

  it('an update that fails is recorded as failed with its error', async () => {
    const docker = demoDocker();
    docker.self = 'ddd444ddd444';
    docker.failNext('createContainer');
    const { app, deps } = await makeApp({ docker, clock: () => NOW });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const admin = await adminCookie(app);
    expect((await app.inject({ method: 'POST', url: '/api/admin/docker/containers/sonarr/update', headers: { cookie: admin } })).statusCode).toBe(502);
    const body = (await app.inject({ method: 'GET', url: '/api/server/activity', headers: { cookie: admin } })).json();
    expect(body.history[0]).toMatchObject({ kind: 'update', status: 'failed' });
    expect(typeof body.history[0].error).toBe('string');
    expect(body.history[0].steps.at(-1).ok).toBe(false);
  });
});

describe('maintenance and activity', () => {
  it('launching a test publishes its start and the SMART reading is recorded', async () => {
    const docker = demoDocker();
    docker.self = 'ddd444ddd444';
    const { deps } = await makeApp({
      docker, clock: () => NOW,
      config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], hostSys: hostSys(), hostProc: '/nada' },
    });
    const sent: string[] = [];
    const hub = { publish: (t: string) => void sent.push(t), hasSubscribers: () => true, add: () => { throw new Error('no'); }, remove: () => undefined, size: () => 0 };
    const m = createMaintenance({ ...deps, hub });
    await m.startSmartTest('sda', 'short');
    flushActivity({ ...deps, hub });
    expect(sent).toContain('activity.now');
    const feed = activityFeed({ db: deps.db }, 'admin');
    expect(feed.running.map((r) => r.title)).toContain('SMART short test · sda');
    await m.refreshSmart();
    expect(feed.running).toHaveLength(1);
    const read = activityFeed({ db: deps.db }, 'admin');
    expect(read.scheduled.find((j) => j.key === 'smart_read')!.lastStatus).toBe('passed');
  });
});

describe('log robustness', () => {
  it('a late step is not added to a run that has already finished', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    const run = startActivityRun(deps, { kind: 'update', target: 'container:x', userId: 1, by: 'admin' });
    run.step('Uno');
    run.fail('Docker returned an error');
    run.step('Tardío');
    const row = deps.db.select().from(activityRuns).get()!;
    expect(row.steps!.map((s) => s.label)).toEqual(['Uno']);
    expect(row.steps![0].ok).toBe(false);
  });

  it('pruning is not repeated at every start (at most once per hour)', async () => {
    let now = NOW;
    const { deps } = await makeApp({ clock: () => now });
    startActivityRun(deps, { kind: 'clean', target: 'docker', userId: 1, by: 'admin' }).done();
    deps.db.insert(activityRuns).values({ kind: 'clean', target: 'docker', status: 'passed', startedAt: now - 40 * DAY }).run();
    startActivityRun(deps, { kind: 'clean', target: 'docker', userId: 1, by: 'admin' }).done();
    expect(deps.db.select().from(activityRuns).all()).toHaveLength(3);
    now += 3600_000 + 1;
    startActivityRun(deps, { kind: 'clean', target: 'docker', userId: 1, by: 'admin' }).done();
    expect(deps.db.select().from(activityRuns).all()).toHaveLength(3);
  });

  it('pruning also cleans maintenance_runs older than 30 days', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    deps.db.insert(maintenanceRuns).values([
      { task: 'smart_short', target: 'sda', startedAt: NOW - 31 * DAY, status: 'passed' },
      { task: 'smart_short', target: 'sda', startedAt: NOW - DAY, status: 'passed' },
    ]).run();
    startActivityRun(deps, { kind: 'clean', target: 'docker', userId: 1, by: 'admin' });
    expect(deps.db.select().from(maintenanceRuns).all()).toHaveLength(1);
  });

  it('the sweep marks as "no response" whatever has been running too long', async () => {
    let now = NOW;
    const { deps } = await makeApp({ clock: () => now });
    const casa = startActivityRun(deps, { kind: 'casa', target: 'casa:x', userId: 1, by: 'admin', details: { title: 'X · Encender' } });
    casa.step('Encender');
    const build = startActivityRun(deps, { kind: 'project_build', target: 'project:p', userId: 1, by: 'admin' });
    now += 10 * 60_000;
    expect(sweepStaleActivity(deps)).toBe(1);
    const rows = deps.db.select().from(activityRuns).all();
    expect(rows.find((r) => r.kind === 'casa')).toMatchObject({ status: 'failed', error: 'No response', finishedAt: now });
    expect(rows.find((r) => r.kind === 'casa')!.steps![0].ok).toBe(false);
    expect(rows.find((r) => r.kind === 'project_build')!.status).toBe('running');
    casa.done();
    expect(deps.db.select().from(activityRuns).all().find((r) => r.kind === 'casa')!.status).toBe('failed');
    now += 2 * 3600_000;
    expect(sweepStaleActivity(deps)).toBe(1);
    build.done();
  });

  it('on startup, a SMART reading that was left running is closed with no result', async () => {
    const docker = demoDocker();
    const { deps } = await makeApp({ docker, clock: () => NOW });
    deps.db.insert(maintenanceRuns).values({ task: 'smart_read', target: 'discos', startedAt: NOW - 1000, status: 'running' }).run();
    await reconcileActivityRuns({ ...deps, docker });
    const r = deps.db.select().from(maintenanceRuns).get()!;
    expect(r.status).toBe('unknown');
    expect(r.details).toMatchObject({ note: 'No result (the server restarted)' });
  });

  it('a running smart_read past its deadline is closed in poll()', async () => {
    const docker = demoDocker();
    const { deps } = await makeApp({
      docker, clock: () => NOW,
      config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], hostSys: hostSys(), hostProc: '/nada' },
    });
    deps.db.insert(maintenanceRuns).values({ task: 'smart_read', target: 'discos', startedAt: NOW - 2 * 3600_000, status: 'running' }).run();
    await createMaintenance(deps).poll();
    expect(deps.db.select().from(maintenanceRuns).get()!.status).toBe('unknown');
  });
});

describe('feed: cursor pagination and bounded queries', () => {
  it('does not lose rows with the same time when paginating (cursor startedAt + id)', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    const rows = Array.from({ length: 5 }, () => ({ kind: 'clean' as const, target: 'docker', status: 'passed' as const, startedAt: NOW, finishedAt: NOW + 1 }));
    deps.db.insert(activityRuns).values(rows).run();
    deps.db.insert(maintenanceRuns).values([
      { task: 'smart_short', target: 'sda', startedAt: NOW, status: 'passed' },
      { task: 'smart_short', target: 'sdb', startedAt: NOW, status: 'passed' },
    ]).run();
    const seen: string[] = [];
    let cursor: { before: number; beforeId: string } | undefined;
    for (let i = 0; i < 10; i++) {
      const f = activityFeed({ db: deps.db }, 'admin', { historyLimit: 2, ...cursor });
      seen.push(...f.history.map((h) => h.id));
      if (!f.more) break;
      const last = f.history[f.history.length - 1];
      cursor = { before: last.startedAt, beforeId: last.id };
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
  });

  it('the history uses LIMIT in SQL: the feed does not read all the rows', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    deps.db.insert(activityRuns).values(Array.from({ length: 300 }, (_, i) => ({ kind: 'clean' as const, target: 'docker', status: 'passed' as const, startedAt: NOW - i }))).run();
    const sqls: string[] = [];
    const orig = deps.db.$client.prepare.bind(deps.db.$client);
    (deps.db.$client as unknown as { prepare: unknown }).prepare = (q: string) => (sqls.push(q), orig(q));
    const f = activityFeed({ db: deps.db }, 'admin', { historyLimit: 20 });
    (deps.db.$client as unknown as { prepare: unknown }).prepare = orig;
    expect(f.history).toHaveLength(20);
    expect(f.more).toBe(true);
    expect(sqls.filter((q) => /from "?(activity_runs|maintenance_runs)"?/i.test(q) && /limit/i.test(q)).length).toBeGreaterThanOrEqual(2);
    expect(sqls.some((q) => /from "?activity_runs"?/i.test(q) && !/limit|where/i.test(q))).toBe(false);
  });

  it('"in progress" comes from its own query and does not depend on the history limit', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    startActivityRun(deps, { kind: 'update', target: 'container:a', userId: 1, by: 'admin' });
    deps.db.insert(activityRuns).values(Array.from({ length: 30 }, (_, i) => ({ kind: 'clean' as const, target: 'docker', status: 'passed' as const, startedAt: NOW + 1 + i }))).run();
    const f = activityFeed({ db: deps.db }, 'admin', { historyLimit: 5 });
    expect(f.running.map((r) => r.title)).toEqual(['a · Update']);
    expect(f.history).toHaveLength(5);
  });
});

describe('feed for family users', () => {
  async function seed() {
    const { deps } = await makeApp({ clock: () => NOW });
    const casa = startActivityRun(deps, { kind: 'casa', target: 'casa:l', userId: 2, by: 'ana', details: { title: 'Salón · Encender' } });
    casa.step('Encender');
    casa.fail('Home Assistant no ha respondido', { error: 'ECONNREFUSED 10.0.0.5:8123' });
    const proj = startActivityRun(deps, { kind: 'project_deploy', target: 'project:web', userId: 1, by: 'admin' });
    proj.step('Validando configuración');
    proj.fail('The project could not be deployed', { logTail: 'SECRETO=abc\nerror: boom', error: 'yaml: línea 3' });
    const media = startActivityRun(deps, { kind: 'media', target: 'media:requests', userId: 1, by: 'admin', details: { title: 'Pedir en Seerr' } });
    media.done();
    deps.db.insert(maintenanceRuns).values({ task: 'smart_short', target: 'sda', startedAt: NOW, finishedAt: NOW + 5, status: 'failed', details: { by: 'programado', error: '{"smartctl":"raw"}' } }).run();
    return deps;
  }

  it('by default only sees Home and Media, without details or raw outputs', async () => {
    const deps = await seed();
    const f = activityFeed({ db: deps.db }, 'family');
    expect(f.history.map((h) => h.title).sort()).toEqual(['Pedir en Seerr', 'Salón · Encender']);
    expect(f.scheduled).toEqual([]);
    const json = JSON.stringify(f);
    expect(json).not.toContain('ECONNREFUSED');
    expect(json).not.toContain('SECRETO');
    expect(json).not.toContain('logTail');
    expect(f.history.find((h) => h.title === 'Salón · Encender')).toMatchObject({ error: 'Home Assistant no ha respondido', details: null });
  });

  it('the administrator sees everything, with the technical detail', async () => {
    const deps = await seed();
    const f = activityFeed({ db: deps.db }, 'admin');
    expect(f.history).toHaveLength(4);
    const proj = f.history.find((h) => h.kind === 'project_deploy')!;
    expect(proj.error).toBe('The project could not be deployed');
    expect(proj.details).toMatchObject({ logTail: 'SECRETO=abc\nerror: boom', error: 'yaml: línea 3' });
  });

  it('what family users see depends on the activityFamily setting', async () => {
    const deps = await seed();
    saveSettings(deps.db, { activityFamily: ['proyectos', 'servidor'] });
    const f = activityFeed({ db: deps.db }, 'family');
    expect(f.history.map((h) => h.kind).sort()).toEqual(['project_deploy', 'smart_short']);
    expect(f.scheduled).toHaveLength(5);
    const json = JSON.stringify(f);
    expect(json).not.toContain('SECRETO');
    expect(json).not.toContain('smartctl');
    expect(json).not.toContain('yaml: línea 3');
    saveSettings(deps.db, { activityFamily: [] });
    const none = activityFeed({ db: deps.db }, 'family');
    expect(none.history).toHaveLength(0);
    expect(none.running).toHaveLength(0);
  });

  it('self-update counts as Server and not as Docker', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    startActivityRun(deps, { kind: 'update', target: 'container:vigiarr', userId: 1, by: 'admin' }).done();
    startActivityRun(deps, { kind: 'update', target: 'container:sonarr', userId: 1, by: 'admin' }).done();
    saveSettings(deps.db, { activityFamily: ['docker'] });
    expect(activityFeed({ db: deps.db }, 'family').history.map((h) => h.title)).toEqual(['sonarr · Update']);
    saveSettings(deps.db, { activityFamily: ['servidor'] });
    expect(activityFeed({ db: deps.db }, 'family').history.map((h) => h.title)).toEqual(['vigiarr · Update']);
  });

  it('GET /api/server/activity: family users get no raw outputs or errors and pagination is respected', async () => {
    const { app, deps } = await makeApp({ clock: () => NOW });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const admin = await adminCookie(app);
    const family = await loginCookie(app, 'ana', FAMILY_PASS);
    const casa = startActivityRun(deps, { kind: 'casa', target: 'casa:l', userId: 2, by: 'ana', details: { title: 'Salón · Encender' } });
    casa.fail('Home Assistant no ha respondido', { error: 'ECONNREFUSED', logTail: 'xyz' });
    startActivityRun(deps, { kind: 'clean', target: 'docker', userId: 1, by: 'admin' }).done();
    const fam = (await app.inject({ method: 'GET', url: '/api/server/activity', headers: { cookie: family } })).json();
    expect(fam.history.map((h: { title: string }) => h.title)).toEqual(['Salón · Encender']);
    expect(JSON.stringify(fam)).not.toMatch(/ECONNREFUSED|logTail/);
    const adm = (await app.inject({ method: 'GET', url: '/api/server/activity', headers: { cookie: admin } })).json();
    expect(adm.history).toHaveLength(2);
    const last = adm.history[0];
    const page = (await app.inject({ method: 'GET', url: `/api/server/activity?before=${last.startedAt}&beforeId=${last.id}`, headers: { cookie: admin } })).json();
    expect(page.history.map((h: { id: string }) => h.id)).toEqual([adm.history[1].id]);
  });
});

describe('prepared errors and neutral states', () => {
  it('a test that is not launched stays neutral, with Spanish text and the technical detail separate', async () => {
    const docker = demoDocker();
    docker.self = 'ddd444ddd444';
    docker.oneShot = () => ({ exitCode: 2, output: 'smartctl: /dev/sda: Permission denied (secreto)' });
    const { deps } = await makeApp({
      docker, clock: () => NOW,
      config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], hostSys: hostSys(), hostProc: '/nada' },
    });
    await createMaintenance(deps).startSmartTest('sda', 'short');
    const adm = activityFeed({ db: deps.db }, 'admin');
    expect(adm.history[0]).toMatchObject({ status: 'neutral', statusLabel: 'Could not be started', error: 'The test could not be started' });
    expect(adm.history[0].details).toMatchObject({ detail: expect.stringContaining('Permission denied') });
    expect(adm.scheduled.find((j) => j.key === 'smart_short')!.lastStatus).toBe('neutral');
    saveSettings(deps.db, { activityFamily: ['servidor'] });
    expect(JSON.stringify(activityFeed({ db: deps.db }, 'family'))).not.toContain('Permission denied');
  });

  it('a test that runs out of time ends as "No result in time", not as a failure', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    deps.db.insert(maintenanceRuns).values({ task: 'smart_long', target: 'sda', startedAt: NOW - DAY, finishedAt: NOW, status: 'unknown' }).run();
    expect(activityFeed({ db: deps.db }, 'admin').history[0]).toMatchObject({ status: 'neutral', statusLabel: 'No result in time' });
  });

  it('the "Scheduled" times come from the injected clock, not from Date.now()', async () => {
    const { deps } = await makeApp({ clock: () => NOW });
    const a = scheduledJobs({ db: deps.db, clock: () => 0 }).find((j) => j.key === 'smart_short')!;
    const b = scheduledJobs({ db: deps.db, clock: () => 10 * DAY }).find((j) => j.key === 'smart_short')!;
    expect(a.nextAt).not.toBeNull();
    expect(b.nextAt! - a.nextAt!).toBe(10 * DAY);
    expect(activityFeed({ db: deps.db, clock: () => 0 }, 'admin').tz).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('PUT /api/admin/settings saves activityFamily only for administrators and validates the categories', async () => {
    const { app, deps } = await makeApp({ clock: () => NOW });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const admin = await adminCookie(app);
    const family = await loginCookie(app, 'ana', FAMILY_PASS);
    const put = (cookie: string, body: unknown) => app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie }, payload: body as object });
    expect((await put(admin, { activityFamily: ['servidor', 'casa'] })).json().activityFamily).toEqual(['servidor', 'casa']);
    expect((await put(admin, { activityFamily: ['otra'] })).statusCode).toBe(400);
    expect((await put(family, { activityFamily: ['docker'] })).statusCode).toBe(403);
    expect(deps.db && (await app.inject({ method: 'GET', url: '/api/admin/settings', headers: { cookie: admin } })).json().activityFamily).toEqual(['servidor', 'casa']);
  });
});
