import { getLanguage } from '../../i18n/index.js';
import type { DockerPort, RawContainer } from './port.js';

export interface PortConflictInfo {
  hostPort: number;
  proto: 'tcp' | 'udp';
}

export interface PortOwner {
  name: string;
  project?: string;
  state: string;
  publicPort: number;
  privatePort: number;
  proto: string;
}

const nameOf = (c: RawContainer) => (c.Names[0] ?? c.Id).replace(/^\//, '');

/**
 * Extracts the conflicting host port and protocol from Docker / Compose bind errors, e.g.:
 * - "port for 127.0.0.1:8080:172.16.16.4:8085/tcp: address already in use"
 * - "failed to bind host port for 0.0.0.0:8080:172.17.0.2:80/tcp: address already in use"
 * - "failed to bind host port 0.0.0.0:8080/tcp: address already in use"
 * - "Bind for 0.0.0.0:8080 failed: port is already allocated"
 * - "Bind for [::]:8080 failed: port is already allocated"
 * - "listen tcp 0.0.0.0:8080: bind: address already in use"
 */
export function extractPortConflict(raw: string): PortConflictInfo | null {
  if (!raw || !/address already in use|port is already allocated|ports are not available/i.test(raw)) {
    return null;
  }

  // 1. "port for <hostIp>:<hostPort>:<containerIp>:<containerPort>/<proto>"
  const m1 = raw.match(
    /port\s+for\s+(?:\[[^\]]+\]|[^:\s]+):(\d+):(?:\[[^\]]+\]|[^:\s]+):\d+\/(tcp|udp)/i,
  );
  if (m1) {
    return { hostPort: Number(m1[1]), proto: m1[2].toLowerCase() as 'tcp' | 'udp' };
  }

  // 2. "bind host port <hostIp>:<hostPort>/<proto>" or "Bind for <hostIp>:<hostPort> failed"
  const m2 = raw.match(
    /(?:bind\s+host\s+port|bind\s+for)\s+(?:\[[^\]]+\]|[^:\s]+):(\d+)(?:\/(tcp|udp))?/i,
  );
  if (m2) {
    return { hostPort: Number(m2[1]), proto: (m2[2]?.toLowerCase() as 'tcp' | 'udp') || 'tcp' };
  }

  // 3. "listen tcp4 0.0.0.0:8080: bind: address already in use"
  const m3 = raw.match(/listen\s+(tcp|udp)[46]?\s+(?:\[[^\]]+\]|[^:\s]*):(\d+)/i);
  if (m3) {
    return { hostPort: Number(m3[2]), proto: m3[1].toLowerCase() as 'tcp' | 'udp' };
  }

  // 4. "exposing port TCP 0.0.0.0:8080"
  const m4 = raw.match(/exposing\s+port\s+(tcp|udp)\s+(?:\[[^\]]+\]|[^:\s]+):(\d+)/i);
  if (m4) {
    return { hostPort: Number(m4[2]), proto: m4[1].toLowerCase() as 'tcp' | 'udp' };
  }

  return null;
}

/** Finds Docker containers currently publishing the given host port and protocol. */
export async function findPortOwners(
  docker: DockerPort,
  hostPort: number,
  proto: 'tcp' | 'udp' = 'tcp',
  excludeName?: string,
): Promise<PortOwner[]> {
  let list: RawContainer[];
  try {
    list = await docker.listContainers();
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const owners: PortOwner[] = [];
  for (const c of list) {
    const name = nameOf(c);
    if (excludeName && name === excludeName) continue;
    for (const p of c.Ports ?? []) {
      if (p.PublicPort !== hostPort) continue;
      const pType = (p.Type ?? 'tcp').toLowerCase();
      if (pType !== proto) continue;
      const key = `${name}:${p.PublicPort}:${pType}`;
      if (seen.has(key)) continue;
      seen.add(key);
      owners.push({
        name,
        project: c.Labels?.['com.docker.compose.project'] || undefined,
        state: c.State,
        publicPort: p.PublicPort,
        privatePort: p.PrivatePort,
        proto: pType,
      });
    }
  }
  owners.sort((a, b) => (a.state === 'running' ? 0 : 1) - (b.state === 'running' ? 0 : 1) || a.name.localeCompare(b.name));
  return owners;
}

/**
 * If `rawText` is a Docker/Compose port conflict error, returns a clear human-readable message
 * naming the container(s) occupying that host port (or noting it's a host process outside Docker).
 */
export async function explainPortConflict(
  docker: DockerPort | undefined,
  rawText: string,
  excludeName?: string,
): Promise<string | null> {
  const conflict = extractPortConflict(rawText);
  if (!conflict) return null;

  const lang = getLanguage();
  const portStr = `${conflict.hostPort}/${conflict.proto}`;
  const owners = docker ? await findPortOwners(docker, conflict.hostPort, conflict.proto, excludeName) : [];

  if (owners.length === 1) {
    const o = owners[0];
    if (lang === 'es') {
      const proj = o.project ? ` (proyecto: ${o.project})` : '';
      return `El puerto ${portStr} ya está en uso por el contenedor «${o.name}»${proj}`;
    }
    const proj = o.project ? ` (project: ${o.project})` : '';
    return `Port ${portStr} is already in use by container "${o.name}"${proj}`;
  }

  if (owners.length > 1) {
    const names = owners.map((o) => (lang === 'es' ? `«${o.name}»` : `"${o.name}"`)).join(', ');
    return lang === 'es'
      ? `El puerto ${portStr} ya está en uso por los contenedores: ${names}`
      : `Port ${portStr} is already in use by containers: ${names}`;
  }

  return lang === 'es'
    ? `El puerto ${portStr} ya está en uso por otro proceso del servidor (fuera de Docker)`
    : `Port ${portStr} is already in use by another process on the host (outside Docker)`;
}
