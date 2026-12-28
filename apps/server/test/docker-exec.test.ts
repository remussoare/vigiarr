import { describe, it, expect, afterEach } from 'vitest';
import WebSocket from 'ws';
import { randomBytes } from 'node:crypto';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, loginCookie, ADMIN_PASS, FAMILY_PASS } from './auth-helpers.js';

async function setup(notHome: string[] = []) {
  const docker = demoDocker();
  const ctx = await makeApp({ docker, config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], notHome } });
  await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
  const admin = await adminCookie(ctx.app);
  const family = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
  await ctx.app.ready();
  return { ...ctx, docker, admin, family };
}
const opened: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((a) => a.close()));
});
/** Real connection (over the network) so that the source IP is the home one (127.0.0.1). */
async function connect(s: Awaited<ReturnType<typeof setup>>, name: string, cookie: string) {
  await s.app.listen({ host: '127.0.0.1', port: 0 });
  opened.push(s.app);
  const { port } = s.app.server.address() as { port: number };
  return new WebSocket(`ws://127.0.0.1:${port}/api/ws/exec/${name}`, { headers: { cookie } });
}
const nextMsg = (ws: WebSocket, pred: (m: any) => boolean) =>
  new Promise<any>((resolve) => {
    const on = (d: unknown) => {
      const m = JSON.parse(String(d));
      if (pred(m)) {
        ws.off('message', on);
        resolve(m);
      }
    };
    ws.on('message', on);
  });

describe('container terminal', () => {
  it('family users cannot open it', async () => {
    const s = await setup();
    await expect(s.app.injectWS('/api/ws/exec/sonarr', { headers: { cookie: s.family } })).rejects.toThrow();
  });
  it('the admin outside the home neither', async () => {
    const s = await setup();
    // Forwarding header without a trusted proxy → treated as the internet.
    await expect(s.app.injectWS('/api/ws/exec/sonarr', { headers: { cookie: s.admin, 'x-forwarded-for': '8.8.8.8' } })).rejects.toThrow();
  });
  it('admin at home: types, receives the output, resizes and is recorded', async () => {
    const s = await setup();
    const ws = await connect(s, 'sonarr', s.admin);
    await nextMsg(ws, (m) => m.type === 'ready');
    const out = nextMsg(ws, (m) => m.type === 'output' && m.data.includes('config'));
    ws.send(JSON.stringify({ type: 'input', data: 'ls\r' }));
    expect((await out).data).toContain('bin  config  data');
    ws.send(JSON.stringify({ type: 'resize', cols: 120, rows: 40 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(s.docker.calls.find((c) => c.method === 'execResize')?.args).toEqual([120, 40]);
    const exec = s.docker.calls.find((c) => c.method === 'exec')!;
    expect(exec.args[1]).toMatchObject({ tty: true });
    const audit = s.deps.db.$client.prepare("select action, target from audit_log where action = 'container.terminal'").get();
    expect(audit).toEqual({ action: 'container.terminal', target: 'container:sonarr' });
    ws.terminate();
  });
  it('nonexistent container → it closes', async () => {
    const s = await setup();
    const ws = await connect(s, 'nada', s.admin);
    const code = await new Promise<number>((r) => ws.once('close', (c) => r(c)));
    expect(code).toBe(4404);
  });
});
