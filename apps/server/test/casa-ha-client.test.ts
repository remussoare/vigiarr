import { describe, it, expect, afterEach } from 'vitest';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import { createHaClient } from '../src/casa/ha-client.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };

/** Server that speaks the Home Assistant WebSocket protocol. */
function startFakeServer(opts: { token?: string } = {}) {
  const token = opts.token ?? 'tok';
  const wss = new WebSocketServer({ port: 0 });
  const received: any[] = [];
  const sockets = new Set<WsSocket>();
  let connections = 0;
  wss.on('connection', (ws) => {
    connections++;
    sockets.add(ws);
    ws.on('close', () => sockets.delete(ws));
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.9.4' }));
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      received.push(m);
      if (m.type === 'auth') return ws.send(JSON.stringify({ type: m.access_token === token ? 'auth_ok' : 'auth_invalid' }));
      const ok = (result: unknown) => ws.send(JSON.stringify({ id: m.id, type: 'result', success: true, result }));
      switch (m.type) {
        case 'get_states': return ok(fixture.states);
        case 'config/area_registry/list': return ok(fixture.areas);
        case 'config/floor_registry/list': return ok(fixture.floors);
        case 'config/device_registry/list': return ok(fixture.devices);
        case 'config/entity_registry/list': return ok(fixture.entities);
        case 'get_config': return ok({ version: '2026.9.4', location_name: 'Home' });
        case 'energy/get_prefs': return ok(fixture.energyPrefs);
        case 'history/history_during_period': return ok({ 'sensor.x': [{ s: '10', lu: 1000 }, { s: 'unavailable', lu: 2000 }] });
        case 'recorder/statistics_during_period': return ok({ 'sensor.x': [{ start: 1000, change: 2.5 }, { start: 2000, change: null }] });
        default: return ok(null);
      }
    });
  });
  const port = (wss.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    connections: () => connections,
    push: (msg: unknown) => sockets.forEach((s) => s.send(JSON.stringify(msg))),
    dropAll: () => sockets.forEach((s) => s.terminate()),
    close: () => new Promise<void>((r) => { sockets.forEach((s) => s.terminate()); wss.close(() => r()); }),
  };
}

const until = async (fn: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timeout esperando la condición');
    await new Promise((r) => setTimeout(r, 15));
  }
};

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
});
function setup(token = 'tok', extra: Partial<Parameters<typeof createHaClient>[0]> = {}) {
  const srv = startFakeServer();
  const ha = createHaClient({ getConn: () => ({ url: srv.url, apiKey: token }), minBackoffMs: 30, maxBackoffMs: 120, authRetryMs: 60_000, ...extra });
  cleanup.push(() => ha.stop(), () => srv.close());
  return { srv, ha };
}

describe('Home Assistant client', () => {
  it('without a saved connection the state is unset', () => {
    const ha = createHaClient({ getConn: () => undefined });
    ha.start();
    expect(ha.status()).toBe('unset');
    ha.stop();
  });

  it('authenticates, loads states and registries and subscribes to events', async () => {
    const { srv, ha } = setup();
    ha.start();
    await until(() => ha.status() === 'connected');
    const snap = ha.snapshot();
    expect(Object.keys(snap.states).length).toBe(fixture.states.length);
    expect(snap.areas.length).toBe(fixture.areas.length);
    expect(snap.floors.length).toBe(3);
    expect(snap.devices.length).toBe(fixture.devices.length);
    expect(snap.entities.length).toBe(fixture.entities.length);
    const types = srv.received.map((m) => m.type);
    for (const t of ['get_states', 'config/area_registry/list', 'config/floor_registry/list', 'config/device_registry/list', 'config/entity_registry/list']) expect(types).toContain(t);
    const subs = srv.received.filter((m) => m.type === 'subscribe_events').map((m) => m.event_type);
    expect(subs).toEqual(expect.arrayContaining(['state_changed', 'area_registry_updated', 'entity_registry_updated', 'device_registry_updated']));
    await until(() => ha.snapshot().config.version === '2026.9.4');
  });

  it('state_changed updates the snapshot and notifies onChange', async () => {
    const { srv, ha } = setup();
    const seen: string[] = [];
    ha.onChange((s) => seen.push(`${s.entity_id}=${s.state}`));
    ha.start();
    await until(() => ha.status() === 'connected');
    srv.push({ id: 99, type: 'event', event: { event_type: 'state_changed', data: { entity_id: 'switch.luz_centro_salon', new_state: { entity_id: 'switch.luz_centro_salon', state: 'on', attributes: {} } } } });
    await until(() => seen.length === 1);
    expect(seen[0]).toBe('switch.luz_centro_salon=on');
    expect(ha.snapshot().states['switch.luz_centro_salon'].state).toBe('on');
  });

  it('auth_invalid → down and does not retry in a loop', async () => {
    const { srv, ha } = setup('malo');
    ha.start();
    await until(() => ha.status() === 'down');
    await new Promise((r) => setTimeout(r, 400));
    expect(srv.connections()).toBe(1);
    expect(ha.status()).toBe('down');
  });

  it('if it drops, reconnects and requests get_states again', async () => {
    const { srv, ha } = setup();
    ha.start();
    await until(() => ha.status() === 'connected');
    const before = srv.received.filter((m) => m.type === 'get_states').length;
    srv.dropAll();
    await until(() => ha.status() === 'down');
    expect(Object.keys(ha.snapshot().states).length).toBeGreaterThan(0); // keeps the last state
    await until(() => ha.status() === 'connected');
    expect(srv.received.filter((m) => m.type === 'get_states').length).toBe(before + 1);
  });

  it('retries when Home Assistant accepts the socket but never greets (still starting)', async () => {
    const wss = new WebSocketServer({ port: 0 });
    let connections = 0;
    wss.on('connection', (ws) => {
      connections++;
      // first connection stays silent (HA booting); the second one behaves
      if (connections > 1) ws.send(JSON.stringify({ type: 'auth_required' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.type === 'auth') return ws.send(JSON.stringify({ type: 'auth_ok' }));
        const data = m.type === 'get_states' ? fixture.states : m.type.startsWith('config/') ? [] : null;
        ws.send(JSON.stringify({ id: m.id, type: 'result', success: true, result: data }));
      });
    });
    const port = (wss.address() as { port: number }).port;
    const ha = createHaClient({ getConn: () => ({ url: `http://127.0.0.1:${port}`, apiKey: 'tok' }), minBackoffMs: 30, maxBackoffMs: 120, handshakeTimeoutMs: 150 });
    cleanup.push(() => ha.stop(), () => new Promise<void>((r) => { wss.clients.forEach((c) => c.terminate()); wss.close(() => r()); }));
    ha.start();
    await until(() => ha.status() === 'connected');
    expect(connections).toBeGreaterThan(1);
  });

  it('callService sends call_service with the target', async () => {
    const { srv, ha } = setup();
    ha.start();
    await until(() => ha.status() === 'connected');
    await ha.callService('switch', 'turn_on', { x: 1 }, 'switch.luz_centro_salon');
    const m = srv.received.find((x) => x.type === 'call_service');
    expect(m).toMatchObject({ type: 'call_service', domain: 'switch', service: 'turn_on', service_data: { x: 1 }, target: { entity_id: 'switch.luz_centro_salon' } });
  });

  it('history and statistics convert to [ms, number|null]', async () => {
    const { ha } = setup();
    ha.start();
    await until(() => ha.status() === 'connected');
    expect(await ha.history(['sensor.x'], 0, 5000)).toEqual({ 'sensor.x': [[1_000_000, 10], [2_000_000, null]] });
    expect(await ha.statistics(['sensor.x'], 0, 5000, 'day')).toEqual({ 'sensor.x': [{ start: 1000, change: 2.5 }, { start: 2000, change: null }] });
    expect((await ha.energyPrefs()).energy_sources?.[0].number_energy_price).toBe(0.4);
  });

  it('cameraSnapshot requests /api/camera_proxy with Bearer', async () => {
    const calls: { url: string; auth: string }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), auth: (init?.headers as Record<string, string>).Authorization });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }) as unknown as typeof fetch;
    const ha = createHaClient({ getConn: () => ({ url: 'http://ha:8123/', apiKey: 'tok' }), fetchImpl });
    const r = await ha.cameraSnapshot('camera.calle');
    expect(calls[0]).toEqual({ url: 'http://ha:8123/api/camera_proxy/camera.calle', auth: 'Bearer tok' });
    expect(r.contentType).toBe('image/jpeg');
    expect([...r.body]).toEqual([1, 2, 3]);
  });

  it('restart with another connection reconnects', async () => {
    const a = startFakeServer();
    const b = startFakeServer();
    cleanup.push(() => a.close(), () => b.close());
    let url = a.url;
    const ha = createHaClient({ getConn: () => ({ url, apiKey: 'tok' }), minBackoffMs: 30 });
    cleanup.push(() => ha.stop());
    ha.start();
    await until(() => ha.status() === 'connected');
    url = b.url;
    ha.restart();
    await until(() => b.connections() === 1 && ha.status() === 'connected');
  });
});
