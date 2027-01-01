import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppDeps } from '../app.js';
import { getOnvifCamera } from '../casa/onvif-store.js';
import { fetchOnvifSnapshot } from '../casa/onvif-client.js';
import { go2rtcStreamName } from '../casa/go2rtc.js';
import { t } from '../i18n/index.js';

export interface Photo { contentType: string; body: Buffer }

/** The camera has 5 s to deliver the photo: after that the message goes out anyway, without it. */
export const CAMERA_TIMEOUT_MS = 5_000;
/** Alert photos are kept for one day (as long as an event alert lasts). */
export const PHOTO_MAX_AGE_MS = 24 * 3600_000;

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' };
const TYPE = Object.fromEntries(Object.entries(EXT).map(([t, e]) => [e, t]));

/** Asks Home Assistant or a native ONVIF camera for the current photo. Never throws: if it fails or times out, it returns null. */
export async function takePhoto(
  deps: Pick<AppDeps, 'ha'> & Partial<Pick<AppDeps, 'db' | 'config' | 'go2rtc' | 'onvifFetch'>>,
  camera: string | undefined,
  timeoutMs = CAMERA_TIMEOUT_MS,
): Promise<Photo | null> {
  const id = camera?.trim();
  if (!id) return null;

  if (/^onvif:\S+$/.test(id)) {
    if (!deps.db || !deps.config) return null;
    const cam = getOnvifCamera(deps.db, deps.config.secretKey, id);
    if (!cam || !cam.enabled) return null;
    let timer: NodeJS.Timeout | undefined;
    const capture = async (): Promise<Photo | null> => {
      if (cam.snapshotUri) {
        try {
          const img = await fetchOnvifSnapshot(cam.snapshotUri, cam.username, cam.password, deps.onvifFetch);
          if (img?.body?.length && img.body.length <= POSTER_MAX_BYTES) {
            return { contentType: img.contentType || 'image/jpeg', body: img.body };
          }
        } catch {
          /* fall through to go2rtc */
        }
      }
      if (deps.go2rtc && cam.rtspMain) {
        try {
          await deps.go2rtc.ensureCameraSynced(cam);
          const img = await deps.go2rtc.fetchFrame(go2rtcStreamName(cam.id, false));
          if (img?.body?.length && img.body.length <= POSTER_MAX_BYTES) {
            return { contentType: 'image/jpeg', body: img.body };
          }
        } catch {
          /* ignore */
        }
      }
      return null;
    };
    try {
      return await Promise.race([
        capture(),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timeout')), timeoutMs))),
      ]);
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (!deps.ha || !/^camera\.\S+$/.test(id)) return null;
  let timer: NodeJS.Timeout | undefined;
  try {
    const img = await Promise.race([
      deps.ha.cameraSnapshot(id),
      new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timeout')), timeoutMs))),
    ]);
    return img?.body?.length && img.body.length <= POSTER_MAX_BYTES ? { contentType: img.contentType || 'image/jpeg', body: img.body } : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The poster has 5 s to download and at most 5 MB. */
export const POSTER_TIMEOUT_MS = 5_000;
export const POSTER_MAX_BYTES = 5 * 1024 * 1024;
const POSTER_MAX_REDIRECTS = 3;

export type PosterResult = { ok: true; photo: Photo } | { ok: false; reason: string };

/**
 * Downloads the poster on the server (the URL may carry the Jellyfin, Plex, Radarr or Sonarr key) to upload its bytes.
 * Only http(s), 5 s, 5 MB, content-type image/* and without following redirects to another server. Never throws, and the reason
 * it returns NEVER includes the URL: it is the only thing that can be written to the audit log.
 */
export async function fetchPoster(deps: Pick<AppDeps, 'posterFetch' | 'mediaService'>, rawUrl: string | undefined, timeoutMs = POSTER_TIMEOUT_MS): Promise<PosterResult> {
  const fail = (reason: string): PosterResult => ({ ok: false, reason });
  const trimmed = rawUrl?.trim() ?? '';
  if (trimmed.startsWith('/api/media/poster/') && deps.mediaService?.fetchPoster) {
    try {
      const parsed = new URL(trimmed, 'http://local');
      const parts = parsed.pathname.replace(/^\/api\/media\/poster\//, '').split('/').filter(Boolean);
      const source = parts[0];
      const idOrPath = parts[1] ? decodeURIComponent(parts[1]) : (parsed.searchParams.get('path') ?? '');
      if (source === 'jellyfin' || source === 'plex' || source === 'radarr' || source === 'sonarr') {
        const img = await deps.mediaService.fetchPoster(source, idOrPath);
        if (img && img.bytes.length > 0 && img.bytes.length <= POSTER_MAX_BYTES) {
          return { ok: true, photo: { body: img.bytes, contentType: img.contentType } };
        }
        return fail(t('buttons.poster.failed'));
      }
    } catch {
      return fail(t('buttons.poster.failed'));
    }
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return fail(t('buttons.poster.noPoster'));
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return fail(t('buttons.poster.notHttp'));
  const f = deps.posterFetch ?? fetch;
  const ctrl = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const download = async (): Promise<PosterResult> => {
    let current = url;
    for (let hop = 0; ; hop++) {
      const res = await f(current.toString(), { redirect: 'manual', signal: ctrl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc || hop >= POSTER_MAX_REDIRECTS) return fail(t('buttons.poster.tooManyRedirects'));
        let next: URL;
        try {
          next = new URL(loc, current);
        } catch {
          return fail(t('buttons.poster.badRedirect'));
        }
        if (next.host !== url.host) return fail(t('buttons.poster.otherHost'));
        if (next.protocol !== 'http:' && next.protocol !== 'https:') return fail(t('buttons.poster.redirectNotHttp'));
        current = next;
        continue;
      }
      if (!res.ok) return fail(t('buttons.poster.httpStatus', { status: res.status }));
      const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (!type.startsWith('image/') || type.includes('svg')) return fail(t('buttons.poster.notImage'));
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > POSTER_MAX_BYTES) return fail(t('buttons.poster.tooBig'));
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > POSTER_MAX_BYTES) {
            void reader.cancel().catch(() => undefined);
            return fail(t('buttons.poster.tooBig'));
          }
          chunks.push(value);
        }
      }
      if (!size) return fail(t('buttons.poster.empty'));
      return { ok: true, photo: { contentType: type, body: Buffer.concat(chunks) } };
    }
  };
  try {
    return await Promise.race([
      download(),
      new Promise<PosterResult>((resolve) => (timer = setTimeout(() => { ctrl.abort(); resolve(fail(t('buttons.poster.timeout'))); }, timeoutMs))),
    ]);
  } catch {
    return fail(t('buttons.poster.failed'));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** File name (without extension) of an alert's photo: it is not derived from the alert id. */
export const photoKey = (alertId: string): string => createHash('sha256').update(`foto:${alertId}`).digest('hex').slice(0, 24);
export const photoDir = (deps: Pick<AppDeps, 'config'>) => join(deps.config.dataDir, 'alert-photos');
const photoMetaDir = (deps: Pick<AppDeps, 'config'>) => join(deps.config.dataDir, 'alert-photo-meta');

export type PhotoMeta = { kind: 'camera'; cameraId: string } | { kind: 'poster' };

export function savePhoto(deps: Pick<AppDeps, 'config'>, alertId: string, photo: Photo, meta?: PhotoMeta): void {
  const ext = EXT[photo.contentType.split(';')[0].trim().toLowerCase()] ?? 'jpg';
  const dir = photoDir(deps);
  const key = photoKey(alertId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${key}.${ext}`), photo.body);
  if (meta) {
    const mDir = photoMetaDir(deps);
    mkdirSync(mDir, { recursive: true });
    writeFileSync(join(mDir, `${key}.json`), JSON.stringify(meta));
  }
}

export function readPhotoMeta(deps: Pick<AppDeps, 'config'>, key: string): PhotoMeta | null {
  if (!/^[a-f0-9]{24}$/.test(key)) return null;
  const f = join(photoMetaDir(deps), `${key}.json`);
  if (!existsSync(f)) return null;
  try {
    const parsed = JSON.parse(readFileSync(f, 'utf8')) as Partial<PhotoMeta>;
    if (parsed.kind === 'poster') return { kind: 'poster' };
    if (parsed.kind === 'camera' && typeof parsed.cameraId === 'string') return { kind: 'camera', cameraId: parsed.cameraId };
  } catch {
    /* ignore malformed meta */
  }
  return null;
}

/** The photo stored under that key (the route only accepts 24-character hexadecimal keys). */
export function readPhoto(deps: Pick<AppDeps, 'config'>, key: string): Photo | null {
  if (!/^[a-f0-9]{24}$/.test(key)) return null;
  for (const ext of Object.keys(TYPE)) {
    const f = join(photoDir(deps), `${key}.${ext}`);
    if (existsSync(f)) return { contentType: TYPE[ext], body: readFileSync(f) };
  }
  return null;
}

/** Authenticated route of an alert's photo, if it has one. */
export function photoUrlFor(deps: Pick<AppDeps, 'config'>, alertId: string): string | undefined {
  const key = photoKey(alertId);
  return Object.keys(TYPE).some((ext) => existsSync(join(photoDir(deps), `${key}.${ext}`))) ? `/api/avisos/foto/${key}` : undefined;
}

/** Deletes the photos of alerts that have already expired. Returns how many. */
export function sweepPhotos(deps: Pick<AppDeps, 'config' | 'clock'>, maxAgeMs = PHOTO_MAX_AGE_MS): number {
  const dir = photoDir(deps);
  if (!existsSync(dir)) return 0;
  const now = (deps.clock ?? Date.now)();
  let n = 0;
  for (const f of readdirSync(dir)) {
    try {
      if (now - statSync(join(dir, f)).mtimeMs > maxAgeMs) {
        unlinkSync(join(dir, f));
        n++;
        const key = f.split('.')[0];
        if (key && /^[a-f0-9]{24}$/.test(key)) {
          try {
            unlinkSync(join(photoMetaDir(deps), `${key}.json`));
          } catch {
            /* no meta */
          }
        }
      }
    } catch {
      /* already gone */
    }
  }
  return n;
}
