import { describe, it, expect, vi } from 'vitest';
import { makeApp } from './helpers.js';
import { evaluateAlerts } from '../src/alerts/engine.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { startAlertsRealtime } from '../src/alerts/realtime.js';
import { saveRule } from '../src/rules/store.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };

const quietMonitor = { latest: () => ({ raid: [], disks: [] }), tick: async () => undefined } as never;

describe('Alerts: performance', () => {
  it('evaluating alerts does not request CPU/RAM stats for each container', async () => {
    const docker = new FakeDocker([{ id: 'c1', name: 'a', image: 'a', state: 'running' }, { id: 'c2', name: 'b', image: 'b', state: 'running' }]);
    const mediaService = { getOverview: async () => ({ recentlyAdded: [] }) } as never;
    const { deps } = await makeApp({ docker, monitor: quietMonitor, mediaService });
    deps.alertsRealtime?.stop();
    saveRule(deps.db, { id: 'r', name: 'r', description: '', category: 'docker', enabled: true, cooldownMinutes: 5, trigger: { domain: 'docker', event: 'container_down' }, conditions: [], actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }], triggerCount: 0, createdAt: 0, updatedAt: 0 });
    docker.calls.length = 0;
    await evaluateAlerts(deps);
    await new Promise((r) => setTimeout(r, 20));
    expect(docker.calls.filter((c) => c.method === 'stats')).toEqual([]);
    // A single container list per evaluation (alerts and rules share it).
    expect(docker.calls.filter((c) => c.method === 'listContainers')).toHaveLength(1);
    docker.calls.length = 0;
    await evaluateRules(deps);
    expect(docker.calls.filter((c) => c.method === 'stats')).toEqual([]);
  });

  it('changes in numeric Home Assistant sensors (power, energy…) do not re-trigger the evaluation', async () => {
    const ha = createFakeHa(fixture);
    const docker = new FakeDocker([]);
    const { deps } = await makeApp({ ha, docker, monitor: quietMonitor });
    deps.alertsRealtime?.stop();
    const rt = startAlertsRealtime(deps, { intervalMs: 3_600_000, debounceMs: 10 });
    await rt.evaluateNow();
    const lists = () => docker.calls.filter((c) => c.method === 'listContainers').length;
    const before = lists();
    const power = Object.keys(ha.snapshot().states).find((id) => id.startsWith('sensor.') && /power/.test(id))!;
    for (let i = 0; i < 20; i++) ha.setState(power, String(100 + i));
    await new Promise((r) => setTimeout(r, 80));
    expect(lists()).toBe(before);
    const motion = Object.keys(ha.snapshot().states).find((id) => id.startsWith('binary_sensor.'))!;
    ha.setState(motion, 'on');
    await new Promise((r) => setTimeout(r, 80));
    rt.stop();
    expect(lists()).toBe(before + 1);
  });

  it('the summary is not resent over WebSocket if it has not changed', async () => {
    const { deps } = await makeApp({ docker: new FakeDocker([]), monitor: quietMonitor });
    deps.alertsRealtime?.stop();
    const publish = vi.spyOn(deps.hub!, 'publish');
    vi.spyOn(deps.hub!, 'hasSubscribers').mockReturnValue(true);
    const rt = startAlertsRealtime(deps, { intervalMs: 3_600_000 });
    await rt.evaluateNow();
    await rt.evaluateNow();
    await rt.evaluateNow();
    rt.stop();
    expect(publish.mock.calls.filter((c) => c[0] === 'alerts')).toHaveLength(1);
  });
});
