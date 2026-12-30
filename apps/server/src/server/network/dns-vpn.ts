import type { WolDevice } from '@vigiarr/shared';
import type { AppDeps } from '../../app.js';
import { logAudit } from '../../audit/log.js';
import { getConnection } from '../../connections/store.js';
import type { ProbeResult } from '../../connections/probes.js';
import type { Db } from '../../db/index.js';
import { t } from '../../i18n/index.js';
import type { DockerPort, RawContainer } from '../docker/port.js';
import { demuxDockerOutput } from '../docker/volume-files.js';
import { listWolDevices } from './wol.js';

export interface DnsOverview {
  provider: 'adguard' | 'pihole';
  configured: true;
  available: boolean;
  error?: string;
  protectionEnabled: boolean;
  pausedUntil: number | null;
  queriesToday: number;
  blockedToday: number;
  blockedPercent: number;
}

export interface VpnPeer {
  id?: string;
  name: string;
  ip: string;
  online: boolean;
  lastSeen: number | null;
}

export interface VpnOverview {
  provider: 'tailscale' | 'wg_easy';
  source?: 'api' | 'docker';
  containerName?: string;
  configured: true;
  available: boolean;
  error?: string;
  onlinePeers: number;
  totalPeers: number;
  peers: VpnPeer[];
}

export interface NetworkOverview {
  dns: DnsOverview | null;
  vpn: VpnOverview | null;
  wolDevices: WolDevice[];
  updatedAt: number;
}

type Conn = { url: string; apiKey: string | null };

const CACHE_TTL_MS = 15_000;
const overviewCache = new WeakMap<Db, { at: number; value: NetworkOverview }>();
const resumeTimers = new WeakMap<Db, ReturnType<typeof setTimeout>>();

export function invalidateNetworkCache(db: Db): void {
  overviewCache.delete(db);
}

function cleanBase(url: string): string {
  return url.replace(/\/+$/, '');
}

function basicHeader(apiKey: string | null): Record<string, string> {
  const k = apiKey?.trim();
  if (!k) return {};
  return { Authorization: `Basic ${Buffer.from(k, 'utf8').toString('base64')}` };
}

function extractSessionCookie(res: Response): string | null {
  const raw = res.headers.get('set-cookie');
  if (!raw) return null;
  return raw.split(';')[0]?.trim() || null;
}

async function piholeAuthV6(
  base: string,
  apiKey: string | null,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ supported: boolean; ok: boolean; sid?: string; badAuth?: boolean; status?: number }> {
  try {
    const res = await fetchImpl(`${base}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: apiKey ?? '' }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    if (res.status === 404 || res.status === 405) {
      return { supported: false, ok: false };
    }
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('json') && res.status >= 400 && res.status !== 401 && res.status !== 403) {
      return { supported: false, ok: false };
    }
    const body = (await res.json().catch(() => null)) as {
      session?: { valid?: boolean; sid?: string; message?: string };
    } | null;
    if (!body || !body.session) {
      if (res.status === 401 || res.status === 403) {
        return { supported: true, ok: false, badAuth: true, status: res.status };
      }
      return { supported: false, ok: false };
    }
    if (body.session.valid) {
      return { supported: true, ok: true, sid: body.session.sid ?? '' };
    }
    return { supported: true, ok: false, badAuth: true, status: res.status };
  } catch {
    return { supported: false, ok: false };
  }
}

// ========================================================
// PROBES (used by connections/probes.ts)
// ========================================================

export async function probeAdguard(conn: Conn, fetchImpl: typeof fetch = fetch, timeoutMs = 5000): Promise<ProbeResult> {
  const base = cleanBase(conn.url);
  try {
    const res = await fetchImpl(`${base}/control/status`, {
      headers: basicHeader(conn.apiKey),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, detail: t('connections.probe.badCredentials') };
    }
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { version?: string; running?: boolean } | null;
    return { ok: true, detail: body?.version ? `AdGuard ${body.version}` : 'AdGuard OK' };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return { ok: false, detail: 'timeout' };
    return { ok: false, detail: err.cause?.code ?? err.message };
  }
}

export async function probePihole(conn: Conn, fetchImpl: typeof fetch = fetch, timeoutMs = 5000): Promise<ProbeResult> {
  const base = cleanBase(conn.url);
  try {
    // 1. Try Pi-hole v6 API
    const v6 = await piholeAuthV6(base, conn.apiKey, fetchImpl, timeoutMs);
    if (v6.supported) {
      if (!v6.ok) {
        return { ok: false, detail: v6.badAuth ? t('connections.probe.badCredentials') : `HTTP ${v6.status ?? 401}` };
      }
      const headers: Record<string, string> = {};
      if (v6.sid) headers['X-FTL-SID'] = v6.sid;
      const statsRes = await fetchImpl(`${base}/api/stats/summary`, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'manual',
      });
      if (!statsRes.ok) return { ok: false, detail: `HTTP ${statsRes.status}` };
      return { ok: true, detail: 'Pi-hole v6' };
    }

    // 2. Fallback to Pi-hole v5 API
    const qs = new URLSearchParams({ summaryRaw: '' });
    if (conn.apiKey?.trim()) qs.set('auth', conn.apiKey.trim());
    const v5Res = await fetchImpl(`${base}/admin/api.php?${qs.toString()}`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    if (v5Res.status === 401 || v5Res.status === 403) {
      return { ok: false, detail: t('connections.probe.badApiKey', { status: v5Res.status }) };
    }
    if (!v5Res.ok) return { ok: false, detail: `HTTP ${v5Res.status}` };
    const body = (await v5Res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
    if (!body || Array.isArray(body) || (body.dns_queries_today === undefined && body.status === undefined)) {
      return { ok: false, detail: t('connections.probe.badApiKey', { status: 401 }) };
    }
    return { ok: true, detail: 'Pi-hole v5' };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return { ok: false, detail: 'timeout' };
    return { ok: false, detail: err.cause?.code ?? err.message };
  }
}

export async function probeWgEasy(conn: Conn, fetchImpl: typeof fetch = fetch, timeoutMs = 5000): Promise<ProbeResult> {
  const base = cleanBase(conn.url);
  try {
    const loginRes = await fetchImpl(`${base}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: conn.apiKey ?? '' }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    if (loginRes.status === 401 || loginRes.status === 403) {
      return { ok: false, detail: t('connections.probe.badCredentials') };
    }
    if (!loginRes.ok) return { ok: false, detail: `HTTP ${loginRes.status}` };
    const cookie = extractSessionCookie(loginRes);
    const clientsRes = await fetchImpl(`${base}/api/wireguard/client`, {
      headers: cookie ? { Cookie: cookie } : {},
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    if (clientsRes.status === 401 || clientsRes.status === 403) {
      return { ok: false, detail: t('connections.probe.badCredentials') };
    }
    if (!clientsRes.ok) return { ok: false, detail: `HTTP ${clientsRes.status}` };
    const clients = (await clientsRes.json().catch(() => [])) as unknown[];
    return { ok: true, detail: `wg-easy (${Array.isArray(clients) ? clients.length : 0} peers)` };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return { ok: false, detail: 'timeout' };
    return { ok: false, detail: err.cause?.code ?? err.message };
  }
}

function isHeadscaleUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host !== 'api.tailscale.com';
  } catch {
    return false;
  }
}

export async function probeTailscale(conn: Conn, fetchImpl: typeof fetch = fetch, timeoutMs = 5000): Promise<ProbeResult> {
  const base = cleanBase(conn.url || 'https://api.tailscale.com');
  const headscale = isHeadscaleUrl(base);
  const endpoint = headscale
    ? `${base}/api/v1/node`
    : base.endsWith('/api/v2')
      ? `${base}/tailnet/-/devices`
      : `${base}/api/v2/tailnet/-/devices`;
  try {
    const res = await fetchImpl(endpoint, {
      headers: conn.apiKey?.trim() ? { Authorization: `Bearer ${conn.apiKey.trim()}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, detail: t('connections.probe.badToken', { status: res.status }) };
    }
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
    const body = (await res.json().catch(() => ({}))) as { devices?: unknown[]; nodes?: unknown[] };
    const count = headscale
      ? (Array.isArray(body.nodes) ? body.nodes.length : 0)
      : (Array.isArray(body.devices) ? body.devices.length : 0);
    return { ok: true, detail: headscale ? `Headscale (${count})` : `Tailscale (${count})` };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return { ok: false, detail: 'timeout' };
    return { ok: false, detail: err.cause?.code ?? err.message };
  }
}

// ========================================================
// DATA FETCHERS (DNS + VPN)
// ========================================================

async function fetchAdguardOverview(conn: Conn, fetchImpl: typeof fetch, now: number): Promise<DnsOverview> {
  const base = cleanBase(conn.url);
  const headers = basicHeader(conn.apiKey);
  try {
    const [statusRes, statsRes] = await Promise.all([
      fetchImpl(`${base}/control/status`, { headers, signal: AbortSignal.timeout(5000) }),
      fetchImpl(`${base}/control/stats`, { headers, signal: AbortSignal.timeout(5000) }),
    ]);
    if (!statusRes.ok) {
      return {
        provider: 'adguard',
        configured: true,
        available: false,
        error: `HTTP ${statusRes.status}`,
        protectionEnabled: false,
        pausedUntil: null,
        queriesToday: 0,
        blockedToday: 0,
        blockedPercent: 0,
      };
    }
    const statusJson = (await statusRes.json().catch(() => ({}))) as {
      protection_enabled?: boolean;
      protection_disabled_duration?: number;
    };
    const statsJson = statsRes.ok
      ? ((await statsRes.json().catch(() => ({}))) as {
          num_dns_queries?: number;
          num_blocked_filtering?: number;
        })
      : {};
    const queries = Number(statsJson.num_dns_queries ?? 0) || 0;
    const blocked = Number(statsJson.num_blocked_filtering ?? 0) || 0;
    const pct = queries > 0 ? Math.round((blocked / queries) * 1000) / 10 : 0;
    const disabledDur = Number(statusJson.protection_disabled_duration ?? 0) || 0;
    const enabled = statusJson.protection_enabled !== false;
    return {
      provider: 'adguard',
      configured: true,
      available: true,
      protectionEnabled: enabled,
      pausedUntil: !enabled && disabledDur > 0 ? now + disabledDur : null,
      queriesToday: queries,
      blockedToday: blocked,
      blockedPercent: pct,
    };
  } catch (e) {
    return {
      provider: 'adguard',
      configured: true,
      available: false,
      error: (e as Error).message,
      protectionEnabled: false,
      pausedUntil: null,
      queriesToday: 0,
      blockedToday: 0,
      blockedPercent: 0,
    };
  }
}

async function fetchPiholeOverview(conn: Conn, fetchImpl: typeof fetch, now: number): Promise<DnsOverview> {
  const base = cleanBase(conn.url);
  try {
    const v6 = await piholeAuthV6(base, conn.apiKey, fetchImpl, 5000);
    if (v6.supported) {
      if (!v6.ok) {
        return {
          provider: 'pihole',
          configured: true,
          available: false,
          error: v6.badAuth ? t('connections.probe.badCredentials') : `HTTP ${v6.status ?? 401}`,
          protectionEnabled: false,
          pausedUntil: null,
          queriesToday: 0,
          blockedToday: 0,
          blockedPercent: 0,
        };
      }
      const headers: Record<string, string> = v6.sid ? { 'X-FTL-SID': v6.sid } : {};
      const [statsRes, blockRes] = await Promise.all([
        fetchImpl(`${base}/api/stats/summary`, { headers, signal: AbortSignal.timeout(5000) }),
        fetchImpl(`${base}/api/dns/blocking`, { headers, signal: AbortSignal.timeout(5000) }).catch(() => null),
      ]);
      if (!statsRes.ok) {
        return {
          provider: 'pihole',
          configured: true,
          available: false,
          error: `HTTP ${statsRes.status}`,
          protectionEnabled: false,
          pausedUntil: null,
          queriesToday: 0,
          blockedToday: 0,
          blockedPercent: 0,
        };
      }
      const statsJson = (await statsRes.json().catch(() => ({}))) as {
        queries?: { total?: number; blocked?: number; percent_blocked?: number };
      };
      const blockJson = blockRes?.ok
        ? ((await blockRes.json().catch(() => ({}))) as { blocking?: string | boolean; timer?: number | null })
        : {};
      const queries = Number(statsJson.queries?.total ?? 0) || 0;
      const blocked = Number(statsJson.queries?.blocked ?? 0) || 0;
      const pct =
        typeof statsJson.queries?.percent_blocked === 'number'
          ? Math.round(statsJson.queries.percent_blocked * 10) / 10
          : queries > 0
            ? Math.round((blocked / queries) * 1000) / 10
            : 0;
      const enabled = blockJson.blocking !== 'disabled' && blockJson.blocking !== false;
      const timerSec = typeof blockJson.timer === 'number' && blockJson.timer > 0 ? blockJson.timer : 0;
      return {
        provider: 'pihole',
        configured: true,
        available: true,
        protectionEnabled: enabled,
        pausedUntil: !enabled && timerSec > 0 ? now + timerSec * 1000 : null,
        queriesToday: queries,
        blockedToday: blocked,
        blockedPercent: pct,
      };
    }

    // Pi-hole v5 fallback
    const qs = new URLSearchParams({ summaryRaw: '' });
    if (conn.apiKey?.trim()) qs.set('auth', conn.apiKey.trim());
    const v5Res = await fetchImpl(`${base}/admin/api.php?${qs.toString()}`, { signal: AbortSignal.timeout(5000) });
    if (!v5Res.ok) {
      return {
        provider: 'pihole',
        configured: true,
        available: false,
        error: `HTTP ${v5Res.status}`,
        protectionEnabled: false,
        pausedUntil: null,
        queriesToday: 0,
        blockedToday: 0,
        blockedPercent: 0,
      };
    }
    const body = (await v5Res.json().catch(() => ({}))) as {
      dns_queries_today?: number | string;
      ads_blocked_today?: number | string;
      ads_percentage_today?: number | string;
      status?: string;
    };
    const queries = Number(body.dns_queries_today ?? 0) || 0;
    const blocked = Number(body.ads_blocked_today ?? 0) || 0;
    const rawPct = Number(body.ads_percentage_today);
    const pct = Number.isFinite(rawPct) ? Math.round(rawPct * 10) / 10 : queries > 0 ? Math.round((blocked / queries) * 1000) / 10 : 0;
    return {
      provider: 'pihole',
      configured: true,
      available: true,
      protectionEnabled: body.status !== 'disabled',
      pausedUntil: null,
      queriesToday: queries,
      blockedToday: blocked,
      blockedPercent: pct,
    };
  } catch (e) {
    return {
      provider: 'pihole',
      configured: true,
      available: false,
      error: (e as Error).message,
      protectionEnabled: false,
      pausedUntil: null,
      queriesToday: 0,
      blockedToday: 0,
      blockedPercent: 0,
    };
  }
}

async function fetchTailscaleOverview(conn: Conn, fetchImpl: typeof fetch, now: number): Promise<VpnOverview> {
  const base = cleanBase(conn.url || 'https://api.tailscale.com');
  const headscale = isHeadscaleUrl(base);
  const endpoint = headscale
    ? `${base}/api/v1/node`
    : base.endsWith('/api/v2')
      ? `${base}/tailnet/-/devices`
      : `${base}/api/v2/tailnet/-/devices`;
  try {
    const res = await fetchImpl(endpoint, {
      headers: conn.apiKey?.trim() ? { Authorization: `Bearer ${conn.apiKey.trim()}` } : {},
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return { provider: 'tailscale', configured: true, available: false, error: `HTTP ${res.status}`, onlinePeers: 0, totalPeers: 0, peers: [] };
    }
    const body = (await res.json().catch(() => ({}))) as {
      devices?: Array<{ id?: string; name?: string; hostname?: string; addresses?: string[]; lastSeen?: string; connectedToControl?: boolean }>;
      nodes?: Array<{ id?: string; givenName?: string; name?: string; ipAddresses?: string[]; lastSeen?: string; online?: boolean }>;
    };
    const peers: VpnPeer[] = headscale
      ? (body.nodes ?? []).map((n) => {
          const ts = n.lastSeen ? Date.parse(n.lastSeen) : NaN;
          const lastSeen = Number.isFinite(ts) ? ts : null;
          const online = n.online === true || (lastSeen !== null && now - lastSeen < 5 * 60_000);
          return {
            id: n.id,
            name: n.givenName || n.name || 'node',
            ip: n.ipAddresses?.[0] ?? '',
            online,
            lastSeen,
          };
        })
      : (body.devices ?? []).map((d) => {
          const ts = d.lastSeen ? Date.parse(d.lastSeen) : NaN;
          const lastSeen = Number.isFinite(ts) ? ts : null;
          const online =
            typeof d.connectedToControl === 'boolean'
              ? d.connectedToControl
              : lastSeen !== null && now - lastSeen < 5 * 60_000;
          return {
            id: d.id,
            name: d.hostname || (d.name ? d.name.split('.')[0] : 'device'),
            ip: d.addresses?.[0] ?? '',
            online,
            lastSeen,
          };
        });
    peers.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
    return {
      provider: 'tailscale',
      source: 'api',
      configured: true,
      available: true,
      onlinePeers: peers.filter((p) => p.online).length,
      totalPeers: peers.length,
      peers,
    };
  } catch (e) {
    return { provider: 'tailscale', source: 'api', configured: true, available: false, error: (e as Error).message, onlinePeers: 0, totalPeers: 0, peers: [] };
  }
}

interface TailscaleLocalNode {
  ID?: string;
  HostName?: string;
  DNSName?: string;
  TailscaleIPs?: string[];
  Online?: boolean;
  Active?: boolean;
  LastSeen?: string;
}

interface TailscaleStatusJson {
  BackendState?: string;
  Self?: TailscaleLocalNode;
  Peer?: Record<string, TailscaleLocalNode>;
}

const TAILSCALE_MATCH_RE = /(^|\/|:|-|_)tailscale(\b|\/|:|-|_|$)/i;
const TAILSCALE_OFFICIAL_IMAGE_RE = /(^|\/)(tailscale|linuxserver)\/tailscale(:|$)/i;
const TAILSCALE_MAX_OUTPUT_BYTES = 512 * 1024;

function containerDisplayName(c: RawContainer): string {
  return (c.Names?.[0] ?? c.Id).replace(/^\/+/, '');
}

function scoreTailscaleContainer(c: RawContainer): number {
  const name = containerDisplayName(c).toLowerCase();
  const image = (c.Image ?? '').toLowerCase();
  const svc = (c.Labels?.['com.docker.compose.service'] ?? '').toLowerCase();
  if (!TAILSCALE_MATCH_RE.test(name) && !TAILSCALE_MATCH_RE.test(image) && svc !== 'tailscale') {
    return 0;
  }
  let score = 1;
  if (TAILSCALE_OFFICIAL_IMAGE_RE.test(image)) score += 10;
  if (name === 'tailscale' || svc === 'tailscale') score += 5;
  if (/exporter|metrics|proxy|ui|gui|web/i.test(name) || /exporter|metrics/i.test(image)) score -= 3;
  return Math.max(1, score);
}

async function execCaptureText(
  docker: DockerPort,
  containerId: string,
  cmd: string[],
  timeoutMs = 4000,
): Promise<string> {
  const session = await docker.exec(containerId, { cmd, tty: false });
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) return reject(err);
      const { stdout } = demuxDockerOutput(Buffer.concat(chunks));
      resolve(stdout.toString('utf8'));
    };
    const timer = setTimeout(() => {
      try { session.stream.destroy(); } catch { /* ignore */ }
      finish(new Error('timeout'));
    }, timeoutMs);
    timer.unref?.();
    session.stream.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > TAILSCALE_MAX_OUTPUT_BYTES) {
        try { session.stream.destroy(); } catch { /* ignore */ }
        finish(new Error('output_too_large'));
        return;
      }
      chunks.push(buf);
    });
    session.stream.on('error', (e: Error) => finish(e));
    session.stream.on('end', () => finish());
    session.stream.on('close', () => finish());
  });
}

export function parseTailscaleLocalStatus(rawStdout: string, containerName: string): VpnOverview | null {
  const trimmed = rawStdout.trim();
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart < 0) return null;
  let data: TailscaleStatusJson;
  try {
    data = JSON.parse(trimmed.slice(jsonStart)) as TailscaleStatusJson;
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || (!data.BackendState && !data.Self && !data.Peer)) {
    return null;
  }

  const state = data.BackendState ?? '';
  const hasPeers = Boolean(data.Peer && Object.keys(data.Peer).length > 0);
  if (
    (state === 'NeedsLogin' || state === 'NeedsMachineAuth' || state === 'NoState' || state === 'Stopped') &&
    !hasPeers &&
    data.Self?.Online !== true
  ) {
    return {
      provider: 'tailscale',
      source: 'docker',
      containerName,
      configured: true,
      available: false,
      error: state,
      onlinePeers: 0,
      totalPeers: 0,
      peers: [],
    };
  }

  const rawNodes: Array<{ node: TailscaleLocalNode; isSelf: boolean }> = [];
  if (data.Self && (data.Self.HostName || data.Self.DNSName || data.Self.TailscaleIPs?.length)) {
    rawNodes.push({ node: data.Self, isSelf: true });
  }
  if (data.Peer && typeof data.Peer === 'object') {
    for (const peer of Object.values(data.Peer)) {
      if (peer && typeof peer === 'object') rawNodes.push({ node: peer, isSelf: false });
    }
  }

  const seen = new Set<string>();
  const peers: VpnPeer[] = [];
  for (const { node, isSelf } of rawNodes) {
    const dnsLabel = node.DNSName ? node.DNSName.replace(/\.$/, '').split('.')[0] : '';
    const name = node.HostName?.trim() || dnsLabel || 'device';
    const ips = Array.isArray(node.TailscaleIPs) ? node.TailscaleIPs.filter(Boolean) : [];
    const ip = ips.find((addr) => !addr.includes(':')) ?? ips[0] ?? '';
    const dedupKey = node.ID || `${name}:${ip}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const parsedTs = node.LastSeen ? Date.parse(node.LastSeen) : NaN;
    // Go zero time ("0001-01-01T00:00:00Z") parses to a negative timestamp.
    const lastSeen = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : null;
    const online = isSelf ? (node.Online ?? state === 'Running') : Boolean(node.Online || node.Active);

    peers.push({
      ...(node.ID ? { id: node.ID } : {}),
      name,
      ip,
      online,
      lastSeen,
    });
  }

  peers.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return {
    provider: 'tailscale',
    source: 'docker',
    containerName,
    configured: true,
    available: true,
    onlinePeers: peers.filter((p) => p.online).length,
    totalPeers: peers.length,
    peers,
  };
}

/**
 * Automatically reads live Tailscale peers from a running Tailscale Docker container
 * via `tailscale status --json` (read-only, no API key required).
 */
export async function fetchTailscaleFromDocker(docker: DockerPort): Promise<VpnOverview | null> {
  let containers: RawContainer[];
  try {
    containers = await docker.listContainers();
  } catch {
    return null;
  }

  const selfId = docker.selfId();
  const candidates = containers
    .filter((c) => c.State === 'running' && (!selfId || !c.Id.startsWith(selfId)))
    .map((c) => ({ c, score: scoreTailscaleContainer(c) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  for (const { c } of candidates) {
    const name = containerDisplayName(c);
    try {
      const stdout = await execCaptureText(docker, c.Id, ['tailscale', 'status', '--json']);
      const parsed = parseTailscaleLocalStatus(stdout, name);
      if (parsed) return parsed;
    } catch {
      // Fall through to TS_SOCKET check below
    }

    // Retry once if the container uses a non-default TS_SOCKET path
    try {
      const inspect = await docker.inspectContainer(c.Id);
      const sockEnv = (inspect.Config.Env ?? []).find((e) => e.startsWith('TS_SOCKET='));
      const sockPath = sockEnv?.slice('TS_SOCKET='.length).trim();
      if (sockPath) {
        const stdout = await execCaptureText(docker, c.Id, ['tailscale', `--socket=${sockPath}`, 'status', '--json']);
        const parsed = parseTailscaleLocalStatus(stdout, name);
        if (parsed) return parsed;
      }
    } catch {
      // Try next candidate container if any
    }
  }

  return null;
}

async function fetchWgEasyOverview(conn: Conn, fetchImpl: typeof fetch, now: number): Promise<VpnOverview> {
  const base = cleanBase(conn.url);
  try {
    const loginRes = await fetchImpl(`${base}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: conn.apiKey ?? '' }),
      signal: AbortSignal.timeout(5000),
    });
    if (!loginRes.ok) {
      return { provider: 'wg_easy', configured: true, available: false, error: `HTTP ${loginRes.status}`, onlinePeers: 0, totalPeers: 0, peers: [] };
    }
    const cookie = extractSessionCookie(loginRes);
    const res = await fetchImpl(`${base}/api/wireguard/client`, {
      headers: cookie ? { Cookie: cookie } : {},
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return { provider: 'wg_easy', configured: true, available: false, error: `HTTP ${res.status}`, onlinePeers: 0, totalPeers: 0, peers: [] };
    }
    const list = (await res.json().catch(() => [])) as Array<{
      id?: string;
      name?: string;
      address?: string;
      enabled?: boolean;
      latestHandshakeAt?: string | null;
    }>;
    const peers: VpnPeer[] = (Array.isArray(list) ? list : []).map((c) => {
      const ts = c.latestHandshakeAt ? Date.parse(c.latestHandshakeAt) : NaN;
      const lastSeen = Number.isFinite(ts) ? ts : null;
      const online = c.enabled !== false && lastSeen !== null && now - lastSeen < 3 * 60_000;
      return {
        id: c.id,
        name: c.name || 'peer',
        ip: c.address || '',
        online,
        lastSeen,
      };
    });
    peers.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
    return {
      provider: 'wg_easy',
      source: 'api',
      configured: true,
      available: true,
      onlinePeers: peers.filter((p) => p.online).length,
      totalPeers: peers.length,
      peers,
    };
  } catch (e) {
    return { provider: 'wg_easy', source: 'api', configured: true, available: false, error: (e as Error).message, onlinePeers: 0, totalPeers: 0, peers: [] };
  }
}

/**
 * Returns unified DNS AdBlock (AdGuard Home / Pi-hole), VPN (Tailscale / wg-easy) and Wake-on-LAN state.
 * If no VPN API connection is configured, automatically reads live Tailscale status from a running
 * Tailscale Docker container when available. Cached for 15 seconds per DB instance.
 */
export async function getNetworkOverview(
  deps: Pick<AppDeps, 'db' | 'config' | 'clock' | 'networkFetch'> & { docker?: DockerPort },
  opts: { force?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<NetworkOverview> {
  const now = (deps.clock ?? Date.now)();
  if (!opts.force) {
    const hit = overviewCache.get(deps.db);
    if (hit && now - hit.at < CACHE_TTL_MS) {
      return { ...hit.value, wolDevices: listWolDevices(deps.db) };
    }
  }
  const fetchImpl = opts.fetchImpl ?? deps.networkFetch ?? globalThis.fetch;
  const key = deps.config.secretKey;
  const adguard = getConnection(deps.db, key, 'adguard');
  const pihole = getConnection(deps.db, key, 'pihole');
  const tailscale = getConnection(deps.db, key, 'tailscale');
  const wgEasy = getConnection(deps.db, key, 'wg_easy');

  const [dns, vpn] = await Promise.all([
    adguard?.url
      ? fetchAdguardOverview(adguard, fetchImpl, now)
      : pihole?.url
        ? fetchPiholeOverview(pihole, fetchImpl, now)
        : Promise.resolve(null),
    tailscale?.url
      ? fetchTailscaleOverview(tailscale, fetchImpl, now)
      : wgEasy?.url
        ? fetchWgEasyOverview(wgEasy, fetchImpl, now)
        : deps.docker
          ? fetchTailscaleFromDocker(deps.docker)
          : Promise.resolve(null),
  ]);

  const value: NetworkOverview = {
    dns,
    vpn,
    wolDevices: listWolDevices(deps.db),
    updatedAt: now,
  };
  overviewCache.set(deps.db, { at: now, value });
  return value;
}

/**
 * Enables or temporarily pauses DNS ad-blocking on AdGuard Home or Pi-hole (v6 or v5).
 * Automatically clears cache and records an audit entry.
 */
export async function setDnsProtection(
  deps: Pick<AppDeps, 'db' | 'config' | 'clock' | 'networkFetch'>,
  enabled: boolean,
  pauseMinutes?: number,
  opts: { userId?: number | null; by?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; provider: 'adguard' | 'pihole'; protectionEnabled: boolean; pausedUntil: number | null }> {
  const fetchImpl = opts.fetchImpl ?? deps.networkFetch ?? globalThis.fetch;
  const key = deps.config.secretKey;
  const now = (deps.clock ?? Date.now)();
  const mins = !enabled && typeof pauseMinutes === 'number' && Number.isFinite(pauseMinutes) && pauseMinutes > 0
    ? Math.min(Math.round(pauseMinutes), 1440)
    : undefined;
  const pausedUntil = !enabled && mins ? now + mins * 60_000 : null;

  const existingTimer = resumeTimers.get(deps.db);
  if (existingTimer) {
    clearTimeout(existingTimer);
    resumeTimers.delete(deps.db);
  }

  const adguard = getConnection(deps.db, key, 'adguard');
  if (adguard?.url) {
    const base = cleanBase(adguard.url);
    const headers = { 'Content-Type': 'application/json', ...basicHeader(adguard.apiKey) };
    const durationMs = mins ? mins * 60_000 : undefined;
    // Try modern AdGuard Home endpoint (/control/protection) first, fallback to /control/dns_config
    let res = await fetchImpl(`${base}/control/protection`, {
      method: 'POST',
      headers,
      body: JSON.stringify(enabled ? { enabled: true } : { enabled: false, ...(durationMs ? { duration: durationMs } : {}) }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 404 || res.status === 405) {
      res = await fetchImpl(`${base}/control/dns_config`, {
        method: 'POST',
        headers,
        body: JSON.stringify(
          enabled
            ? { protection_enabled: true }
            : { protection_enabled: false, ...(durationMs ? { protection_disabled_duration: durationMs } : {}) },
        ),
        signal: AbortSignal.timeout(5000),
      });
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!enabled && mins) {
      const timer = setTimeout(() => {
        resumeTimers.delete(deps.db);
        void setDnsProtection(deps, true, undefined, { userId: null, by: 'auto-resume', fetchImpl }).catch(() => undefined);
      }, mins * 60_000);
      timer.unref?.();
      resumeTimers.set(deps.db, timer);
    }
    invalidateNetworkCache(deps.db);
    logAudit(
      deps.db,
      {
        userId: opts.userId ?? null,
        action: 'network.dns_protection',
        target: 'adguard',
        details: { enabled, pauseMinutes: mins ?? null, ...(opts.by ? { by: opts.by } : {}) },
      },
      deps.clock,
    );
    return { ok: true, provider: 'adguard', protectionEnabled: enabled, pausedUntil };
  }

  const pihole = getConnection(deps.db, key, 'pihole');
  if (pihole?.url) {
    const base = cleanBase(pihole.url);
    const v6 = await piholeAuthV6(base, pihole.apiKey, fetchImpl, 5000);
    if (v6.supported) {
      if (!v6.ok) throw new Error('pihole_auth_failed');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (v6.sid) headers['X-FTL-SID'] = v6.sid;
      const res = await fetchImpl(`${base}/api/dns/blocking`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ blocking: enabled, timer: !enabled && mins ? mins * 60 : null }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } else {
      const qs = new URLSearchParams();
      if (enabled) qs.set('enable', '');
      else qs.set('disable', mins ? String(mins * 60) : '0');
      if (pihole.apiKey?.trim()) qs.set('auth', pihole.apiKey.trim());
      const res = await fetchImpl(`${base}/admin/api.php?${qs.toString()}`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    }
    invalidateNetworkCache(deps.db);
    logAudit(
      deps.db,
      {
        userId: opts.userId ?? null,
        action: 'network.dns_protection',
        target: 'pihole',
        details: { enabled, pauseMinutes: mins ?? null, ...(opts.by ? { by: opts.by } : {}) },
      },
      deps.clock,
    );
    return { ok: true, provider: 'pihole', protectionEnabled: enabled, pausedUntil };
  }

  throw new Error('dns_not_configured');
}
