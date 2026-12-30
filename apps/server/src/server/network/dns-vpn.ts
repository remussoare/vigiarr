import type { WolDevice } from '@vigiarr/shared';
import type { AppDeps } from '../../app.js';
import type { Db } from '../../db/index.js';
import type { DockerPort, RawContainer } from '../docker/port.js';
import { demuxDockerOutput } from '../docker/volume-files.js';
import { listWolDevices } from './wol.js';

export interface VpnPeer {
  id?: string;
  name: string;
  ip: string;
  online: boolean;
  lastSeen: number | null;
}

export interface VpnOverview {
  provider: 'tailscale';
  source: 'docker';
  containerName?: string;
  configured: true;
  available: boolean;
  error?: string;
  onlinePeers: number;
  totalPeers: number;
  peers: VpnPeer[];
}

export interface NetworkOverview {
  vpn: VpnOverview | null;
  wolDevices: WolDevice[];
  updatedAt: number;
}

const CACHE_TTL_MS = 15_000;
const overviewCache = new WeakMap<Db, { at: number; value: NetworkOverview }>();

export function invalidateNetworkCache(db: Db): void {
  overviewCache.delete(db);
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

/**
 * Returns live Tailscale VPN state (auto-detected from Docker) and Wake-on-LAN devices.
 * Cached for 15 seconds per DB instance.
 */
export async function getNetworkOverview(
  deps: Pick<AppDeps, 'db' | 'clock'> & { docker?: DockerPort },
  opts: { force?: boolean } = {},
): Promise<NetworkOverview> {
  const now = (deps.clock ?? Date.now)();
  if (!opts.force) {
    const hit = overviewCache.get(deps.db);
    if (hit && now - hit.at < CACHE_TTL_MS) {
      return { ...hit.value, wolDevices: listWolDevices(deps.db) };
    }
  }

  const vpn = deps.docker ? await fetchTailscaleFromDocker(deps.docker) : null;
  const value: NetworkOverview = {
    vpn,
    wolDevices: listWolDevices(deps.db),
    updatedAt: now,
  };
  overviewCache.set(deps.db, { at: now, value });
  return value;
}
