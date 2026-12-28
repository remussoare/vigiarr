import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { startDockerWatcher } from '../src/server/docker/watcher.js';
import { listEvents } from '../src/events/store.js';
import { getMeta, syncMeta, setMeta } from '../src/server/docker/meta.js';

async function setup() {
  let now = 10_000_000;
  const docker = demoDocker();
  const ctx = await makeApp({ docker, clock: () => now });
  const published: unknown[] = [];
  const orig = ctx.deps.hub!.publish;
  ctx.deps.hub!.publish = (t, p, a) => { if (t === 'docker.containers') published.push(p); orig(t, p, a); };
  ctx.deps.hub!.hasSubscribers = () => true;
  syncMeta(ctx.deps.db, ['sonarr', 'radarr', 'foo_bar_1', 'vigiarr'], now);
  const w = startDockerWatcher(ctx.deps, { publishDelayMs: 20 });
  const types = () => listEvents(ctx.deps.db, { limit: 50 }).map((e) => e.type);
  return { ...ctx, docker, w, published, types, advance: (ms: number) => (now += ms), now: () => now };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Docker watcher', () => {
  it('a new container is flagged as new and recorded', async () => {
    const s = await setup();
    s.docker.add({ id: 'eee555eee555', name: 'immich', image: 'ghcr.io/immich-app/immich-server' });
    s.docker.emit({ Action: 'create', id: 'eee555eee555', name: 'immich' });
    await wait(5);
    expect(getMeta(s.deps.db).get('immich')?.status).toBe('new');
    expect(s.types()).toContain('container.new');
    s.w.stop();
  });

  it('a stop done from the panel is not a crash', async () => {
    const s = await setup();
    s.w.markPanelAction('sonarr', 'stop');
    s.docker.emit({ Action: 'die', id: 'aaa111aaa111', Actor: { ID: 'aaa111aaa111', Attributes: { name: 'sonarr', exitCode: '0' } } });
    await wait(5);
    expect(s.types()).not.toContain('container.died');
    s.w.stop();
  });

  it('a crash from running out of memory is recorded (critical if important)', async () => {
    const s = await setup();
    setMeta(s.deps.db, 'radarr', { important: true }, s.now());
    s.docker.emit({ Action: 'oom', Actor: { ID: 'bbb222bbb222', Attributes: { name: 'radarr' } } });
    s.docker.emit({ Action: 'die', Actor: { ID: 'bbb222bbb222', Attributes: { name: 'radarr', exitCode: '137' } } });
    await wait(5);
    const e = listEvents(s.deps.db, { limit: 5 }).find((x) => x.type === 'container.died')!;
    expect(e).toMatchObject({ target: 'radarr', severity: 'critical', details: { exitCode: 137, oom: true } });
    s.w.stop();
  });

  it('5 crashes in 10 min → restart loop', async () => {
    const s = await setup();
    for (let i = 0; i < 5; i++) {
      s.docker.emit({ Action: 'die', Actor: { ID: 'aaa111aaa111', Attributes: { name: 'sonarr', exitCode: '1' } } });
      s.advance(60_000);
    }
    await wait(5);
    expect(s.types().filter((t) => t === 'container.restart_loop')).toHaveLength(1);
    s.w.stop();
  });

  it('unhealthy for 5 min → recorded', async () => {
    const s = await setup();
    s.docker.emit({ Action: 'health_status: unhealthy', Actor: { ID: 'aaa111aaa111', Attributes: { name: 'sonarr' } } });
    s.advance(4 * 60_000);
    s.w.checkTimers();
    expect(s.types()).not.toContain('container.unhealthy');
    s.advance(2 * 60_000);
    s.w.checkTimers();
    s.w.checkTimers();
    expect(s.types().filter((t) => t === 'container.unhealthy')).toHaveLength(1);
    s.w.stop();
  });

  it('groups the publications of consecutive events', async () => {
    const s = await setup();
    for (let i = 0; i < 3; i++) s.docker.emit({ Action: 'start', Actor: { ID: 'aaa111aaa111', Attributes: { name: 'sonarr' } } });
    await wait(80);
    expect(s.published).toHaveLength(1);
    s.w.stop();
  });

  it('after startup: containers with automatic restart that are still stopped', async () => {
    const s = await setup();
    s.docker.containers.get('bbb222bbb222')!.state = 'exited';
    s.docker.containers.get('bbb222bbb222')!.restartPolicy = 'always';
    await s.w.checkAfterBoot(120);
    expect(listEvents(s.deps.db, { limit: 5 }).find((e) => e.type === 'container.not_started_after_boot')?.target).toBe('radarr');
    s.w.stop();
  });
});
