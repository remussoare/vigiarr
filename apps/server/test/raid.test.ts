import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { readRaid, trackRaidCheck } from '../src/server/glances/raid.js';
import { openDb } from '../src/db/index.js';

const H = (c: string) => [join(import.meta.dirname, 'fixtures/host', c, 'proc'), join(import.meta.dirname, 'fixtures/host', c, 'sys')] as const;

describe('host RAID', () => {
  it('healthy', () => {
    expect(readRaid(...H('correcto'))).toEqual([
      { device: 'md0', level: 'raid1', state: 'correcto', progress: null, pattern: '[UU]', mismatchCount: 0, members: [{ name: 'sda1', ok: true }, { name: 'sdb1', ok: true }] },
    ]);
  });
  it('degraded with a failed disk', () => {
    const [r] = readRaid(...H('degradado'));
    expect(r.state).toBe('degradado');
    expect(r.pattern).toBe('[U_]');
    expect(r.members).toEqual([{ name: 'sda1', ok: true }, { name: 'sdb1', ok: false }]);
  });
  it('rebuilding with progress', () => {
    const [r] = readRaid(...H('reconstruyendo'));
    expect(r.state).toBe('reconstruyendo');
    expect(r.progress).toBe(42);
  });
  it('checking with progress', () => {
    const [r] = readRaid(...H('comprobando'));
    expect(r.state).toBe('comprobando');
    expect(r.progress).toBe(12.5);
  });
  it('without files → empty list', () => {
    expect(readRaid('/no/existe/proc', '/no/existe/sys')).toEqual([]);
  });
  it('records the end of a check and its result', () => {
    const db = openDb(':memory:');
    expect(trackRaidCheck(db, readRaid(...H('comprobando')), 1000)).toEqual([{ device: 'md0', lastCheckAt: null, lastCheckResult: null, lastCheckFailed: false }]);
    expect(trackRaidCheck(db, readRaid(...H('correcto')), 2000)).toEqual([{ device: 'md0', lastCheckAt: 2000, lastCheckResult: 'no errors', lastCheckFailed: false }]);
    expect(trackRaidCheck(db, readRaid(...H('correcto')), 3000)).toEqual([{ device: 'md0', lastCheckAt: 2000, lastCheckResult: 'no errors', lastCheckFailed: false }]);
  });
});
