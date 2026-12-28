import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { evaluateAlerts } from '../src/alerts/engine.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { markManualStop } from '../src/server/docker/manual-stops.js';

const fsMonitor = (percent: () => number) =>
  ({
    latest: () => ({ raid: [], disks: [{ device: 'sda', level: 'vigilar', reallocated: 1, pending: 0 }], glances: { available: true, snapshot: { fs: [{ mount: '/data', percent: percent() }], mem: {}, cpu: {} } } }),
    tick: async () => undefined,
  }) as never;

describe('Alerts engine: serious bugs fixed', () => {
  it('the disk alert keeps its id when going from "low space" to "critical"', async () => {
    let pct = 90;
    const { deps } = await makeApp({ monitor: fsMonitor(() => pct), docker: new FakeDocker([]) });
    const before = (await evaluateAlerts(deps)).alerts.find((a) => a.title.includes('/data'))!;
    pct = 97;
    const after = (await evaluateAlerts(deps)).alerts.find((a) => a.title.includes('/data'))!;
    expect(before.level).toBe('grave');
    expect(after.level).toBe('critico');
    expect(after.id).toBe(before.id);
  });

  it('the SMART alert has an id that does not depend on severity', async () => {
    const { deps } = await makeApp({ monitor: fsMonitor(() => 10), docker: new FakeDocker([]) });
    const ids = (await evaluateAlerts(deps)).alerts.map((a) => a.id);
    expect(ids).toContain('servidor:smart:sda');
  });

  it('media is queried at most once per minute', async () => {
    let now = 1_000_000;
    let calls = 0;
    const mediaService = { getOverview: async () => ((calls++), { recentlyAdded: [] }) } as never;
    const { deps } = await makeApp({ clock: () => now, mediaService, docker: new FakeDocker([]), monitor: fsMonitor(() => 10) });
    await evaluateAlerts(deps);
    now += 5_000;
    await evaluateAlerts(deps);
    expect(calls).toBe(1);
    now += 60_000;
    await evaluateAlerts(deps);
    expect(calls).toBe(2);
  });

  it('the manual-stop mark is cleared when the container is running again', async () => {
    const docker = new FakeDocker([{ id: 'c1', name: 'redis', image: 'redis', state: 'running' }]);
    const { deps } = await makeApp({ docker, monitor: fsMonitor(() => 10) });
    markManualStop(deps, 'redis');
    await evaluateAlerts(deps); // it sees it running (started outside the panel)
    docker.containers.get('c1')!.state = 'exited';
    docker.containers.get('c1')!.exitCode = 137;
    const ids = (await evaluateAlerts(deps)).alerts.map((a) => a.id);
    expect(ids).toContain('docker:container:exited:redis');
  });

  it('the manual-stop mark survives a Vigiarr restart', async () => {
    const docker = new FakeDocker([{ id: 'c1', name: 'redis', image: 'redis', state: 'exited', exitCode: 137 }]);
    const { deps } = await makeApp({ docker, monitor: fsMonitor(() => 10) });
    markManualStop(deps, 'redis');
    deps.manualStoppedContainers = undefined; // memory lost after restarting
    const ids = (await evaluateAlerts(deps)).alerts.map((a) => a.id);
    expect(ids).not.toContain('docker:container:exited:redis');
  });

  it('a manually stopped container with stale unhealthy status or SIGTERM (143) does not alert', async () => {
    const docker = new FakeDocker([
      { id: 'c1', name: 'uptime-kuma', image: 'louislam/uptime-kuma', state: 'exited', exitCode: 143, health: 'unhealthy' },
    ]);
    const { deps } = await makeApp({ docker, monitor: fsMonitor(() => 10) });
    const ids = (await evaluateAlerts(deps)).alerts.map((a) => a.id);
    expect(ids).not.toContain('docker:container:exited:uptime-kuma');
    expect(ids).not.toContain('docker:container:unhealthy:uptime-kuma');
  });
});
