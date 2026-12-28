import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/index.js';
import { saveSample, compact, queryHistory, fsGrowth } from '../src/server/glances/history.js';
import type { ServerSnapshot } from '../src/server/glances/client.js';

export const snap = (cpu = 10, over: Partial<ServerSnapshot> = {}): ServerSnapshot => ({
  cpu: { percent: cpu, cores: 8, load: [1, 1, 1], perCore: [] }, host: { hostname: null, os: null, kernel: null, cpuModel: null, ip: null }, gpus: [], fans: [], mem: { percent: 50, usedBytes: 1, totalBytes: 2 }, swap: { percent: 0 }, uptimeSeconds: 1,
  net: { rxBps: 100, txBps: 50 }, temps: { cpu: 40, disks: { sda: 30 } }, fs: [{ mount: '/', device: 'x', usedBytes: 1, totalBytes: 2, percent: 50 }],
  diskio: { sda: { readBps: 10, writeBps: 20 } }, processes: [], smartRaw: null, raidRaw: null, ...over,
});
const MIN = 60_000, H = 60 * MIN, D = 24 * H;

describe('history', () => {
  it('saves and returns 24 h samples in order', () => {
    const db = openDb(':memory:');
    saveSample(db, snap(10), 1000);
    saveSample(db, snap(20), 2000);
    const h = queryHistory(db, 'cpu', '24h', 3000);
    expect(h.map((p) => p.values.cpu)).toEqual([10, 20]);
    expect(queryHistory(db, 'net', '24h', 3000)[0].values).toEqual({ rx: 100, tx: 50 });
    expect(queryHistory(db, 'temp', '24h', 3000)[0].values).toEqual({ cpu: 40, sda: 30 });
  });
  it('compacts: raw ones older than 24 h → 5 min averages; older than 30 days → dropped', () => {
    const db = openDb(':memory:');
    const now = 40 * D;
    saveSample(db, snap(10), now - 25 * H);
    saveSample(db, snap(30), now - 25 * H + MIN);
    saveSample(db, snap(50), now - 1 * H);
    saveSample(db, snap(90), now - 31 * D);
    compact(db, now);
    const rows = db.$client.prepare('select res, count(*) n from metrics_samples group by res').all();
    expect(rows).toEqual(expect.arrayContaining([{ res: 'raw', n: 1 }, { res: '5m', n: 1 }]));
    const week = queryHistory(db, 'cpu', '7d', now);
    expect(week.map((p) => p.values.cpu)).toEqual([20, 50]);
  });
  it('1 h range and GPU metric', () => {
    const db = openDb(':memory:');
    const now = 10 * D;
    saveSample(db, snap(10, { gpus: [{ name: 'g', percent: 30, memPercent: null, tempC: null }] }), now - 2 * H);
    saveSample(db, snap(20, { gpus: [{ name: 'g', percent: 40, memPercent: null, tempC: null }] }), now - 10 * MIN);
    expect(queryHistory(db, 'cpu', '1h', now).map((p) => p.values.cpu)).toEqual([20]);
    expect(queryHistory(db, 'gpu', '24h', now).map((p) => p.values.gpu)).toEqual([30, 40]);
  });
  it('space growth: monthly rate and days until full (with at least 1 day of data)', () => {
    const db = openDb(':memory:');
    const now = 40 * D;
    const fs = (pct: number) => [{ mount: '/mnt/datos', device: 'md0', usedBytes: 0, totalBytes: 10e12, percent: pct }];
    for (let d = 10; d >= 0; d--) saveSample(db, snap(10, { fs: fs(72.5 - d * 0.25) }), now - d * D);
    const g = fsGrowth(db, [{ mount: '/mnt/datos', totalBytes: 10e12, percent: 72.5 }], now);
    expect(g['/mnt/datos'].bytesPerMonth).toBeCloseTo(7.5e11, -9);
    expect(g['/mnt/datos'].daysToFull).toBeCloseTo(110, 0);
    const db2 = openDb(':memory:');
    saveSample(db2, snap(10, { fs: fs(70) }), now - 12 * H);
    saveSample(db2, snap(10, { fs: fs(71) }), now);
    expect(fsGrowth(db2, [{ mount: '/mnt/datos', totalBytes: 10e12, percent: 71 }], now)['/mnt/datos']).toEqual({ bytesPerMonth: null, daysToFull: null });
    const db3 = openDb(':memory:');
    for (let h = 36; h >= 0; h -= 6) saveSample(db3, snap(10, { fs: fs(71 - h * 0.01) }), now - h * H);
    expect(fsGrowth(db3, [{ mount: '/mnt/datos', totalBytes: 10e12, percent: 71 }], now)['/mnt/datos'].bytesPerMonth).toBeGreaterThan(0);
  });
});
