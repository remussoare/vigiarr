import type { Role, UserModule, UserPermissions } from '@vigiarr/shared';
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
