import dgram from 'node:dgram';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import { describe, it, expect } from 'vitest';
import { FakeDocker, frame } from '../src/server/docker/fake.js';
import { withUsers, adminCookie, loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';
import { saveConnection } from '../src/connections/store.js';
import { probe } from '../src/connections/probes.js';
import { buildMagicPacket, sendWakeOnLan, upsertWolDevice } from '../src/server/network/wol.js';
import { getNetworkOverview, setDnsProtection } from '../src/server/network/dns-vpn.js';
import { listAudit } from '../src/audit/log.js';
import { runRuleAction } from '../src/rules/actions.js';
import {
  decodePublishPacket,
  encodePublish,
  parseMqttPackets,
  probeMqtt,
} from '../src/casa/mqtt-client.js';
import { createMqttBridge } from '../src/casa/mqtt-bridge.js';
import { casaState } from '../src/casa/service.js';
import { energyNow } from '../src/casa/energy-routes.js';
import { evaluateAlerts } from '../src/alerts/engine.js';
import { buildAuthEnv } from '../src/server/projects/git-deploy.js';

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** Minimal local TCP MQTT 3.1.1 broker for deterministic integration tests. */
async function startMockMqttBroker(opts: { connackCode?: number } = {}) {
  const connackCode = opts.connackCode ?? 0x00;
  const receivedSubscribes: string[] = [];
  const receivedPublishes: Array<{ topic: string; payload: string }> = [];
  const clients = new Set<net.Socket>();

  const server = net.createServer((socket) => {
    clients.add(socket);
    let rx = Buffer.alloc(0);
    socket.on('close', () => clients.delete(socket));
    socket.on('data', (chunk) => {
      rx = rx.length ? Buffer.concat([rx, chunk]) : chunk;
      const { packets, rest } = parseMqttPackets(rx);
      rx = rest;
      for (const pkt of packets) {
        if (pkt.type === 1) {
          // CONNECT -> reply CONNACK
          socket.write(Buffer.from([0x20, 0x02, 0x00, connackCode]));
        } else if (pkt.type === 8) {
          // SUBSCRIBE -> parse topic filters and reply SUBACK
          const pid = pkt.payload.readUInt16BE(0);
          let off = 2;
          const granted: number[] = [];
          while (off + 2 <= pkt.payload.length) {
            const len = pkt.payload.readUInt16BE(off);
            const topic = pkt.payload.subarray(off + 2, off + 2 + len).toString('utf8');
            receivedSubscribes.push(topic);
            off += 2 + len + 1;
            granted.push(0x00);
          }
          socket.write(Buffer.from([0x90, 2 + granted.length, (pid >> 8) & 0xff, pid & 0xff, ...granted]));
        } else if (pkt.type === 3) {
          // PUBLISH from client
          const msg = decodePublishPacket(pkt);
          if (msg) receivedPublishes.push({ topic: msg.topic, payload: msg.payload });
        } else if (pkt.type === 12) {
          // PINGREQ -> PINGRESP
          socket.write(Buffer.from([0xd0, 0x00]));
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;

  return {
    port,
    url: `mqtt://127.0.0.1:${port}`,
    receivedSubscribes,
    receivedPublishes,
    publishToClients(topic: string, payload: string) {
      const frame = encodePublish(topic, payload);
      for (const s of clients) {
        if (!s.destroyed) s.write(frame);
      }
    },
    async close() {
      for (const s of clients) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function waitFor(fn: () => boolean, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('waitFor timeout');
}

describe('Wave 6 — Wake-on-LAN (B4)', () => {
  it('builds an exact 102-byte Magic Packet and sends it via UDP to a local ephemeral port', async () => {
    const mac = 'aa-bb-cc-dd-ee-ff';
    const pkt = buildMagicPacket(mac);
    expect(pkt.length).toBe(102);
    expect(pkt.subarray(0, 6)).toEqual(Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
    const expectedMac = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
    for (let i = 0; i < 16; i++) {
      expect(pkt.subarray(6 + i * 6, 6 + (i + 1) * 6)).toEqual(expectedMac);
    }
    expect(() => buildMagicPacket('invalid-mac')).toThrow('invalid_mac');

    // Bind a local UDP listener and verify exact 102-byte payload arrives
    const receiver = dgram.createSocket('udp4');
    await new Promise<void>((resolve) => receiver.bind(0, '127.0.0.1', resolve));
    const port = receiver.address().port;
    const receivedPromise = new Promise<Buffer>((resolve) => {
      receiver.once('message', (msg) => resolve(Buffer.from(msg)));
    });

    try {
      const sent = await sendWakeOnLan('AA:BB:CC:DD:EE:FF', '127.0.0.1', port);
      expect(sent).toMatchObject({ bytes: 102, mac: 'AA:BB:CC:DD:EE:FF', broadcastIp: '127.0.0.1', port });
      const received = await receivedPromise;
      expect(received).toEqual(pkt);
    } finally {
      receiver.close();
    }
  });

  it('supports WoL CRUD API, wake endpoint and wol_wake automation rule action', async () => {
    const { app, deps } = await withUsers();
    const cookie = await adminCookie(app);
    const receiver = dgram.createSocket('udp4');
    await new Promise<void>((resolve) => receiver.bind(0, '127.0.0.1', resolve));
    const port = receiver.address().port;
    const packets: Buffer[] = [];
    receiver.on('message', (m) => packets.push(Buffer.from(m)));

    try {
      const created = await app.inject({
        method: 'POST',
        url: '/api/admin/network/wol',
        headers: { cookie },
        payload: { name: 'NAS Casa', mac: '11:22:33:44:55:66', broadcastIp: '127.0.0.1', port },
      });
      expect(created.statusCode).toBe(200);
      const dev = created.json();
      expect(dev.name).toBe('NAS Casa');
      expect(dev.mac).toBe('11:22:33:44:55:66');

      const wake = await app.inject({
        method: 'POST',
        url: `/api/admin/network/wol/${dev.id}/wake`,
        headers: { cookie },
      });
      expect(wake.statusCode).toBe(200);
      expect(wake.json().bytes).toBe(102);

      // Automation rule action wol_wake
      const ok = await runRuleAction(
        deps,
        { type: 'wol_wake', deviceId: dev.id },
        { ruleId: 'r1', ruleName: 'Wake NAS', vars: {}, casa: null },
      );
      expect(ok).toBe(true);

      await waitFor(() => packets.length >= 2);
      expect(packets[0]).toEqual(buildMagicPacket('11:22:33:44:55:66'));
      expect(packets[1]).toEqual(buildMagicPacket('11:22:33:44:55:66'));
    } finally {
      receiver.close();
    }
  });
});

describe('Wave 6 — AdGuard Home, Pi-hole, Tailscale & wg-easy (B4)', () => {
  it('reads AdGuard Home stats, pauses protection temporarily and logs audit', async () => {
    let protectionEnabled = true;
    let lastDuration = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/control/status')) {
        expect((init?.headers as Record<string, string>)?.Authorization).toMatch(/^Basic /);
        return jsonRes({ version: 'v0.107.52', protection_enabled: protectionEnabled, protection_disabled_duration: lastDuration });
      }
      if (url.endsWith('/control/stats')) {
        return jsonRes({ num_dns_queries: 10000, num_blocked_filtering: 2350 });
      }
      if (url.endsWith('/control/protection') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        protectionEnabled = body.enabled;
        lastDuration = body.duration ?? 0;
        return jsonRes({ ok: true });
      }
      return jsonRes({ error: 'not_found' }, 404);
    };

    const { deps } = await makeApp({ networkFetch: mockFetch });
    saveConnection(deps.db, deps.config.secretKey, 'adguard', { url: 'http://adguard.local:3000', apiKey: 'admin:secret' });

    const p = await probe('adguard', { url: 'http://adguard.local:3000', apiKey: 'admin:secret' }, mockFetch);
    expect(p).toEqual({ ok: true, detail: 'AdGuard v0.107.52' });

    const ov1 = await getNetworkOverview(deps);
    expect(ov1.dns).toMatchObject({
      provider: 'adguard',
      available: true,
      protectionEnabled: true,
      queriesToday: 10000,
      blockedToday: 2350,
      blockedPercent: 23.5,
    });

    const paused = await setDnsProtection(deps, false, 5, { userId: null, by: 'test' });
    expect(paused.ok).toBe(true);
    expect(paused.protectionEnabled).toBe(false);
    expect(lastDuration).toBe(5 * 60_000);
    expect(listAudit(deps.db, { limit: 5 }).some((a) => a.action === 'network.dns_protection')).toBe(true);

    const ov2 = await getNetworkOverview(deps);
    expect(ov2.dns?.protectionEnabled).toBe(false);

    // Re-enable cleanly so no pending timer remains
    await setDnsProtection(deps, true, undefined, { userId: null, by: 'test' });
    expect(protectionEnabled).toBe(true);
  });

  it('supports Pi-hole v6 and v5 stats + temporary pause, plus Tailscale & wg-easy VPN overview', async () => {
    let blocking = true;
    let disableTimer: number | null = null;
    const piholeV6Fetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/auth') && init?.method === 'POST') {
        return jsonRes({ session: { valid: true, sid: 'sid-123' } });
      }
      if (url.endsWith('/api/stats/summary')) {
        return jsonRes({ queries: { total: 4000, blocked: 800, percent_blocked: 20 } });
      }
      if (url.endsWith('/api/dns/blocking') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        blocking = body.blocking;
        disableTimer = body.timer;
        return jsonRes({ blocking: blocking ? 'enabled' : 'disabled', timer: disableTimer });
      }
      if (url.endsWith('/api/dns/blocking')) {
        return jsonRes({ blocking: blocking ? 'enabled' : 'disabled', timer: disableTimer });
      }
      if (url.includes('/api/v2/tailnet/-/devices')) {
        return jsonRes({
          devices: [
            { id: 'd1', hostname: 'homeserver', addresses: ['100.64.0.1'], connectedToControl: true, lastSeen: new Date().toISOString() },
            { id: 'd2', hostname: 'iphone', addresses: ['100.64.0.2'], connectedToControl: false, lastSeen: '2025-01-01T00:00:00Z' },
          ],
        });
      }
      return jsonRes({}, 404);
    };

    const { app, deps } = await makeApp({ networkFetch: piholeV6Fetch });
    await createUser(deps.db, { username: 'admin', password: 'password-largo', role: 'admin' });
    const cookie = await adminCookie(app, 'admin', 'password-largo');

    saveConnection(deps.db, deps.config.secretKey, 'pihole', { url: 'http://pihole.local', apiKey: 'pass123' });
    saveConnection(deps.db, deps.config.secretKey, 'tailscale', { url: 'https://api.tailscale.com', apiKey: 'tskey-api-xyz' });

    expect(await probe('pihole', { url: 'http://pihole.local', apiKey: 'pass123' }, piholeV6Fetch)).toEqual({ ok: true, detail: 'Pi-hole v6' });
    expect(await probe('tailscale', { url: 'https://api.tailscale.com', apiKey: 'tskey-api-xyz' }, piholeV6Fetch)).toEqual({ ok: true, detail: 'Tailscale (2)' });

    const res = await app.inject({ method: 'GET', url: '/api/server/network', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      dns: { provider: 'pihole', available: true, protectionEnabled: true, queriesToday: 4000, blockedToday: 800, blockedPercent: 20 },
      vpn: { provider: 'tailscale', available: true, onlinePeers: 1, totalPeers: 2 },
    });

    const pauseRes = await app.inject({
      method: 'POST',
      url: '/api/admin/network/dns/protection',
      headers: { cookie },
      payload: { enabled: false, pauseMinutes: 15 },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect(blocking).toBe(false);
    expect(disableTimer).toBe(900);

    // Also test Pi-hole v5 fallback and wg-easy probe
    const v5AndWgFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/auth')) return jsonRes({}, 404);
      if (url.includes('/admin/api.php?summaryRaw')) {
        return jsonRes({ dns_queries_today: 500, ads_blocked_today: 50, ads_percentage_today: 10, status: 'enabled' });
      }
      if (url.endsWith('/api/session') && init?.method === 'POST') {
        return jsonRes({ ok: true }, 200, { 'set-cookie': 'connect.sid=abc; Path=/; HttpOnly' });
      }
      if (url.endsWith('/api/wireguard/client')) {
        return jsonRes([{ id: 'c1', name: 'laptop', address: '10.8.0.2', enabled: true, latestHandshakeAt: new Date().toISOString() }]);
      }
      return jsonRes({}, 404);
    };
    expect(await probe('pihole', { url: 'http://pihole-v5.local', apiKey: 'tok' }, v5AndWgFetch)).toEqual({ ok: true, detail: 'Pi-hole v5' });
    expect(await probe('wg_easy', { url: 'http://wg.local:51821', apiKey: 'pw' }, v5AndWgFetch)).toEqual({ ok: true, detail: 'wg-easy (1 peers)' });
  });

  it('automatically reads Tailscale peers from a running Tailscale Docker container without API key', async () => {
    const docker = new FakeDocker([
      { id: 'exp111111111', name: 'tailscale-exporter', image: 'prom/tailscale-exporter:latest', state: 'running' },
      { id: 'ts0000000001', name: 'tailscale', image: 'tailscale/tailscale:latest', state: 'running', env: ['TS_SOCKET=/tmp/ts.sock'] },
    ]);
    docker.execFor = (c, opts) => {
      const stream = new PassThrough();
      if (c.name === 'tailscale' && opts.cmd.includes('--socket=/tmp/ts.sock')) {
        const payload = JSON.stringify({
          BackendState: 'Running',
          Self: {
            ID: 'self-1',
            HostName: 'homelab',
            DNSName: 'homelab.tail123.ts.net.',
            TailscaleIPs: ['fd7a:115c:a1e0::1', '100.64.0.1'],
            Online: true,
          },
          Peer: {
            k1: {
              ID: 'peer-1',
              HostName: 'macbook',
              TailscaleIPs: ['100.64.0.10'],
              Online: true,
              LastSeen: '0001-01-01T00:00:00Z',
            },
            k2: {
              ID: 'peer-2',
              DNSName: 'iphone.tail123.ts.net.',
              TailscaleIPs: ['100.64.0.11'],
              Online: false,
              LastSeen: '2026-12-30T10:00:00Z',
            },
          },
        });
        stream.end(frame('stdout', payload));
      } else {
        stream.end(frame('stderr', 'failed to connect to local tailscaled\n'));
      }
      return { stream, resize: async () => undefined };
    };

    const { app, deps } = await makeApp({ docker });
    await createUser(deps.db, { username: 'admin', password: 'password-largo', role: 'admin' });
    const cookie = await adminCookie(app, 'admin', 'password-largo');

    // No Tailscale API connection saved in DB — should auto-detect Docker container!
    const res = await app.inject({ method: 'GET', url: '/api/server/network', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.vpn).toMatchObject({
      provider: 'tailscale',
      source: 'docker',
      containerName: 'tailscale',
      available: true,
      onlinePeers: 2,
      totalPeers: 3,
    });
    expect(body.vpn.peers).toEqual([
      { id: 'self-1', name: 'homelab', ip: '100.64.0.1', online: true, lastSeen: null },
      { id: 'peer-1', name: 'macbook', ip: '100.64.0.10', online: true, lastSeen: null },
      { id: 'peer-2', name: 'iphone', ip: '100.64.0.11', online: false, lastSeen: Date.parse('2026-12-30T10:00:00Z') },
    ]);
  });
});

describe('Wave 6 — Native MQTT 3.1.1 & Zigbee2MQTT bridge without Home Assistant (B8)', () => {
  it('connects to local TCP MQTT broker, populates CasaState from Zigbee2MQTT, enables features.casa, alerts on leak and publishes toggle', async () => {
    const broker = await startMockMqttBroker();
    const mqtt = createMqttBridge({
      getConn: () => ({ url: broker.url, apiKey: 'vigiarr:secret' }),
    });

    try {
      // 1. Probe MQTT broker
      const probeRes = await probeMqtt(broker.url, 'vigiarr:secret');
      expect(probeRes).toEqual({ ok: true, detail: 'MQTT 3.1.1 OK' });

      const { app, deps } = await makeApp({ mqtt });
      await createUser(deps.db, { username: 'admin', password: 'password-largo', role: 'admin' });
      const cookie = await adminCookie(app, 'admin', 'password-largo');

      mqtt.start();
      await waitFor(() => mqtt.status() === 'connected' && broker.receivedSubscribes.includes('zigbee2mqtt/#'));
      expect(broker.receivedSubscribes).toContain('homeassistant/#');

      // 2. Broker sends zigbee2mqtt/bridge/devices + states
      broker.publishToClients(
        'zigbee2mqtt/bridge/devices',
        JSON.stringify([
          { friendly_name: 'Coordinator', type: 'Coordinator' },
          {
            friendly_name: 'enchufe_rack',
            type: 'Router',
            definition: {
              exposes: [
                { type: 'switch', features: [{ type: 'binary', name: 'state', property: 'state' }] },
                { type: 'numeric', name: 'power', property: 'power' },
                { type: 'numeric', name: 'energy', property: 'energy' },
              ],
            },
          },
          {
            friendly_name: 'fuga_cocina',
            type: 'EndDevice',
            definition: {
              exposes: [
                { type: 'binary', name: 'water_leak', property: 'water_leak' },
                { type: 'numeric', name: 'battery', property: 'battery' },
              ],
            },
          },
        ]),
      );

      broker.publishToClients(
        'zigbee2mqtt/enchufe_rack',
        JSON.stringify({ state: 'ON', power: 142, energy: 3.4 }),
      );
      broker.publishToClients(
        'zigbee2mqtt/fuga_cocina',
        JSON.stringify({ water_leak: true, battery: 12 }),
      );

      await waitFor(() => {
        const st = casaState(deps);
        return (
          st.devices['mqtt:z2m:enchufe_rack']?.state === 'on' &&
          st.devices['mqtt:z2m:fuga_cocina']?.state === 'on'
        );
      });

      const state = casaState(deps);
      expect(state.status).toBe('connected');
      expect(state.floors.some((f) => f.zones.some((z) => z.name === 'MQTT / Zigbee'))).toBe(true);
      expect(state.devices['mqtt:z2m:enchufe_rack']).toMatchObject({
        kind: 'appliance',
        state: 'on',
        available: true,
      });
      expect(state.devices['mqtt:z2m:fuga_cocina']).toMatchObject({
        kind: 'sensor',
        state: 'on',
        attrs: { deviceClass: 'moisture', battery: 12, source: 'mqtt' },
      });

      // 3. /api/features enables casa automatically without Home Assistant!
      const feat = await app.inject({ method: 'GET', url: '/api/features', headers: { cookie } });
      expect(feat.statusCode).toBe(200);
      expect(feat.json().casa).toBe(true);

      // 4. Energy endpoint exposes MQTT power consumers without Home Assistant
      const energy = energyNow(deps);
      expect('consumers' in energy && energy.consumers[0]).toMatchObject({
        id: 'mqtt:z2m:enchufe_rack',
        w: 142,
      });

      // 5. Alerts engine automatically triggers water leak & low battery alerts for MQTT sensors
      const summary = await evaluateAlerts(deps);
      expect(summary.alerts.some((a) => a.id === 'casa:moisture:mqtt:z2m:fuga_cocina' && a.level === 'critico')).toBe(true);
      expect(summary.alerts.some((a) => a.id === 'casa:battery:mqtt:z2m:fuga_cocina')).toBe(true);

      // 6. Toggle mqtt:* device via POST /api/casa/action -> verifies PUBLISH to zigbee2mqtt/enchufe_rack/set
      const act = await app.inject({
        method: 'POST',
        url: '/api/casa/action',
        headers: { cookie },
        payload: { entityId: 'mqtt:z2m:enchufe_rack', action: 'off' },
      });
      expect(act.statusCode).toBe(200);
      await waitFor(() =>
        broker.receivedPublishes.some(
          (p) => p.topic === 'zigbee2mqtt/enchufe_rack/set' && p.payload === JSON.stringify({ state: 'OFF' }),
        ),
      );

      // 7. Home Assistant MQTT Discovery (Shelly / Tasmota)
      broker.publishToClients(
        'homeassistant/switch/shelly_rack/config',
        JSON.stringify({
          name: 'Shelly Rack',
          state_topic: 'shellies/shelly1/relay/0',
          command_topic: 'shellies/shelly1/relay/0/command',
          payload_on: 'on',
          payload_off: 'off',
        }),
      );
      await waitFor(() => broker.receivedSubscribes.includes('shellies/shelly1/relay/0'));
      broker.publishToClients('shellies/shelly1/relay/0', 'on');
      await waitFor(() => casaState(deps).devices['mqtt:ha:switch_shelly_rack']?.state === 'on');

      const toggleShelly = await app.inject({
        method: 'POST',
        url: '/api/casa/action',
        headers: { cookie },
        payload: { entityId: 'mqtt:ha:switch_shelly_rack', action: 'off' },
      });
      expect(toggleShelly.statusCode).toBe(200);
      await waitFor(() =>
        broker.receivedPublishes.some(
          (p) => p.topic === 'shellies/shelly1/relay/0/command' && p.payload === 'off',
        ),
      );

      await app.close();
    } finally {
      mqtt.stop();
      await broker.close();
    }
  });

  it('rejects bad MQTT credentials when broker returns CONNACK 0x04', async () => {
    const broker = await startMockMqttBroker({ connackCode: 0x04 });
    try {
      const res = await probeMqtt(broker.url, 'bad:creds');
      expect(res.ok).toBe(false);
    } finally {
      await broker.close();
    }
  });
});

describe('Wave 6 — Git Deploy Forgejo auth owner inference', () => {
  it('infers repository owner from URL path when user is blank before falling back to git', () => {
    const env = buildAuthEnv('https://git.remuss.dev/remussoare/tradingflow.git', 'tok123', '');
    const decoded = Buffer.from(env.GIT_CONFIG_VALUE_0.replace('Authorization: Basic ', ''), 'base64').toString('utf8');
    expect(decoded).toBe('remussoare:tok123');

    const explicit = buildAuthEnv('https://git.remuss.dev/remussoare/tradingflow.git', 'tok123', 'custom-user');
    const explicitDecoded = Buffer.from(explicit.GIT_CONFIG_VALUE_0.replace('Authorization: Basic ', ''), 'base64').toString('utf8');
    expect(explicitDecoded).toBe('custom-user:tok123');

    const fallback = buildAuthEnv('https://git.remuss.dev/repo.git', 'tok123', '');
    const fallbackDecoded = Buffer.from(fallback.GIT_CONFIG_VALUE_0.replace('Authorization: Basic ', ''), 'base64').toString('utf8');
    expect(fallbackDecoded).toBe('git:tok123');
  });
});

describe('Wave 6 — Family permissions on /api/server/network & admin routes', () => {
  it('allows family to read /api/server/network when permitted, but blocks admin DNS/WoL mutations', async () => {
    const { app, deps } = await withUsers();
    upsertWolDevice(deps.db, { name: 'PC', mac: 'AA:BB:CC:DD:EE:01' });
    const fam = await loginCookie(app, 'ana', FAMILY_PASS);

    const read = await app.inject({ method: 'GET', url: '/api/server/network', headers: { cookie: fam } });
    expect(read.statusCode).toBe(200);
    expect(read.json().wolDevices).toHaveLength(1);

    const mutate = await app.inject({
      method: 'POST',
      url: '/api/admin/network/dns/protection',
      headers: { cookie: fam },
      payload: { enabled: false, pauseMinutes: 5 },
    });
    expect(mutate.statusCode).toBe(403);
  });
});
