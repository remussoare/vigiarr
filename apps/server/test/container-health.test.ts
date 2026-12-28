import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/index.js';
import { recordEvent } from '../src/events/store.js';
import { containerAlerts, containerHistory, logFindings, sampleContainers } from '../src/server/docker/health.js';

const MIN = 60_000, H = 60 * MIN, D = 24 * H;
const run = (name: string, cpu: number, mem: number) => ({ name, state: 'running' as const, stats: { cpuPercent: cpu, memBytes: mem, memLimit: 16e9, rxBps: 0, txBps: 0 } });

describe('container health', () => {
  it('restarts in 24 h and 7 days from the recorded crashes', () => {
    const db = openDb(':memory:');
    const now = 10 * D;
    for (const t of [now - 2 * H, now - 5 * H, now - 3 * D]) recordEvent(db, { type: 'container.died', target: 'sonarr', severity: 'warning' }, t);
    const a = containerAlerts(db, [run('sonarr', 1, 100e6)], {}, now).sonarr;
    expect(a.restarts24h).toBe(2);
    expect(a.restarts7d).toBe(3);
    expect(a.lastCrashAt).toBe(now - 2 * H);
    expect(a.alerts.map((x) => x.kind)).toContain('restarts');
    expect(containerAlerts(db, [run('radarr', 1, 100e6)], {}, now).radarr.lastCrashAt).toBeNull();
  });
  it('abnormal RAM: double its 7-day average and more than 256 MB', () => {
    const db = openDb(':memory:');
    const now = 10 * D;
    for (let i = 1; i <= 50; i++) sampleContainers(db, [run('immich', 5, 800e6)], now - i * 30 * MIN);
    expect(containerAlerts(db, [run('immich', 5, 1.9e9)], {}, now).immich.alerts.map((x) => x.kind)).toContain('ram');
    expect(containerAlerts(db, [run('immich', 5, 900e6)], {}, now).immich.alerts).toEqual([]);
  });
  it('sustained high CPU: more than 80 % on average over the last 15 min', () => {
    const db = openDb(':memory:');
    const now = 10 * D;
    for (const m of [5, 10, 14]) sampleContainers(db, [run('jellyfin', 95, 500e6)], now - m * MIN);
    expect(containerAlerts(db, [run('jellyfin', 95, 500e6)], {}, now).jellyfin.alerts.map((x) => x.kind)).toContain('cpu');
  });
  it('logs: large size or no limit, and repeated errors', () => {
    const db = openDb(':memory:');
    const a = containerAlerts(db, [run('jellyfin', 1, 1e8)], { jellyfin: { sizeBytes: 150e6, limited: false, errors: { 'permission denied': 7, 'no space left': 1 } } }, 0).jellyfin.alerts;
    expect(a.find((x) => x.kind === 'log_size')?.title).toMatch(/log/);
    expect(a.find((x) => x.kind === 'log_errors')?.title).toMatch(/permission denied/);
    expect(a.find((x) => x.kind === 'log_errors')?.title).not.toMatch(/no space/);
  });
  it('looks for typical errors in the log lines', () => {
    expect(logFindings(['EACCES: Permission denied, open /config', 'ok', 'write failed: No space left on device', 'permission denied'])).toEqual({ 'permission denied': 2, 'no space left': 1 });
  });
  it('CPU/RAM history of a container; anything older than 7 days is deleted', () => {
    const db = openDb(':memory:');
    const now = 20 * D;
    sampleContainers(db, [run('sonarr', 2, 300e6)], now - 8 * D);
    sampleContainers(db, [run('sonarr', 3, 310e6)], now - H);
    sampleContainers(db, [run('sonarr', 4, 320e6)], now);
    expect(containerHistory(db, 'sonarr', '24h', now)).toEqual([{ at: now - H, cpu: 3, mem: 310e6 }, { at: now, cpu: 4, mem: 320e6 }]);
    expect(containerHistory(db, 'sonarr', '7d', now)).toHaveLength(2);
  });
});

describe('periodic check and routes', () => {
  it('checks the logs: file size (via the server mount), limit and repeated errors', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { scanLogs } = await import('../src/server/docker/health.js');
    const { demoDocker } = await import('./docker-fixtures.js');
    const root = mkdtempSync(join(tmpdir(), 'hostroot-'));
    mkdirSync(join(root, 'var/lib/docker/containers/aaa'), { recursive: true });
    writeFileSync(join(root, 'var/lib/docker/containers/aaa/aaa-json.log'), Buffer.alloc(2048));
    const docker = demoDocker();
    const [c] = await docker.listContainers();
    (docker as any).containers.get(c.Id).inspect = { HostConfig: { LogConfig: { Type: 'json-file', Config: {} } } };
    const ins = await docker.inspectContainer(c.Id);
    (ins as any).LogPath = '/var/lib/docker/containers/aaa/aaa-json.log';
    docker.inspectContainer = async () => ins;
    const info = await scanLogs(docker, root);
    const name = c.Names[0].replace('/', '');
    expect(info[name]).toMatchObject({ sizeBytes: 2048, limited: false });
    expect(info[name].errors).toEqual({});
  });
  it('GET /api/server/containers/health and /history (family users included)', async () => {
    const { withUsers, loginCookie, FAMILY_PASS } = await import('./auth-helpers.js');
    const { demoDocker } = await import('./docker-fixtures.js');
    const ctx = await withUsers();
    ctx.deps.docker = demoDocker();
    const { buildApp } = await import('../src/app.js');
    const app = await buildApp(ctx.deps);
    recordEvent(ctx.deps.db, { type: 'container.died', target: 'sonarr', severity: 'warning' }, Date.now() - H);
    recordEvent(ctx.deps.db, { type: 'container.died', target: 'sonarr', severity: 'warning' }, Date.now() - 2 * H);
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    const r = await app.inject({ method: 'GET', url: '/api/server/containers/health', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json().sonarr).toMatchObject({ restarts24h: 2 });
    const h = await app.inject({ method: 'GET', url: '/api/server/containers/sonarr/history?range=24h', headers: { cookie } });
    expect(h.statusCode).toBe(200);
    expect(Array.isArray(h.json())).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/api/server/containers/sonarr/history?range=1y', headers: { cookie } })).statusCode).toBe(400);
  });
});
