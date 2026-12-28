import { randomBytes } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { onvifCameras } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../crypto/secrets.js';

export interface OnvifCameraPublic {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  zone: string | null;
  outdoor: boolean;
  manufacturer: string | null;
  model: string | null;
  profileToken: string | null;
  rtspMain: string | null;
  rtspSub: string | null;
  snapshotUri: string | null;
  ptzUri: string | null;
  ptzSupported: boolean;
  eventsUri: string | null;
  motionAlerts: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface OnvifCameraSecret extends OnvifCameraPublic {
  password: string;
}

export interface OnvifCameraInput {
  id?: string;
  name: string;
  host: string;
  port?: number;
  username?: string;
  password?: string;
  zone?: string | null;
  outdoor?: boolean;
  manufacturer?: string | null;
  model?: string | null;
  profileToken?: string | null;
  rtspMain?: string | null;
  rtspSub?: string | null;
  snapshotUri?: string | null;
  ptzUri?: string | null;
  ptzSupported?: boolean;
  eventsUri?: string | null;
  motionAlerts?: boolean;
  enabled?: boolean;
}

function toPublic(row: typeof onvifCameras.$inferSelect): OnvifCameraPublic {
  return {
    id: row.id,
    name: row.name,
    host: row.host,
    port: row.port,
    username: row.username,
    hasPassword: Boolean(row.passwordEnc),
    zone: row.zone ?? null,
    outdoor: row.outdoor,
    manufacturer: row.manufacturer ?? null,
    model: row.model ?? null,
    profileToken: row.profileToken ?? null,
    rtspMain: row.rtspMain ?? null,
    rtspSub: row.rtspSub ?? null,
    snapshotUri: row.snapshotUri ?? null,
    ptzUri: row.ptzUri ?? null,
    ptzSupported: row.ptzSupported,
    eventsUri: row.eventsUri ?? null,
    motionAlerts: row.motionAlerts,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toSecret(row: typeof onvifCameras.$inferSelect, secretKey: Buffer): OnvifCameraSecret {
  let password = '';
  if (row.passwordEnc) {
    try {
      password = decryptSecret(row.passwordEnc, secretKey);
    } catch {
      password = '';
    }
  }
  return { ...toPublic(row), password };
}

export function listOnvifCameras(db: Db): OnvifCameraPublic[] {
  return db.select().from(onvifCameras).orderBy(asc(onvifCameras.createdAt)).all().map(toPublic);
}

export function listOnvifCamerasWithSecrets(db: Db, secretKey: Buffer): OnvifCameraSecret[] {
  return db.select().from(onvifCameras).orderBy(asc(onvifCameras.createdAt)).all().map((r) => toSecret(r, secretKey));
}

export function getOnvifCamera(db: Db, secretKey: Buffer, id: string): OnvifCameraSecret | null {
  const row = db.select().from(onvifCameras).where(eq(onvifCameras.id, id)).get();
  return row ? toSecret(row, secretKey) : null;
}

export function upsertOnvifCamera(db: Db, secretKey: Buffer, input: OnvifCameraInput, now = Date.now()): OnvifCameraPublic {
  const id = input.id?.trim() || `onvif:${randomBytes(4).toString('hex')}`;
  const existing = db.select().from(onvifCameras).where(eq(onvifCameras.id, id)).get();

  const passwordEnc =
    input.password !== undefined
      ? input.password
        ? encryptSecret(input.password, secretKey)
        : null
      : (existing?.passwordEnc ?? null);

  if (existing) {
    db.update(onvifCameras)
      .set({
        name: input.name.trim(),
        host: input.host.trim(),
        port: input.port ?? existing.port,
        username: input.username ?? existing.username,
        passwordEnc,
        zone: input.zone !== undefined ? (input.zone || null) : existing.zone,
        outdoor: input.outdoor ?? existing.outdoor,
        manufacturer: input.manufacturer !== undefined ? input.manufacturer : existing.manufacturer,
        model: input.model !== undefined ? input.model : existing.model,
        profileToken: input.profileToken !== undefined ? input.profileToken : existing.profileToken,
        rtspMain: input.rtspMain !== undefined ? input.rtspMain : existing.rtspMain,
        rtspSub: input.rtspSub !== undefined ? input.rtspSub : existing.rtspSub,
        snapshotUri: input.snapshotUri !== undefined ? input.snapshotUri : existing.snapshotUri,
        ptzUri: input.ptzUri !== undefined ? input.ptzUri : existing.ptzUri,
        ptzSupported: input.ptzSupported !== undefined ? input.ptzSupported : existing.ptzSupported,
        eventsUri: input.eventsUri !== undefined ? input.eventsUri : existing.eventsUri,
        motionAlerts: input.motionAlerts ?? existing.motionAlerts,
        enabled: input.enabled ?? existing.enabled,
        updatedAt: now,
      })
      .where(eq(onvifCameras.id, id))
      .run();
  } else {
    db.insert(onvifCameras)
      .values({
        id,
        name: input.name.trim(),
        host: input.host.trim(),
        port: input.port ?? 80,
        username: input.username ?? '',
        passwordEnc,
        zone: input.zone || null,
        outdoor: input.outdoor ?? false,
        manufacturer: input.manufacturer ?? null,
        model: input.model ?? null,
        profileToken: input.profileToken ?? null,
        rtspMain: input.rtspMain ?? null,
        rtspSub: input.rtspSub ?? null,
        snapshotUri: input.snapshotUri ?? null,
        ptzUri: input.ptzUri ?? null,
        ptzSupported: input.ptzSupported ?? false,
        eventsUri: input.eventsUri ?? null,
        motionAlerts: input.motionAlerts ?? true,
        enabled: input.enabled ?? true,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  return toPublic(db.select().from(onvifCameras).where(eq(onvifCameras.id, id)).get()!);
}

export function deleteOnvifCamera(db: Db, id: string): boolean {
  const res = db.delete(onvifCameras).where(eq(onvifCameras.id, id)).run();
  return res.changes > 0;
}

export type CameraMotionScope = 'indoor' | 'outdoor' | 'all' | 'camera';

/** Updates `motionAlerts` on enabled ONVIF cameras matching the requested scope. */
export function setOnvifCamerasMotionAlerts(
  db: Db,
  opts: { scope: CameraMotionScope; cameraId?: string; enabled: boolean },
  now = Date.now(),
): { matched: number; changed: number; names: string[] } {
  const all = db.select().from(onvifCameras).orderBy(asc(onvifCameras.createdAt)).all();
  const targets = all.filter((c) => {
    if (!c.enabled) return false;
    if (opts.scope === 'camera') return Boolean(opts.cameraId && c.id === opts.cameraId);
    if (opts.scope === 'indoor') return !c.outdoor;
    if (opts.scope === 'outdoor') return c.outdoor;
    return true;
  });
  let changed = 0;
  for (const cam of targets) {
    if (cam.motionAlerts !== opts.enabled) {
      db.update(onvifCameras)
        .set({ motionAlerts: opts.enabled, updatedAt: now })
        .where(eq(onvifCameras.id, cam.id))
        .run();
      changed += 1;
    }
  }
  return { matched: targets.length, changed, names: targets.map((c) => c.name) };
}

/** Injects credentials into an RTSP URI for go2rtc (never logged or returned to clients). */
export function buildAuthenticatedRtsp(rtspUrl: string, username: string, password: string): string {
  if (!username) return rtspUrl;
  try {
    const u = new URL(rtspUrl);
    if (!u.username) u.username = username;
    if (!u.password && password) u.password = password;
    return u.toString();
  } catch {
    return rtspUrl;
  }
}
