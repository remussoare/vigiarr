import type { ContainerInspect, RawContainer } from './port.js';

export type ContainerState = 'running' | 'exited' | 'restarting' | 'paused' | 'created' | 'dead';
export interface ContainerMetaView {
  status: 'new' | 'visible' | 'hidden';
  important: boolean;
  icon: string | null;
  url: string | null;
  links?: string[] | null;
}
export interface ContainerView {
  id: string;
  name: string;
  stack: string | null;
  service: string | null;
  image: string;
  state: ContainerState;
  health: 'healthy' | 'unhealthy' | 'starting' | null;
  createdAt: number | null;
  startedAt: number | null;
  restartCount: number;
  lastExit: { code: number; oom: boolean; at: number } | null;
  ports: { private: number; public: number; type: 'tcp' | 'udp' }[];
  /** Container IP on its Docker network (the first one with an address). */
  ip: string | null;
  url: string | null;
  /** Links to open the service; the first is `url`. */
  links: string[];
  icon: string;
  isSelf: boolean;
  status: 'new' | 'visible' | 'hidden';
  important: boolean;
  restartPolicy: string | null;
  update?: 'available' | 'up_to_date' | 'unknown';
  /** Published version it can be updated to (if the registry declares it). */
  updateTo?: string | null;
  /** Current local version (if the image declares it). */
  updateFrom?: string | null;
}

/** Is it the Vigiarr container? By the vigiarr.self label (in the image) or by the detected id. */
export function isSelfContainer(c: Pick<RawContainer, 'Id' | 'Labels'>, selfId: string | null): boolean {
  if (c.Labels?.['vigiarr.self'] === 'true') return true;
  return !!selfId && (c.Id.startsWith(selfId) || selfId.startsWith(c.Id.slice(0, 12)));
}

/** The panel's own containers: maintenance tasks and the old one during an update. */
export function isInternal(c: Pick<RawContainer, 'Names' | 'Id' | 'Labels'>): boolean {
  const name = (c.Names[0] ?? c.Id).replace(/^\//, '');
  return c.Labels?.['vigiarr.task'] === 'true' || name.endsWith('-vigiarr-old');
}

const ICONS = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg';

/** dashboard-icons icon name from the image: "linuxserver/sonarr:latest" → sonarr. */
export function iconSlug(image: string): string {
  const noDigest = image.split('@')[0];
  const lastSeg = noDigest.split('/').pop() ?? noDigest;
  return lastSeg.split(':')[0].toLowerCase();
}

/** dashboard-icons icon from the image name. */
export function iconFor(image: string): string {
  return `${ICONS}/${iconSlug(image)}.svg`;
}

const time = (iso: string | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) && t > 0 ? t : null;
};

/** Container IP inside its Docker network (the first one with an address). */
function containerIp(ins: ContainerInspect | null): string | null {
  for (const ep of Object.values(ins?.NetworkSettings?.Networks ?? {})) {
    const ip = (ep as { IPAddress?: string }).IPAddress;
    if (ip) return ip;
  }
  return null;
}

export const KNOWN_SERVICE_WEB_PORTS: Record<string, number> = {
  radarr: 7878,
  sonarr: 8989,
  jellyfin: 8096,
  plex: 32400,
  seerr: 5055,
  overseerr: 5055,
  jellyseerr: 5055,
  transmission: 9091,
  glances: 61208,
  cleanuparr: 11011,
  qbittorrent: 8080,
  prowlarr: 9696,
  bazarr: 6767,
  lidarr: 8686,
  readarr: 8787,
  sabnzbd: 8080,
  adguard: 3000,
  adguardhome: 3000,
  'adguard-home': 3000,
  pihole: 80,
  'pi-hole': 80,
  wg_easy: 51821,
  'wg-easy': 51821,
  mqtt: 1883,
  mosquitto: 1883,
  'eclipse-mosquitto': 1883,
};

export interface ResolvedPort {
  private: number;
  public: number;
  type: 'tcp' | 'udp';
}

/**
 * Extracts all published ports of a container.
 * Reads from raw.Ports, ins.NetworkSettings.Ports, ins.HostConfig.PortBindings and host network mode.
 * NEVER assumes standard ports on the host: always reads the configured public port.
 */
export function extractContainerPorts(raw: RawContainer, ins?: ContainerInspect | null): ResolvedPort[] {
  const result: ResolvedPort[] = [];
  const rawPorts = raw.Ports ?? [];

  // 1. Standard published ports from Docker listContainers
  for (const p of rawPorts) {
    if (p.PublicPort) {
      result.push({
        private: p.PrivatePort,
        public: p.PublicPort,
        type: (p.Type === 'udp' ? 'udp' : 'tcp') as 'tcp' | 'udp',
      });
    }
  }

  // 2. If there are no published ports in raw.Ports, check NetworkSettings.Ports / HostConfig.PortBindings from inspect
  if (result.length === 0 && ins?.NetworkSettings) {
    const netPorts = (ins.NetworkSettings as { Ports?: Record<string, { HostIp?: string; HostPort?: string }[]> }).Ports;
    if (netPorts) {
      for (const [key, bindings] of Object.entries(netPorts)) {
        if (!bindings || !Array.isArray(bindings)) continue;
        const [privStr, typeStr] = key.split('/');
        const priv = parseInt(privStr, 10);
        const type = (typeStr === 'udp' ? 'udp' : 'tcp') as 'tcp' | 'udp';
        for (const b of bindings) {
          if (b.HostPort) {
            result.push({
              private: priv,
              public: parseInt(b.HostPort, 10),
              type,
            });
          }
        }
      }
    }
  }

  if (result.length === 0 && ins?.HostConfig?.PortBindings) {
    for (const [key, bindings] of Object.entries(ins.HostConfig.PortBindings)) {
      if (!bindings || !Array.isArray(bindings)) continue;
      const [privStr, typeStr] = key.split('/');
      const priv = parseInt(privStr, 10);
      const type = (typeStr === 'udp' ? 'udp' : 'tcp') as 'tcp' | 'udp';
      for (const b of bindings) {
        if (b.HostPort) {
          result.push({
            private: priv,
            public: parseInt(b.HostPort, 10),
            type,
          });
        }
      }
    }
  }

  // 3. Containers in host network mode (network_mode: host):
  // The public port is exactly the private port the container listens on.
  const isHostNet = ins?.HostConfig?.NetworkMode === 'host';
  if (isHostNet && result.length === 0) {
    for (const p of rawPorts) {
      if (p.PrivatePort) {
        result.push({
          private: p.PrivatePort,
          public: p.PrivatePort,
          type: (p.Type === 'udp' ? 'udp' : 'tcp') as 'tcp' | 'udp',
        });
      }
    }
    const exposed = (ins?.Config as { ExposedPorts?: Record<string, unknown> } | undefined)?.ExposedPorts;
    if (result.length === 0 && exposed) {
      for (const key of Object.keys(exposed)) {
        const [privStr, typeStr] = key.split('/');
        const priv = parseInt(privStr, 10);
        if (priv) {
          result.push({
            private: priv,
            public: priv,
            type: (typeStr === 'udp' ? 'udp' : 'tcp') as 'tcp' | 'udp',
          });
        }
      }
    }
  }

  // Deduplicate by public + type and sort
  return result
    .filter((p, i) => result.findIndex((q) => q.public === p.public && q.type === p.type) === i)
    .sort((a, b) => a.public - b.public);
}

/**
 * For containers with multiple ports (e.g. Plex 32400 and 3005; Transmission 9091 and 51413),
 * selects the published port that matches the service's internal web port.
 */
export function getPreferredWebPort(ports: ResolvedPort[], serviceOrSlug?: string): ResolvedPort | undefined {
  const tcpPorts = ports.filter((p) => p.type === 'tcp');
  if (tcpPorts.length === 0) return undefined;

  if (serviceOrSlug) {
    const slugKey = serviceOrSlug.toLowerCase();
    const expectedPrivate = KNOWN_SERVICE_WEB_PORTS[slugKey];
    if (expectedPrivate) {
      const match = tcpPorts.find((p) => p.private === expectedPrivate);
      if (match) return match;
    }
  }

  return tcpPorts[0];
}

const VALID_PROXY_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/**
 * Extracts HTTPS URLs from Traefik (`traefik.http.routers.<x>.rule` with `Host(...)`)
 * and Caddy (`caddy`, `caddy_0`, ...) container labels.
 */
export function extractProxyUrls(labels: Record<string, string> | undefined): string[] {
  if (!labels) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const pushUrl = (url: string) => {
    const key = url.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(url);
    }
  };

  for (const [k, rawVal] of Object.entries(labels)) {
    if (!rawVal) continue;
    // Traefik router Host(`domain.tld`) / Host(`a.tld`, `b.tld`)
    if (/^traefik\.http\.routers\.[^.]+\.rule$/i.test(k)) {
      const hostCallRe = /Host\(([^)]+)\)/gi;
      let m: RegExpExecArray | null;
      while ((m = hostCallRe.exec(rawVal)) !== null) {
        const args = m[1];
        const tokenRe = /[`"']([^`"']+)[`"']/g;
        let t: RegExpExecArray | null;
        while ((t = tokenRe.exec(args)) !== null) {
          const host = t[1].trim().toLowerCase();
          if (VALID_PROXY_HOST.test(host)) {
            pushUrl(`https://${host}`);
          }
        }
      }
      continue;
    }

    // Caddy docker proxy labels: `caddy`, `caddy_0`, `caddy_1`, ...
    if (/^caddy(_\d+)?$/i.test(k)) {
      const parts = rawVal.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
      for (const part of parts) {
        const explicitHttp = /^http:\/\//i.test(part);
        const cleaned = part.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '').toLowerCase();
        if (VALID_PROXY_HOST.test(cleaned)) {
          pushUrl(`${explicitHttp ? 'http' : 'https'}://${cleaned}`);
        }
      }
    }
  }

  return out;
}

function safeLabelHttpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    return trimmed;
  } catch {
    return null;
  }
}

function safeLabelIconUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/server/icons/') && !trimmed.includes('..') && !/[\r\n]/.test(trimmed)) {
    return trimmed;
  }
  return safeLabelHttpUrl(trimmed);
}

export function toContainerView(raw: RawContainer, ins: ContainerInspect | null, meta: ContainerMetaView | undefined, opts: { lanHost: string; selfId: string | null; icon?: (image: string) => string }): ContainerView {
  const labels = raw.Labels ?? {};
  const name = (raw.Names[0] ?? raw.Id).replace(/^\//, '');
  const uniquePorts = extractContainerPorts(raw, ins);
  const slug = iconSlug(raw.Image);
  const composeSvc = labels['com.docker.compose.service'];
  const preferredTcp = getPreferredWebPort(uniquePorts, slug) ?? (composeSvc ? getPreferredWebPort(uniquePorts, composeSvc) : undefined) ?? uniquePorts.find((p) => p.type === 'tcp');
  const lanUrl = preferredTcp && opts.lanHost ? `http://${opts.lanHost}:${preferredTcp.public}` : null;
  let links: string[];
  if (meta?.links?.length) {
    links = meta.links;
  } else if (meta?.url) {
    links = [meta.url];
  } else {
    const autoList: string[] = [];
    const seen = new Set<string>();
    const addLink = (u: string | null | undefined) => {
      if (!u) return;
      const key = u.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        autoList.push(u);
      }
    };
    addLink(safeLabelHttpUrl(labels['vigiarr.url']));
    for (const proxyUrl of extractProxyUrls(labels)) addLink(proxyUrl);
    addLink(lanUrl);
    links = autoList;
  }
  const url = links[0] ?? null;
  const health = ins?.State.Health?.Status;
  const finished = time(ins?.State.FinishedAt);
  const isSelf = isSelfContainer(raw, opts.selfId);
  return {
    id: raw.Id,
    name,
    stack: labels['com.docker.compose.project'] ?? null,
    service: labels['com.docker.compose.service'] ?? null,
    image: raw.Image,
    state: (['running', 'exited', 'restarting', 'paused', 'created', 'dead'].includes(raw.State) ? raw.State : 'dead') as ContainerState,
    health: health === 'healthy' || health === 'unhealthy' || health === 'starting' ? health : null,
    createdAt: time(ins?.Created) ?? (raw.Created ? raw.Created * 1000 : null),
    startedAt: raw.State === 'running' ? time(ins?.State.StartedAt) : null,
    restartCount: ins?.RestartCount ?? 0,
    lastExit: ins && finished && raw.State !== 'running' ? { code: ins.State.ExitCode, oom: ins.State.OOMKilled, at: finished } : null,
    ports: uniquePorts,
    ip: containerIp(ins),
    url,
    links,
    icon: meta?.icon ?? safeLabelIconUrl(labels['vigiarr.icon']) ?? (opts.icon ?? iconFor)(raw.Image),
    isSelf,
    status: labels['vigiarr.hide'] === 'true' ? 'hidden' : (meta?.status ?? 'visible'),
    important: meta?.important ?? false,
    restartPolicy: ins?.HostConfig.RestartPolicy?.Name ?? null,
  };
}
