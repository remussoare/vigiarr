import { describe, it, expect } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { createServerMonitor, startSampler, type ServerMonitor } from '../src/server/glances/sampler.js';
import { readFileSync } from 'node:fs';
import { vi } from 'vitest';

const FIX = join(import.meta.dirname, 'fixtures/glances');
const glancesFetch = (async (url: string) => new Response(readFileSync(join(FIX, `${String(url).split('/api/4/')[1]}.json`)), { status: 200 })) as unknown as typeof fetch;
import { listEvents } from '../src/server/../events/store.js';
import { saveConnection } from '../src/connections/store.js';
import { loginCookie, FAMILY_PASS, withUsers } from './auth-helpers.js';

function hostCopy(variant: string) {
  const d = mkdtempSync(join(tmpdir(), 'host-'));
  cpSync(join(import.meta.dirname, 'fixtures/host', variant), d, { recursive: true });
  return { proc: join(d, 'proc'), sys: join(d, 'sys'), root: d };
}

describe('server monitor', () => {
  it('publishes the state and records the degraded RAID as critical', async () => {
    const h = hostCopy('correcto');
    const { deps } = await makeApp({ config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], hostProc: h.proc, hostSys: h.sys } });
    const published: unknown[] = [];
    const origPublish = deps.hub!.publish;
    deps.hub!.publish = (t, p, a) => { if (t === 'glances.now') published.push(p); origPublish(t, p, a); };
    const mon = createServerMonitor(deps);
    await mon.tick(1000);
    cpSync(join(import.meta.dirname, 'fixtures/host/degradado'), h.root, { recursive: true });
    await mon.tick(2000);
    expect(published).toHaveLength(2);
    const ev = listEvents(deps.db, { limit: 10 });
    expect(ev.find((e) => e.type === 'raid.state_changed')).toMatchObject({ target: 'md0', severity: 'critical' });
  });

  it('lists the host physical disks even without a SMART reading (model, size and type from /sys)', async () => {
    const h = hostCopy('correcto');
    const put = (f: string, v: string) => { mkdirSync(join(h.sys, 'block', f, '..'), { recursive: true }); writeFileSync(join(h.sys, 'block', f), v); };
    put('sda/size', '23437770752\n');
    put('sda/queue/rotational', '1\n');
    put('sda/device/model', 'WDC WD120EFBX  \n');
    put('nvme0n1/size', '1953525168\n');
    put('nvme0n1/queue/rotational', '0\n');
    mkdirSync(join(h.sys, 'block', 'loop0'), { recursive: true });
    const { deps } = await makeApp({ config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], hostProc: h.proc, hostSys: h.sys } });
    const mon = createServerMonitor(deps);
    let now = await mon.tick(1000);
    expect(now.disks.map((d) => d.device)).toEqual(['nvme0n1', 'sda']);
    expect(now.disks.find((d) => d.device === 'sda')).toMatchObject({ model: 'WDC WD120EFBX', sizeBytes: 23437770752 * 512, rotational: true, hasSmart: false });
    expect(now.disks.find((d) => d.device === 'nvme0n1')).toMatchObject({ rotational: false, hasSmart: false });
    mon.setExtraSmart([{ device: 'sda', model: 'WD Red', passed: true, tempC: 34, powerOnHours: 10, reallocated: 0, pending: 0, uncorrectable: 0 }]);
    now = await mon.tick(2000);
    expect(now.disks.find((d) => d.device === 'sda')).toMatchObject({ model: 'WD Red', tempC: 34, hasSmart: true, sizeBytes: 23437770752 * 512 });
    expect(now.disks.find((d) => d.device === 'nvme0n1')?.hasSmart).toBe(false);
  });

  it('tickLive: updates CPU/RAM and publishes it without saving history or repeating the slow stuff', async () => {
    const { deps } = await makeApp({ glancesFetch });
    const published: unknown[] = [];
    deps.hub!.publish = (t, p) => { if (t === 'glances.now') published.push(p); };
    const mon = createServerMonitor(deps);
    await mon.tick(1000);
    const samples = () => deps.db.$client.prepare('select count(*) n from metrics_samples').get() as { n: number };
    const before = samples().n;
    const live = await mon.tickLive(4000);
    expect(live.glances.available).toBe(true);
    expect(live.at).toBe(4000);
    expect(samples().n).toBe(before);
    expect(published).toHaveLength(2);
    expect(mon.latest()?.at).toBe(4000);
  });

  it('startSampler: every 3 s live if someone is watching; the full sampling continues every 30 s', async () => {
    vi.useFakeTimers();
    try {
      let watching = true;
      const calls: string[] = [];
      const mon = { tick: async () => { calls.push('full'); }, tickLive: async () => { calls.push('live'); } } as unknown as ServerMonitor;
      const stop = startSampler(mon, { hasWatchers: () => watching });
      await vi.advanceTimersByTimeAsync(9_000);
      expect(calls).toEqual(['live', 'live', 'live']);
      watching = false;
      await vi.advanceTimersByTimeAsync(21_000);
      expect(calls.filter((c) => c === 'full')).toHaveLength(1);
      expect(calls.filter((c) => c === 'live')).toHaveLength(3);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('with the server system mounted, "Space" is read by Vigiarr (all the disks, not just what Glances sees)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hostroot-'));
    mkdirSync(join(root, 'proc/1'), { recursive: true });
    mkdirSync(join(root, 'mnt/datos'), { recursive: true });
    writeFileSync(join(root, 'proc/1/mounts'), '/dev/md0 / ext4 rw 0 0\n/dev/md127 /mnt/datos ext4 rw 0 0\n');
    const { deps } = await makeApp({ glancesFetch, config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], hostRoot: root } });
    const now = await createServerMonitor(deps).tick(1000);
    expect(now.glances.available && now.glances.snapshot.fs.map((f) => f.mount)).toEqual(['/', '/mnt/datos']);
    const live = await createServerMonitor(deps).tickLive(2000);
    expect(live.glances.available && live.glances.snapshot.fs.map((f) => f.device)).toEqual(['/dev/md0', '/dev/md127']);
  });

  it('each disk and each RAID know which folder they are mounted in (directly or through the RAID)', async () => {
    const h = hostCopy('correcto');
    for (const d of ['sda', 'sdb', 'nvme0n1']) mkdirSync(join(h.sys, 'block', d), { recursive: true });
    const root = mkdtempSync(join(tmpdir(), 'hostroot-'));
    mkdirSync(join(root, 'proc/1'), { recursive: true });
    mkdirSync(join(root, 'mnt/datos'), { recursive: true });
    writeFileSync(join(root, 'proc/1/mounts'), '/dev/nvme0n1p2 / ext4 rw 0 0\n/dev/md0 /mnt/datos ext4 rw 0 0\n');
    const { deps } = await makeApp({ glancesFetch, config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], hostProc: h.proc, hostSys: h.sys, hostRoot: root } });
    const now = await createServerMonitor(deps).tick(1000);
    expect(now.raid[0].mounts).toEqual(['/mnt/datos']);
    expect(now.disks.find((d) => d.device === 'sda')?.mounts).toEqual([{ mount: '/mnt/datos', via: 'md0' }]);
    expect(now.disks.find((d) => d.device === 'nvme0n1')?.mounts).toEqual([{ mount: '/', via: null }]);
  });

  it('without Glances configured: available:false, without breaking', async () => {
    const { deps } = await makeApp();
    const now = await createServerMonitor(deps).tick(1);
    expect(now.glances).toEqual({ available: false, reason: 'not_configured' });
  });
});

describe('routes /api/server', () => {
  it('GET /growth: growth per filesystem (family users included)', async () => {
    const { app, deps } = await withUsers();
    deps.glancesFetch = glancesFetch;
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    await app.inject({ method: 'GET', url: '/api/server/now', headers: { cookie } });
    const r = await app.inject({ method: 'GET', url: '/api/server/growth', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(Object.keys(r.json())).toEqual(['/', '/mnt/datos']);
    expect(r.json()['/']).toEqual({ bytesPerMonth: null, daysToFull: null });
  });
  it('family users read the state; no session 401', async () => {
    const { app } = await withUsers();
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    const r = await app.inject({ method: 'GET', url: '/api/server/now', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json().glances.available).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/server/now' })).statusCode).toBe(401);
    const h = await app.inject({ method: 'GET', url: '/api/server/history?metric=cpu&range=24h', headers: { cookie } });
    expect(h.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/server/history?metric=nada&range=1y', headers: { cookie } })).statusCode).toBe(400);
  });
});
