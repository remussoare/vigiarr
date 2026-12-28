import { describe, it, expect } from 'vitest';
import { Readable } from 'node:stream';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { frame } from '../src/server/docker/fake.js';
import { createLogParser, readLines } from '../src/server/docker/logs.js';
import { createUser } from '../src/users/repo.js';
import { loginCookie, FAMILY_PASS } from './auth-helpers.js';

describe('logs', () => {
  it('demultiplexes stdout/stderr, strips ANSI and reads the timestamp', async () => {
    const lines = await readLines(Readable.from([Buffer.concat([frame('stdout', '2026-10-11T10:00:00.000000000Z hola\n'), frame('stderr', '\u001b[31mERROR\u001b[0m malo\n')])]));
    expect(lines).toEqual([
      { at: Date.parse('2026-10-11T10:00:00Z'), stream: 'stdout', text: 'hola' },
      { at: null, stream: 'stderr', text: 'ERROR malo' },
    ]);
  });
  it('accepts unmultiplexed logs (containers with a TTY) and split chunks', () => {
    const out: string[] = [];
    const p = createLogParser((l) => out.push(`${l.stream}:${l.text}`));
    p.push(Buffer.from('linea uno\nlin'));
    p.push(Buffer.from('ea dos\n'));
    expect(out).toEqual(['stdout:linea uno', 'stdout:linea dos']);
  });

  async function setup() {
    const docker = demoDocker();
    const ctx = await makeApp({ docker });
    await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
    return { ...ctx, docker, cookie };
  }
  it('GET logs with tail limited to 2000', async () => {
    const s = await setup();
    const r = await s.app.inject({ method: 'GET', url: '/api/server/containers/sonarr/logs?tail=5000', headers: { cookie: s.cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json().lines.map((l: any) => l.text)).toEqual(['starting', 'ERROR something failed']);
    expect(s.docker.calls.find((c) => c.method === 'logs')!.args[1]).toMatchObject({ tail: 2000, follow: false });
  });
  it('live WebSocket: rejected without a session; with a session it receives lines', async () => {
    const s = await setup();
    await s.app.ready();
    await expect(s.app.injectWS('/api/ws/logs/sonarr')).rejects.toThrow();
    const ws = await s.app.injectWS('/api/ws/logs/sonarr', { headers: { cookie: s.cookie } });
    const got = new Promise<any>((r) => ws.once('message', (d) => r(JSON.parse(String(d)))));
    await new Promise((r) => setTimeout(r, 20));
    s.docker.writeLog('aaa111aaa111', 'stdout', 'nueva línea\n');
    expect(await got).toEqual({ type: 'line', line: { at: null, stream: 'stdout', text: 'nueva línea' } });
    ws.terminate();
  });
});
