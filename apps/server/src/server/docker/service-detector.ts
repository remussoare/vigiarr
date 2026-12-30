import type { ServiceId } from '@vigiarr/shared';
import type { RawContainer } from './port.js';
import {
  extractContainerPorts,
  getPreferredWebPort,
  iconSlug,
  type ResolvedPort,
} from './model.js';

export {
  extractContainerPorts,
  getPreferredWebPort,
  type ResolvedPort,
};

/**
 * Checks whether a container belongs to a given service (by compose service, name or image).
 */
export function matchesService(container: RawContainer, service: ServiceId): boolean {
  const s = service.toLowerCase();
  const composeSvc = container.Labels?.['com.docker.compose.service']?.toLowerCase();
  if (composeSvc === s) return true;

  const name = (container.Names?.[0] ?? container.Id).replace(/^\//, '').toLowerCase();
  if (name === s || name.includes(s)) return true;

  const image = container.Image.toLowerCase();
  const slug = iconSlug(container.Image);
  if (slug === s || image.includes(`/${s}:`) || image.includes(`/${s}`) || image.includes(s)) return true;

  // Known variants
  if (s === 'seerr') {
    return image.includes('overseerr') || image.includes('jellyseerr') || slug === 'overseerr' || slug === 'jellyseerr';
  }
  if (s === 'qbittorrent') {
    return (
      name.includes('qbit') ||
      image.includes('qbittorrent') ||
      slug.includes('qbittorrent')
    );
  }
  if (s === 'sabnzbd') {
    return (
      name.includes('sabnzbd') ||
      image.includes('sabnzbd') ||
      slug.includes('sabnzbd')
    );
  }
  if (s === 'prowlarr') {
    return (
      name.includes('prowlarr') ||
      image.includes('prowlarr') ||
      slug.includes('prowlarr')
    );
  }
  if (s === 'adguard') {
    return name.includes('adguard') || image.includes('adguard') || slug.includes('adguard');
  }
  if (s === 'pihole') {
    return name.includes('pihole') || name.includes('pi-hole') || image.includes('pihole') || slug.includes('pihole');
  }
  if (s === 'wg_easy') {
    return name.includes('wg-easy') || name.includes('wg_easy') || image.includes('wg-easy') || slug.includes('wg-easy');
  }
  if (s === 'tailscale') {
    return name.includes('headscale') || image.includes('headscale') || slug.includes('headscale');
  }
  if (s === 'mqtt') {
    return (
      name.includes('mosquitto') ||
      image.includes('mosquitto') ||
      slug.includes('mosquitto') ||
      name.includes('emqx') ||
      image.includes('emqx')
    );
  }

  return false;
}

export interface DetectedServiceContainer {
  container: RawContainer;
  url: string;
  port: number;
}

/**
 * Detects a running container for a specific service and returns its real URL and port.
 * Dynamically reads the container's published port or its vigiarr.url label.
 * NEVER assumes default ports.
 */
export function detectServiceContainer(
  containers: RawContainer[],
  service: ServiceId,
  lanHost = 'localhost',
): DetectedServiceContainer | null {
  for (const c of containers) {
    if (!matchesService(c, service)) continue;

    // If it has an explicit vigiarr.url label, use it
    if (c.Labels?.['vigiarr.url']) {
      const explicitUrl = c.Labels['vigiarr.url'];
      try {
        const u = new URL(explicitUrl);
        const port = u.port ? parseInt(u.port, 10) : u.protocol === 'https:' ? 443 : 80;
        return { container: c, url: explicitUrl, port };
      } catch {
        return { container: c, url: explicitUrl, port: 80 };
      }
    }

    const ports = extractContainerPorts(c, null);
    const slug = iconSlug(c.Image);
    let pref = getPreferredWebPort(ports, slug) ?? getPreferredWebPort(ports, service);
    if (service === 'adguard') {
      const tcp = ports.filter((p) => p.type === 'tcp');
      pref = tcp.find((p) => p.private === 3000) ?? tcp.find((p) => p.private === 80) ?? pref;
    }

    if (pref) {
      const cleanHost = lanHost || 'localhost';
      const proto = service === 'mqtt' ? 'mqtt' : 'http';
      return {
        container: c,
        url: `${proto}://${cleanHost}:${pref.public}`,
        port: pref.public,
      };
    }
  }

  return null;
}
