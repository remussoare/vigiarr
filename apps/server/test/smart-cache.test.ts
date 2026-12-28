import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createMaintenance } from '../src/server/maintenance/scheduler.js';

const NOW = 50_000_000;

function hostSys() {
  const d = mkdtempSync(join(tmpdir(), 'vigiarr-sys-'));
  mkdirSync(join(d, 'block', 'sda'), { recursive: true });
  return d;
}

async function setup(dataDir: string, clock = () => NOW) {
  const docker = demoDocker();
  docker.self = 'ddd444ddd444';
  const extra: unknown[][] = [];
  const monitor = { latest: () => undefined, tick: async () => undefined, setExtraSmart: (r: unknown[]) => void extra.push(r) } as never;
  const { deps } = await makeApp({
    docker, clock, monitor,
    config: { secretKey: randomBytes(32), dataDir, port: 0, trustedProxies: [], lanCidrs: [], hostSys: hostSys(), hostProc: '/nada' },
  });
  return { m: createMaintenance(deps), extra };
}

describe('SMART cache across restarts', () => {
  it('a SMART read is kept on disk and a new process shows it right away', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vigiarr-data-'));
    const first = await setup(dataDir);
    await first.m.refreshSmart();
    expect(first.extra.length).toBe(1);
    const restarted = await setup(dataDir);
    expect(restarted.m.loadCachedSmart()).toBe(first.extra[0].length);
    expect(restarted.extra[0]).toEqual(first.extra[0]);
  });

  it('an old, missing or corrupt cache is ignored without failing', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vigiarr-data-'));
    expect((await setup(dataDir)).m.loadCachedSmart()).toBe(0); // no file
    writeFileSync(join(dataDir, 'smart-last.json'), '{not json');
    expect((await setup(dataDir)).m.loadCachedSmart()).toBe(0); // corrupt
    writeFileSync(join(dataDir, 'smart-last.json'), JSON.stringify({ at: NOW - 49 * 3600_000, readings: [{ device: 'sda' }] }));
    expect((await setup(dataDir)).m.loadCachedSmart()).toBe(0); // older than 48 h
  });
});
