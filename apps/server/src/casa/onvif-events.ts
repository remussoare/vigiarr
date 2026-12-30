import { createWriteStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import type { Db } from '../db/index.js';
import { onvifEvents } from '../db/schema.js';
import { getSettings } from '../settings/store.js';
import type { OnvifCameraSecret } from './onvif-store.js';
import { fetchOnvifSnapshot, type OnvifMotionKind } from './onvif-client.js';
import { go2rtcStreamName } from './go2rtc.js';
import { casaState } from './service.js';

export interface OnvifEventPublic {
  id: number;
  cameraId: string;
  cameraName: string;
  kind: OnvifMotionKind;
  topic: string | null;
  hasPhoto: boolean;
  hasClip: boolean;
  starred: boolean;
  clipBytes: number | null;
  durationSec: number | null;
  createdAt: number;
}

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EVENTS = 200;
const RECORD_COOLDOWN_MS = 10_000;
const CLIP_POST_ROLL_MS = 5_000;
const CLIP_MAX_MS = 120_000;
const CLIP_FALLBACK_MS = 15_000;
const CLIP_MAX_BYTES = 45 * 1024 * 1024;

const lastRecordedAt = new Map<string, number>();
const activeRecordings = new Map<string, AbortController>();

/** Returns true if an ONVIF camera is currently recording an MP4 clip. */
export function isCameraRecording(camId: string): boolean {
  return activeRecordings.has(camId);
}

/** Aborts all active ONVIF background MP4 recordings cleanly (e.g. during server shutdown). */
export function stopAllOnvifRecordings(): void {
  for (const ac of activeRecordings.values()) {
    try {
      ac.abort();
    } catch {
      /* ignore */
    }
  }
  activeRecordings.clear();
}

export function eventsDir(dataDir: string): string {
  return join(dataDir, 'camera-events');
}

function safeFile(dataDir: string, file: string | null): string | null {
  if (!file) return null;
  const clean = basename(file);
  if (!clean || clean !== file) return null;
  return join(eventsDir(dataDir), clean);
}

function removeFileQuiet(p: string | null): void {
  if (!p) return;
  try {
    if (existsSync(p)) unlinkSync(p);
  } catch {
    /* ignore */
  }
}

function toPublic(row: typeof onvifEvents.$inferSelect): OnvifEventPublic {
  return {
    id: row.id,
    cameraId: row.cameraId,
    cameraName: row.cameraName,
    kind: (row.kind as OnvifMotionKind) || 'motion',
    topic: row.topic ?? null,
    hasPhoto: Boolean(row.photoFile),
    hasClip: Boolean(row.clipFile),
    starred: Boolean(row.starred),
    clipBytes: row.clipBytes ?? null,
    durationSec: row.durationSec ?? null,
    createdAt: row.createdAt,
  };
}

export function toggleOnvifEventStar(db: Db, id: number, starred: boolean): OnvifEventPublic | null {
  const row = getOnvifEventRow(db, id);
  if (!row) return null;
  const updated = db.update(onvifEvents).set({ starred }).where(eq(onvifEvents.id, id)).returning().get();
  return updated ? toPublic(updated) : null;
}

export function listOnvifEvents(
  db: Db,
  opts: { cameraId?: string; kind?: string; limit?: number } = {},
): OnvifEventPublic[] {
  const conds = [];
  if (opts.cameraId) conds.push(eq(onvifEvents.cameraId, opts.cameraId));
  if (opts.kind) conds.push(eq(onvifEvents.kind, opts.kind));
  const limit = Math.max(1, Math.min(opts.limit ?? 60, 200));
  const q = conds.length
    ? db.select().from(onvifEvents).where(and(...conds)).orderBy(desc(onvifEvents.createdAt)).limit(limit).all()
    : db.select().from(onvifEvents).orderBy(desc(onvifEvents.createdAt)).limit(limit).all();
  return q.map(toPublic);
}

export function getOnvifEventRow(db: Db, id: number): typeof onvifEvents.$inferSelect | null {
  return db.select().from(onvifEvents).where(eq(onvifEvents.id, id)).get() ?? null;
}

export function deleteOnvifEvent(db: Db, dataDir: string, id: number): boolean {
  const row = getOnvifEventRow(db, id);
  if (!row) return false;
  removeFileQuiet(safeFile(dataDir, row.photoFile));
  removeFileQuiet(safeFile(dataDir, row.clipFile));
  db.delete(onvifEvents).where(eq(onvifEvents.id, id)).run();
  return true;
}

export function clearAllOnvifEvents(db: Db, dataDir: string, opts: { keepStarred?: boolean } = {}): number {
  const keepStarred = opts.keepStarred !== false;
  const rows = keepStarred
    ? db.select().from(onvifEvents).where(eq(onvifEvents.starred, false)).all()
    : db.select().from(onvifEvents).all();
  for (const r of rows) {
    removeFileQuiet(safeFile(dataDir, r.photoFile));
    removeFileQuiet(safeFile(dataDir, r.clipFile));
  }
  if (keepStarred) {
    db.delete(onvifEvents).where(eq(onvifEvents.starred, false)).run();
  } else {
    db.delete(onvifEvents).run();
  }
  return rows.length;
}

export function getOnvifEventsStorageBytes(dataDir: string): number {
  const dir = eventsDir(dataDir);
  if (!existsSync(dir)) return 0;
  let total = 0;
  try {
    for (const f of readdirSync(dir)) {
      try {
        const st = statSync(join(dir, f));
        if (st.isFile()) total += st.size;
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  return total;
}

export function pruneOldOnvifEvents(db: Db, dataDir: string, now = Date.now()): void {
  try {
    const s = getSettings(db);
    const days = s.onvifEventsRetentionDays ?? 7;
    const maxEvents = s.onvifEventsMaxCount ?? MAX_EVENTS;
    const cutoff = now - days * 24 * 60 * 60 * 1000;

    const deleteIdsInChunks = (ids: number[]) => {
      if (ids.length === 0) return;
      db.$client.transaction(() => {
        for (let i = 0; i < ids.length; i += 400) {
          db.delete(onvifEvents).where(inArray(onvifEvents.id, ids.slice(i, i + 400))).run();
        }
      })();
    };

    const old = db
      .select({ id: onvifEvents.id, photoFile: onvifEvents.photoFile, clipFile: onvifEvents.clipFile })
      .from(onvifEvents)
      .where(and(lt(onvifEvents.createdAt, cutoff), eq(onvifEvents.starred, false)))
      .all();
    if (old.length > 0) {
      for (const r of old) {
        removeFileQuiet(safeFile(dataDir, r.photoFile));
        removeFileQuiet(safeFile(dataDir, r.clipFile));
      }
      deleteIdsInChunks(old.map((r) => r.id));
    }

    const all = db
      .select({ id: onvifEvents.id, photoFile: onvifEvents.photoFile, clipFile: onvifEvents.clipFile })
      .from(onvifEvents)
      .where(eq(onvifEvents.starred, false))
      .orderBy(desc(onvifEvents.createdAt), desc(onvifEvents.id))
      .all();
    if (all.length > maxEvents) {
      const excess = all.slice(maxEvents);
      for (const r of excess) {
        removeFileQuiet(safeFile(dataDir, r.photoFile));
        removeFileQuiet(safeFile(dataDir, r.clipFile));
      }
      deleteIdsInChunks(excess.map((r) => r.id));
    }
  } catch {
    /* ignore */
  }
}

export function resolveEventAssetPath(dataDir: string, row: typeof onvifEvents.$inferSelect, kind: 'photo' | 'clip'): string | null {
  const p = safeFile(dataDir, kind === 'photo' ? row.photoFile : row.clipFile);
  return p && existsSync(p) ? p : null;
}

/**
 * Records an ONVIF detection event into SQLite, captures a JPEG snapshot immediately,
 * and records an MP4 clip via go2rtc in the background for as long as motion stays active
 * (with min duration, post-roll buffer, max duration/size safety caps, and automatic pruning).
 */
export async function recordOnvifEvent(
  deps: Pick<AppDeps, 'db' | 'config' | 'go2rtc' | 'onvifFetch' | 'clock'> & Partial<Pick<AppDeps, 'hub' | 'ha' | 'onvifMotion'>>,
  cam: OnvifCameraSecret,
  kind: OnvifMotionKind,
  topic?: string | null,
  opts: { isMotionActive?: () => boolean } = {},
): Promise<number | null> {
  if (activeRecordings.has(cam.id)) return null;
  const now = (deps.clock ?? Date.now)();
  const last = lastRecordedAt.get(cam.id) ?? 0;
  if (now - last < RECORD_COOLDOWN_MS) return null;
  lastRecordedAt.set(cam.id, now);

  const dir = eventsDir(deps.config.dataDir);
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }

  const inserted = deps.db
    .insert(onvifEvents)
    .values({
      cameraId: cam.id,
      cameraName: cam.name,
      kind,
      topic: topic ?? null,
      photoFile: null,
      clipFile: null,
      createdAt: now,
    })
    .returning()
    .get();

  const eventId = inserted.id;

  // 1. Capture snapshot JPEG (best-effort)
  try {
    let snap: { body: Buffer } | null = null;
    if (cam.snapshotUri) {
      snap = await fetchOnvifSnapshot(cam.snapshotUri, cam.username, cam.password, deps.onvifFetch).catch(() => null);
    }
    if (!snap && deps.go2rtc && cam.rtspMain) {
      snap = await deps.go2rtc
        .ensureCameraSynced(cam)
        .then(() => deps.go2rtc!.fetchFrame(go2rtcStreamName(cam.id, false)))
        .catch(() => null);
    }
    if (snap && snap.body.length > 0) {
      const photoFile = `evt_${eventId}.jpg`;
      writeFileSync(join(dir, photoFile), snap.body);
      deps.db.update(onvifEvents).set({ photoFile }).where(eq(onvifEvents.id, eventId)).run();
    }
  } catch {
    /* ignore snapshot failure */
  }

  // 2. Record dynamic MP4 clip via go2rtc in background (non-blocking) unless disabled in settings
  const recordClip = getSettings(deps.db).onvifEventsRecordClip !== false;
  const publishRecState = () => {
    if (deps.hub?.hasSubscribers('casa.state')) {
      deps.hub.publish('casa.state', casaState({ db: deps.db, ha: deps.ha, onvifMotion: deps.onvifMotion }));
    }
  };
  if (recordClip && deps.go2rtc && cam.rtspMain) {
    const ac = new AbortController();
    activeRecordings.set(cam.id, ac);
    publishRecState();
    void (async () => {
      const startedAt = Date.now();
      let inactiveSince: number | null = null;
      const isActive = opts.isMotionActive;

      const maxTimer = setTimeout(() => ac.abort(), isActive ? CLIP_MAX_MS : CLIP_FALLBACK_MS);
      maxTimer.unref?.();

      const pollTimer = isActive
        ? setInterval(() => {
            const nowMs = Date.now();
            const elapsed = nowMs - startedAt;
            if (elapsed >= CLIP_MAX_MS) {
              ac.abort();
              return;
            }
            if (isActive()) {
              inactiveSince = null;
            } else {
              if (inactiveSince === null) inactiveSince = nowMs;
              if (nowMs - inactiveSince >= CLIP_POST_ROLL_MS) {
                ac.abort();
              }
            }
          }, 1000)
        : null;
      pollTimer?.unref?.();

      const clipFile = `evt_${eventId}.mp4`;
      const clipPath = join(dir, clipFile);
      let bytes = 0;
      try {
        await deps.go2rtc!.ensureCameraSynced(cam);
        const { stream } = await deps.go2rtc!.openStream(go2rtcStreamName(cam.id, false), 'mp4', ac.signal);
        const out = createWriteStream(clipPath);
        let writeFailed = false;
        await new Promise<void>((resolve) => {
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            out.end(() => resolve());
          };
          out.once('error', () => {
            writeFailed = true;
            ac.abort();
            if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
            if (!finished) {
              finished = true;
              resolve();
            }
          });
          stream.on('data', (chunk: Buffer) => {
            if (writeFailed) return;
            bytes += chunk.length;
            if (bytes > CLIP_MAX_BYTES) {
              ac.abort();
              if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
            } else {
              out.write(chunk);
            }
          });
          stream.once('end', finish);
          stream.once('close', finish);
          stream.once('error', finish);
        });
        if (!writeFailed && bytes > 4096) {
          const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
          deps.db.update(onvifEvents).set({ clipFile, clipBytes: bytes, durationSec }).where(eq(onvifEvents.id, eventId)).run();
        } else {
          removeFileQuiet(clipPath);
        }
      } catch {
        removeFileQuiet(clipPath);
      } finally {
        clearTimeout(maxTimer);
        if (pollTimer) clearInterval(pollTimer);
        if (activeRecordings.get(cam.id) === ac) activeRecordings.delete(cam.id);
        lastRecordedAt.set(cam.id, (deps.clock ?? Date.now)());
        publishRecState();
      }
    })();
  }

  pruneOldOnvifEvents(deps.db, deps.config.dataDir, now);
  return eventId;
}
