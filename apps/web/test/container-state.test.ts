import { stateOf, hasProblem } from '../src/pages/server/ContainerBits';
import type { ContainerView } from '../src/pages/server/types';

const c = (over: Partial<ContainerView>): ContainerView => ({
  id: 'x', name: 'x', stack: null, service: null, image: 'i', state: 'running', health: null, startedAt: 1, restartCount: 0, lastExit: null,
  ports: [], url: null, links: [], icon: '', isSelf: false, status: 'visible', important: false, restartPolicy: 'unless-stopped', ...over,
});

describe('container state rule', () => {
  it('🟢 running', () => {
    expect(stateOf(c({}))).toMatchObject({ label: 'Running', tone: 'ok' });
  });
  it('🔴 stopped unexpectedly: error code or out of memory', () => {
    expect(stateOf(c({ state: 'exited', lastExit: { code: 1, oom: false, at: 1 } }))).toMatchObject({ label: 'Stopped unexpectedly', tone: 'bad' });
    expect(stateOf(c({ state: 'exited', lastExit: { code: 137, oom: true, at: 1 } }))).toMatchObject({ tone: 'bad' });
    expect(hasProblem(c({ state: 'exited', lastExit: { code: 1, oom: false, at: 1 } }))).toBe(true);
  });
  it('⚪ stopped on purpose: it was stopped (code 0, 143 or 137 without out-of-memory)', () => {
    for (const code of [0, 143, 137]) {
      expect(stateOf(c({ state: 'exited', lastExit: { code, oom: false, at: 1 } }))).toMatchObject({ label: 'Stopped', tone: 'off' });
      expect(hasProblem(c({ state: 'exited', lastExit: { code, oom: false, at: 1 } }))).toBe(false);
    }
  });
  it('🟠 restarting and 🟠 not yet checked (health: starting)', () => {
    expect(stateOf(c({ state: 'restarting' }))).toMatchObject({ label: 'Restarting', tone: 'warn' });
    expect(stateOf(c({ health: 'starting' }))).toMatchObject({ label: 'Not checked yet', tone: 'warn' });
  });
  it('🔴 unhealthy', () => {
    expect(stateOf(c({ health: 'unhealthy' }))).toMatchObject({ label: 'Unhealthy', tone: 'bad' });
    expect(hasProblem(c({ health: 'unhealthy' }))).toBe(true);
  });
});
