import { describe, it, expect } from 'vitest';
import type WebSocket from 'ws';
import { withUsers, loginCookie, FAMILY_PASS } from './auth-helpers.js';

const nextMessage = (ws: WebSocket, ms = 200) =>
  new Promise<any>((resolve) => {
    const t = setTimeout(() => resolve(undefined), ms);
    ws.once('message', (d) => { clearTimeout(t); resolve(JSON.parse(String(d))); });
  });

async function familySocket() {
  const ctx = await withUsers();
  await ctx.app.ready();
  const cookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
  const ws = await ctx.app.injectWS('/api/ws', { headers: { cookie } });
  ws.send(JSON.stringify({ type: 'subscribe', topics: ['t1'] }));
  await new Promise((r) => setTimeout(r, 30));
  return { ...ctx, ws };
}

describe('real time', () => {
  it('without a session the connection is rejected', async () => {
    const { app } = await withUsers();
    await app.ready();
    await expect(app.injectWS('/api/ws')).rejects.toThrow();
  });

  it('rejects connections from another origin (WebSocket hijacking)', async () => {
    const { app } = await withUsers();
    await app.ready();
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    await expect(app.injectWS('/api/ws', { headers: { cookie, origin: 'http://evil.example' } })).rejects.toThrow();
  });

  it('receives what is published on its topics', async () => {
    const { ws, deps } = await familySocket();
    const p = nextMessage(ws);
    deps.hub!.publish('t1', { a: 1 });
    expect(await p).toEqual({ type: 'event', topic: 't1', payload: { a: 1 } });
    ws.terminate();
  });

  it('family users do not receive admin-only events or unsubscribed topics', async () => {
    const { ws, deps } = await familySocket();
    const p = nextMessage(ws);
    deps.hub!.publish('t1', { secreto: true }, 'admin');
    deps.hub!.publish('t2', { otro: true });
    expect(await p).toBeUndefined();
    ws.terminate();
  });
});
