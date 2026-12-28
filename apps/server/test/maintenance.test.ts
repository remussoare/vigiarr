import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS, loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { smartTestSpec, smartReadSpec, raidCheckSpec, listDisks, InvalidDeviceError } from '../src/server/docker/tools.js';
import { parseSmartctl } from '../src/server/maintenance/runs.js';
import { createMaintenance } from '../src/server/maintenance/scheduler.js';
import { listEvents } from '../src/events/store.js';

function hostSys() {
  const d = mkdtempSync(join(tmpdir(), 'sys-'));
  for (const b of ['sda', 'sdb', 'nvme0n1', 'md0', 'loop0']) mkdirSync(join(d, 'block', b), { recursive: true });
  return d;
}
const smart = (over: Record<string, unknown> = {}) => JSON.stringify({
  device: { name: '/dev/sda' }, model_name: 'WD Red', smart_status: { passed: true }, temperature: { current: 34 }, power_on_time: { hours: 21430 },
  ata_smart_attributes: { table: [{ id: 5, name: 'Reallocated_Sector_Ct', raw: { value: 0 } }, { id: 197, name: 'Current_Pending_Sector', raw: { value: 0 } }, { id: 198, name: 'Offline_Uncorrectable', raw: { value: 0 } }] },
  ata_smart_data: { self_test: { status: { value: 0, string: 'completed without error', passed: true } } }, ...over,
});

describe('fixed specs', () => {
  it('long SMART test: command, device, no network and minimal privileges', () => {
    const s = smartTestSpec('img', 'sda', 'long');
    expect(s.Image).toBe('img');
    expect(s.Entrypoint).toEqual(['smartctl', '-j', '-t', 'long', '/dev/sda']);
    expect(s.Cmd).toEqual([]);
    expect(s.HostConfig).toMatchObject({ NetworkMode: 'none', CapDrop: ['ALL'], CapAdd: ['SYS_RAWIO'], ReadonlyRootfs: true, SecurityOpt: ['no-new-privileges'], Devices: [{ PathOnHost: '/dev/sda', PathInContainer: '/dev/sda', CgroupPermissions: 'rw' }] });
    expect(smartTestSpec('img', 'nvme0n1', 'short').HostConfig.CapAdd).toEqual(['SYS_RAWIO', 'SYS_ADMIN']);
    expect(smartReadSpec('img', 'sda').Entrypoint).toEqual(['smartctl', '-j', '-a', '-n', 'standby', '/dev/sda']);
    expect(s.Labels).toEqual({ 'vigiarr.task': 'true' });
    expect(s.User).toBe('0');
  });
  it('they do not use the image entrypoint (it creates /data and drops to "node": smartctl would never get to run)', () => {
    for (const s of [smartReadSpec('img', 'sda'), smartTestSpec('img', 'sda', 'short'), raidCheckSpec('img', 'md0')]) {
      expect(s.Entrypoint?.length).toBeGreaterThan(0);
      expect(s.Cmd).toEqual([]);
    }
    expect(raidCheckSpec('img', 'md0').Entrypoint).toEqual(['sh', '-c', 'echo check > /md/sync_action']);
  });
  it('odd names → error', () => {
    for (const d of ['../../etc', 'sda;rm', 'sda1', 'md0', '']) expect(() => smartTestSpec('img', d, 'short')).toThrow(InvalidDeviceError);
    expect(() => raidCheckSpec('img', 'md0;x')).toThrow(InvalidDeviceError);
    expect(raidCheckSpec('img', 'md0').HostConfig).toMatchObject({ NetworkMode: 'none', CapDrop: ['ALL'], CapAdd: ['SYS_ADMIN'], ReadonlyRootfs: true, Binds: ['/sys/block/md0/md:/md:rw'] });
  });
  it('lists the host disks (without md or loop)', () => {
    expect(listDisks(hostSys())).toEqual(['nvme0n1', 'sda', 'sdb']);
  });
  it('reads the smartctl JSON output', () => {
    expect(parseSmartctl('sda', smart({ ata_smart_attributes: { table: [{ id: 5, name: 'Reallocated_Sector_Ct', raw: { value: 8 } }] } }))).toMatchObject({ reading: { device: 'sda', model: 'WD Red', passed: true, tempC: 34, powerOnHours: 21430, reallocated: 8 }, selfTest: 'passed' });
    expect(parseSmartctl('sda', smart({ ata_smart_data: { self_test: { status: { value: 249, remaining_percent: 90 } } } })).selfTest).toBe('running');
    expect(parseSmartctl('sda', smart({ ata_smart_data: { self_test: { status: { value: 121, passed: false } } } })).selfTest).toBe('failed');
    expect(parseSmartctl('sda', smart({ ata_smart_data: { self_test: { status: { value: 33 } } } })).selfTest).toBe('aborted');
    expect(parseSmartctl('sda', smart({ smartctl: { exit_status: 2 } })).deviceError).toBe(true);
    expect(parseSmartctl('sda', smart({ ata_smart_self_test_log: { standard: { table: [{ lifetime_hours: 21500 }] } } })).lastTestHours).toBe(21500);
  });
});

async function setup() {
  let now = new Date(2026, 9, 11, 3, 0).getTime(); // Sunday 11 Oct 2026, 3:00
  const docker = demoDocker();
  docker.self = 'ddd444ddd444';
  const ctx = await makeApp({ docker, clock: () => now, config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], hostSys: hostSys(), hostProc: '/nada' } });
  await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
  const cookie = await adminCookie(ctx.app);
  const fam = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
  const req = (method: string, url: string, payload?: unknown, c = cookie) => ctx.app.inject({ method: method as any, url, headers: { cookie: c }, payload: payload as any });
  return { ...ctx, docker, req, fam, set: (t: number) => (now = t) };
}

describe('maintenance: hard cases', () => {
  it('if the test never gets to start it is flagged as not started (it does not stay in progress)', async () => {
    const s = await setup();
    s.docker.oneShot = () => ({ exitCode: 4, output: JSON.stringify({ smartctl: { exit_status: 4 } }) });
    await s.req('POST', '/api/admin/disks/sda/smart-test', { type: 'short' });
    expect((await s.req('GET', '/api/server/maintenance')).json().runs[0].status).toBe('not_started');
  });
  it('NVMe: if the disk is not running any test and leaves no result, it does not stay "in progress" for days', async () => {
    const s = await setup();
    const nvme = (cur: number) => JSON.stringify({ model_name: 'Samsung 980', smart_status: { passed: true }, nvme_smart_health_information_log: { power_on_hours: 900, temperature: 40 }, nvme_self_test_log: { current_self_test_operation: { value: cur } } });
    s.docker.oneShot = () => ({ exitCode: 0, output: nvme(2) });
    await s.req('POST', '/api/admin/disks/nvme0n1/smart-test', { type: 'long' });
    // The disk no longer runs the test and its log carries no result.
    s.docker.oneShot = () => ({ exitCode: 0, output: nvme(0) });
    const t0 = new Date(2026, 9, 11, 3, 0).getTime();
    s.set(t0 + 10 * 60_000);
    await createMaintenance(s.deps).poll();
    expect((await s.req('GET', '/api/server/maintenance')).json().runs[0].status).toBe('running'); // still within the margin
    s.set(t0 + 40 * 60_000);
    await createMaintenance(s.deps).poll();
    expect((await s.req('GET', '/api/server/maintenance')).json().runs[0].status).toBe('unknown');
  });

  it('NVMe: while the disk says it is still running the test, it waits', async () => {
    const s = await setup();
    const nvme = (cur: number) => JSON.stringify({ model_name: 'Samsung 980', smart_status: { passed: true }, nvme_smart_health_information_log: { power_on_hours: 900, temperature: 40 }, nvme_self_test_log: { current_self_test_operation: { value: cur } } });
    s.docker.oneShot = () => ({ exitCode: 0, output: nvme(2) });
    await s.req('POST', '/api/admin/disks/nvme0n1/smart-test', { type: 'long' });
    s.set(new Date(2026, 9, 11, 3, 0).getTime() + 5 * 3600_000);
    await createMaintenance(s.deps).poll();
    expect((await s.req('GET', '/api/server/maintenance')).json().runs[0].status).toBe('running');
  });

  it('a test with no result for too long stops being in progress', async () => {
    const s = await setup();
    s.docker.oneShot = () => ({ exitCode: 0, output: smart({ ata_smart_data: { self_test: { status: { value: 249, remaining_percent: 90 } } } }) });
    await s.req('POST', '/api/admin/disks/sda/smart-test', { type: 'short' });
    s.set(new Date(2026, 9, 11, 5, 30).getTime());
    s.docker.oneShot = () => ({ exitCode: 0, output: '{}' });
    await createMaintenance(s.deps).poll();
    expect((await s.req('GET', '/api/server/maintenance')).json().runs[0].status).toBe('unknown');
  });
  it('an interrupted test is not a disk failure', async () => {
    const s = await setup();
    s.docker.oneShot = () => ({ exitCode: 0, output: smart({ ata_smart_data: { self_test: { status: { value: 249, remaining_percent: 90 } } } }) });
    await s.req('POST', '/api/admin/disks/sda/smart-test', { type: 'long' });
    s.docker.oneShot = () => ({ exitCode: 0, output: smart({ ata_smart_data: { self_test: { status: { value: 32 } } } }) });
    await createMaintenance(s.deps).poll();
    expect((await s.req('GET', '/api/server/maintenance')).json().runs[0].status).toBe('aborted');
    expect(listEvents(s.deps.db, { limit: 5 }).some((e) => e.type === 'smart.selftest_failed')).toBe(false);
  });
  it('on the day of the long test the short one is not launched', async () => {
    const s = await setup();
    await createMaintenance(s.deps).tickSchedule();
    const cmds = s.docker.calls.filter((c) => c.method === 'runOneShot').map((c) => (c.args[0] as any).Entrypoint[3]);
    expect(cmds.filter((c) => c === 'long')).toHaveLength(3);
    expect(cmds.filter((c) => c === 'short')).toHaveLength(0);
  });
  it('a RAID that is already busy is not checked', async () => {
    const s = await setup();
    expect((await s.req('POST', '/api/admin/disks/raid/md0/check')).statusCode).toBe(404);
  });
});

describe('maintenance', () => {
  it('launching a test and watching it end with an error', async () => {
    const s = await setup();
    s.docker.oneShot = () => ({ exitCode: 0, output: smart({ ata_smart_data: { self_test: { status: { value: 249, remaining_percent: 90 } } } }) });
    expect((await s.req('POST', '/api/admin/disks/sda/smart-test', { type: 'long' })).statusCode).toBe(202);
    let m = (await s.req('GET', '/api/server/maintenance')).json();
    expect(m.runs[0]).toMatchObject({ task: 'smart_long', target: 'sda', status: 'running' });
    s.docker.oneShot = () => ({ exitCode: 0, output: smart({ ata_smart_data: { self_test: { status: { value: 121, passed: false } } } }) });
    await createMaintenance(s.deps).poll();
    m = (await s.req('GET', '/api/server/maintenance')).json();
    expect(m.runs[0].status).toBe('failed');
    expect(listEvents(s.deps.db, { limit: 5 }).find((e) => e.type === 'smart.selftest_failed')).toMatchObject({ target: 'sda', severity: 'critical' });
  });
  it('invalid device never reaches Docker; valid but nonexistent → 404', async () => {
    const s = await setup();
    expect((await s.req('POST', '/api/admin/disks/sda;rm/smart-test', { type: 'short' })).statusCode).toBe(400);
    expect((await s.req('POST', '/api/admin/disks/sdz/smart-test', { type: 'short' })).statusCode).toBe(404);
    expect(s.docker.calls.some((c) => c.method === 'runOneShot')).toBe(false);
  });
  it('schedule: short test at 3:00, not at 4:00, and one per disk', async () => {
    const s = await setup();
    s.set(new Date(2026, 9, 12, 3, 0).getTime()); // Monday
    const m = createMaintenance(s.deps);
    await m.tickSchedule();
    const shorts = () => s.docker.calls.filter((c) => c.method === 'runOneShot' && (c.args[0] as any).Entrypoint.includes('short')).length;
    expect(shorts()).toBe(3);
    await m.tickSchedule();
    expect(shorts()).toBe(3);
    s.set(new Date(2026, 9, 13, 4, 0).getTime());
    await m.tickSchedule();
    expect(shorts()).toBe(3);
  });
  it('family users see maintenance but cannot launch anything', async () => {
    const s = await setup();
    expect((await s.req('GET', '/api/server/maintenance', undefined, s.fam)).statusCode).toBe(200);
    expect((await s.req('POST', '/api/admin/disks/sda/smart-test', { type: 'short' }, s.fam)).statusCode).toBe(403);
  });
  it('changing the schedule', async () => {
    const s = await setup();
    const r = await s.req('PUT', '/api/admin/disks/schedule', { smartShort: 'off', smartLong: 'monthly', raidCheck: 'monthly', hour: 4, weekday: 6 });
    expect(r.json()).toEqual({ smartShort: 'off', smartLong: 'monthly', raidCheck: 'monthly', hour: 4, weekday: 6 });
    expect((await s.req('PUT', '/api/admin/disks/schedule', { hour: 25 })).statusCode).toBe(400);
  });
});
