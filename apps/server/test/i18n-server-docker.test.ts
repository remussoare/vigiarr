import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { openDb } from '../src/db/index.js';
import { setLanguage } from '../src/i18n/index.js';
import { activityRuns, raidState } from '../src/db/schema.js';
import { activityFeed, scheduledJobs, startActivityRun } from '../src/server/activity/store.js';
import { evaluateSmart, type SmartReading } from '../src/server/glances/smart.js';
import { readRaid, trackRaidCheck } from '../src/server/glances/raid.js';
import { probe } from '../src/connections/probes.js';

afterEach(() => setLanguage('en'));

const H = (c: string) => [join(import.meta.dirname, 'fixtures/host', c, 'proc'), join(import.meta.dirname, 'fixtures/host', c, 'sys')] as const;
const base: SmartReading = { device: 'sda', model: 'WD', passed: true, tempC: 34, powerOnHours: 100, reallocated: 0, pending: 0, uncorrectable: 0 };

describe('server texts in Spanish (Docker, activity, disks, probes)', () => {
  it('activity: titles, steps and scheduled tasks in the active language', () => {
    const db = openDb(':memory:');
    const deps = { db, clock: () => 1_000 };
    setLanguage('es');
    const run = startActivityRun(deps, { kind: 'update', target: 'container:sonarr', userId: 1, by: 'admin' });
    run.done();
    expect(activityFeed(deps, 'admin').history[0].title).toBe('sonarr · Actualizar');
    const jobs = scheduledJobs(deps);
    expect(jobs[0]).toMatchObject({ title: 'Test corto SMART', cadence: 'cada día a las 03:00' });
    expect(jobs[4].cadence).toBe('cada 6 h');
    // The title is computed on read: changing the language changes what is already stored.
    setLanguage('en');
    expect(activityFeed(deps, 'admin').history[0].title).toBe('sonarr · Update');
    expect(db.select().from(activityRuns).all()).toHaveLength(1);
  });

  it('SMART: reasons in Spanish and counters that go up flagged separately', () => {
    const db = openDb(':memory:');
    evaluateSmart(db, [{ ...base, reallocated: 2 }], 1);
    setLanguage('es');
    const h = evaluateSmart(db, [{ ...base, reallocated: 8, tempC: 60 }], 2)[0];
    expect(h.reasons).toEqual(['8 sectores reasignados (antes 2)', 'temperatura 60 °C']);
    expect(h.increased).toEqual(['8 sectores reasignados (antes 2)']);
  });

  it('RAID: the result is stored as a code and translated on read (old rows too)', () => {
    const db = openDb(':memory:');
    trackRaidCheck(db, readRaid(...H('comprobando')), 1000);
    setLanguage('es');
    expect(trackRaidCheck(db, readRaid(...H('correcto')), 2000)[0]).toMatchObject({ lastCheckResult: 'sin errores', lastCheckFailed: false });
    expect(db.select().from(raidState).all()[0].lastCheckResult).toBe('ok');
    db.update(raidState).set({ lastCheckResult: '4 incoherencias' }).run();
    expect(trackRaidCheck(db, readRaid(...H('correcto')), 3000)[0]).toMatchObject({ lastCheckResult: '4 incoherencias', lastCheckFailed: true });
    setLanguage('en');
    expect(trackRaidCheck(db, readRaid(...H('correcto')), 3000)[0].lastCheckResult).toBe('4 mismatches');
  });

  it('probes: the detail comes out in the panel language', async () => {
    const f = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;
    setLanguage('es');
    expect(await probe('homeassistant', { url: 'http://ha:8123', apiKey: 'x' }, f)).toEqual({ ok: false, detail: 'token incorrecto (401)' });
    setLanguage('en');
    expect(await probe('homeassistant', { url: 'http://ha:8123', apiKey: 'x' }, f)).toEqual({ ok: false, detail: 'wrong token (401)' });
  });
});
