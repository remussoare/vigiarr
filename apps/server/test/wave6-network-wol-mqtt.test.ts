import dgram from 'node:dgram';
import { PassThrough } from 'node:stream';
import { describe, it, expect } from 'vitest';
import { FakeDocker, frame } from '../src/server/docker/fake.js';
import { withUsers, adminCookie, loginCookie, FAMILY_PASS } from './auth-helpers.js';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';
import { buildMagicPacket, sendWakeOnLan, upsertWolDevice } from '../src/server/network/wol.js';
import { runRuleAction } from '../src/rules/actions.js';
import { buildAuthEnv } from '../src/server/projects/git-deploy.js';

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

describe('Wave 6 — Tailscale Docker auto-detection', () => {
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
  it('allows family to read /api/server/network when permitted, but blocks admin WoL mutations', async () => {
    const { app, deps } = await withUsers();
    const dev = upsertWolDevice(deps.db, { name: 'PC', mac: 'AA:BB:CC:DD:EE:01' });
    const fam = await loginCookie(app, 'ana', FAMILY_PASS);

    const read = await app.inject({ method: 'GET', url: '/api/server/network', headers: { cookie: fam } });
    expect(read.statusCode).toBe(200);
    expect(read.json().wolDevices).toHaveLength(1);

    const mutate = await app.inject({
      method: 'POST',
      url: `/api/admin/network/wol/${dev.id}/wake`,
      headers: { cookie: fam },
    });
    expect(mutate.statusCode).toBe(403);
  });
});
