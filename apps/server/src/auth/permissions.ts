import type { AlertItem, AlertsSummary, Role, UserModule, UserPermissions } from '@vigiarr/shared';
import type { CasaState } from '../casa/catalog.js';

export interface PermissionSubject {
  role: Role;
  permissions?: UserPermissions | null;
}

/**
 * Checks whether a user can access a top-level module.
 * Backwards compatible: null/undefined permissions or undefined `modules` preserves default family access.
 */
export function canAccessModule(user: PermissionSubject | undefined, mod: UserModule): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const mods = user.permissions?.modules;
  if (!mods) return true;
  return mods.includes(mod);
}

/** Whether a user can start/stop/restart Docker containers & stacks. Default true for family unless explicitly false. */
export function canControlDocker(user: PermissionSubject | undefined): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (!canAccessModule(user, 'docker')) return false;
  return user.permissions?.canControlDocker !== false;
}

/** Whether a user can pause/resume/cancel/prioritize media downloads. Default true for family unless explicitly false. */
export function canManageDownloads(user: PermissionSubject | undefined): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (!canAccessModule(user, 'multimedia')) return false;
  return user.permissions?.canManageDownloads !== false;
}

/** Returns null if all zones are allowed, or a Set of allowed zone IDs. */
export function allowedZonesOf(user: PermissionSubject | undefined): Set<string> | null {
  if (!user || user.role === 'admin') return null;
  const z = user.permissions?.allowedZones;
  if (!Array.isArray(z)) return null;
  return new Set(z);
}

/** Returns null if all cameras are allowed, or a Set of allowed camera IDs. */
export function allowedCamerasOf(user: PermissionSubject | undefined): Set<string> | null {
  if (!user || user.role === 'admin') return null;
  const c = user.permissions?.allowedCameras;
  if (!Array.isArray(c)) return null;
  return new Set(c);
}

export function isCameraAllowed(user: PermissionSubject | undefined, cameraId: string): boolean {
  const allowed = allowedCamerasOf(user);
  if (!allowed) return true;
  return allowed.has(cameraId);
}

export function isZoneAllowed(user: PermissionSubject | undefined, zoneId: string | null | undefined): boolean {
  const allowed = allowedZonesOf(user);
  if (!allowed) return true;
  if (!zoneId) return false;
  return allowed.has(zoneId);
}

/** Filters CasaState for a user with restricted zones or cameras. Returns state untouched for admins or unrestricted family users. */
export function filterCasaStateForUser(state: CasaState, user: PermissionSubject | undefined): CasaState {
  const zones = allowedZonesOf(user);
  const cams = allowedCamerasOf(user);
  if (!zones && !cams) return state;

  const devices: CasaState['devices'] = {};
  for (const [id, dev] of Object.entries(state.devices)) {
    if (dev.kind === 'camera') {
      if (cams && !cams.has(id)) continue;
      devices[id] = dev;
    } else if (dev.kind === 'person' || dev.kind === 'weather') {
      devices[id] = dev;
    } else {
      if (zones && (!dev.zone || !zones.has(dev.zone))) continue;
      devices[id] = dev;
    }
  }

  const floors = state.floors
    .map((f) => ({
      ...f,
      zones: f.zones
        .filter((z) => !zones || zones.has(z.id))
        .map((z) => ({ ...z, devices: z.devices.filter((id) => Boolean(devices[id])) })),
    }))
    .filter((f) => f.zones.length > 0);

  const quick = state.quick.filter((q) => {
    if (q.id === 'lights-off') return !zones;
    return !q.entityId || Boolean(devices[q.entityId]);
  });

  return {
    ...state,
    floors,
    devices,
    quick,
  };
}

const ALERT_SOURCE_MODULE: Record<AlertItem['source'], UserModule> = {
  casa: 'casa',
  servidor: 'servidor',
  docker: 'docker',
  media: 'multimedia',
};

/** Checks whether a user is allowed to see a given alert (module + camera/zone restrictions for Casa alerts). */
export function canUserSeeAlert(
  user: PermissionSubject | undefined,
  alert: Pick<AlertItem, 'source' | 'entityId'>,
  casaDevices?: Record<string, { kind: string; zone?: string | null }>,
): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (!canAccessModule(user, ALERT_SOURCE_MODULE[alert.source])) return false;
  if (alert.source === 'casa' && alert.entityId) {
    const id = alert.entityId;
    const dev = casaDevices?.[id];
    const isCam = dev?.kind === 'camera' || id.startsWith('camera.') || id.startsWith('onvif:');
    if (isCam) {
      if (!isCameraAllowed(user, id)) return false;
    } else if (dev && !isZoneAllowed(user, dev.zone)) {
      return false;
    }
  }
  return true;
}

/** Filters an AlertsSummary for a user (stripping admin quickActions and out-of-scope alerts for family users). */
export function filterAlertsForUser(
  summary: AlertsSummary,
  user: PermissionSubject | undefined,
  casaDevices?: Record<string, { kind: string; zone?: string | null }>,
): AlertsSummary {
  if (user?.role === 'admin') return summary;
  const alerts = summary.alerts
    .filter((a) => canUserSeeAlert(user, a, casaDevices))
    .map(({ quickAction: _q, ...a }) => a);
  const count = (l: string) => alerts.filter((a) => a.level === l).length;
  return {
    total: alerts.length,
    criticos: count('critico'),
    graves: count('grave'),
    avisos: count('aviso'),
    info: count('info'),
    alerts,
  };
}
