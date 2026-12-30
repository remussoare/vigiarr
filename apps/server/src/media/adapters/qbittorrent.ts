import { createHash } from 'node:crypto';
import type { DownloadItem, DownloadPriority, DownloadStatus } from '@vigiarr/shared';
import { t } from '../../i18n/index.js';
import { cleanUrl, formatBytes, safeFetch, type ConnectionConfig } from './types.js';

interface QbittorrentRawTorrent {
  hash: string;
  name?: string;
  state?: string;
  progress?: number;
  dlspeed?: number;
  upspeed?: number;
  eta?: number;
  size?: number;
  total_size?: number;
  downloaded?: number;
  save_path?: string;
  content_path?: string;
  priority?: number;
}

const SID_TTL_MS = 10 * 60_000;
const sidCache = new Map<string, { sid: string; keyHash: string; expiresAt: number }>();

export function clearQbittorrentSessionCache(): void {
  sidCache.clear();
}

export function parseQbittorrentCredentials(apiKey?: string | null): { username: string; password: string } | null {
  if (!apiKey || !apiKey.trim()) return null;
  const idx = apiKey.indexOf(':');
  if (idx < 0) return { username: apiKey, password: '' };
  return { username: apiKey.slice(0, idx), password: apiKey.slice(idx + 1) };
}

function credHash(apiKey?: string | null): string {
  return createHash('sha256').update(apiKey ?? '').digest('hex').slice(0, 16);
}

function extractSidCookie(res: Response): string | null {
  const headersAny = res.headers as Headers & { getSetCookie?: () => string[] };
  const rawCookies: string[] =
    typeof headersAny.getSetCookie === 'function'
      ? headersAny.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];
  for (const c of rawCookies) {
    const match = c.match(/(?:^|,\s*|;\s*)SID=([^;\s]+)/i);
    if (match?.[1]) return `SID=${match[1]}`;
  }
  return null;
}

export async function loginQbittorrent(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; cookie: string | null; badCredentials?: boolean; status?: number }> {
  const base = cleanUrl(conn.url);
  const creds = parseQbittorrentCredentials(conn.apiKey);
  if (!creds) return { ok: true, cookie: null };

  const keyHash = credHash(conn.apiKey);
  const cached = sidCache.get(base);
  if (cached && cached.keyHash === keyHash && Date.now() < cached.expiresAt) {
    return { ok: true, cookie: cached.sid };
  }

  let origin = base;
  try {
    origin = new URL(base).origin;
  } catch {
    /* ignore */
  }

  const body = new URLSearchParams({ username: creds.username, password: creds.password }).toString();
  const res = await safeFetch(
    `${base}/api/v2/auth/login`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: base,
        Origin: origin,
      },
      body,
    },
    fetchImpl,
  );
  if (!res) return { ok: false, cookie: null };
  if (!res.ok) return { ok: false, cookie: null, status: res.status };

  const text = (await res.text().catch(() => '')).trim();
  if (text && text.toLowerCase() !== 'ok.') {
    return { ok: false, cookie: null, badCredentials: true };
  }

  const sid = extractSidCookie(res);
  if (sid) {
    sidCache.set(base, { sid, keyHash, expiresAt: Date.now() + SID_TTL_MS });
  }
  return { ok: true, cookie: sid };
}

async function qbitRequest(
  conn: ConnectionConfig,
  path: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<Response | null> {
  const base = cleanUrl(conn.url);
  const login = await loginQbittorrent(conn, fetchImpl);
  if (!login.ok) return null;

  const makeHeaders = (cookie: string | null): Record<string, string> => {
    const h: Record<string, string> = {
      Referer: base,
      ...((init.headers as Record<string, string> | undefined) ?? {}),
    };
    if (cookie) h.Cookie = cookie;
    return h;
  };

  let res = await safeFetch(`${base}${path}`, { ...init, headers: makeHeaders(login.cookie) }, fetchImpl);
  if (res && res.status === 403 && parseQbittorrentCredentials(conn.apiKey)) {
    sidCache.delete(base);
    const retryLogin = await loginQbittorrent(conn, fetchImpl);
    if (!retryLogin.ok) return res;
    res = await safeFetch(`${base}${path}`, { ...init, headers: makeHeaders(retryLogin.cookie) }, fetchImpl);
  }
  return res;
}

function mapQbittorrentState(state?: string): DownloadStatus {
  const s = (state ?? '').toLowerCase();
  if (s === 'pauseddl' || s === 'stoppeddl' || s === 'error' || s === 'missingfiles') return 'paused';
  if (
    s === 'queueddl' ||
    s === 'checkingdl' ||
    s === 'allocating' ||
    s === 'metadl' ||
    s === 'checkingresumedata' ||
    s === 'moving'
  ) {
    return 'queued';
  }
  if (
    s === 'uploading' ||
    s === 'stalledup' ||
    s === 'forcedup' ||
    s === 'pausedup' ||
    s === 'stoppedup' ||
    s === 'queuedup' ||
    s === 'checkingup'
  ) {
    return 'seeding';
  }
  return 'downloading';
}

export async function fetchQbittorrentTorrents(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<DownloadItem[]> {
  const res = await qbitRequest(conn, '/api/v2/torrents/info', { method: 'GET' }, fetchImpl);
  if (!res || !res.ok) return [];
  let list: QbittorrentRawTorrent[];
  try {
    list = (await res.json()) as QbittorrentRawTorrent[];
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];

  return list
    .filter((tr) => tr && typeof tr.hash === 'string' && tr.hash.length > 0)
    .map((tr) => {
      const status = mapQbittorrentState(tr.state);
      const progress = Math.min(100, Math.max(0, Math.round((tr.progress ?? 0) * 100)));
      const speedBytesPerSec = status === 'seeding' ? (tr.upspeed ?? 0) : (tr.dlspeed ?? 0);
      const etaSeconds = tr.eta && tr.eta > 0 && tr.eta < 8_640_000 ? tr.eta : 0;
      const size = tr.total_size || tr.size || 0;
      const downloadedBytes =
        typeof tr.downloaded === 'number'
          ? Math.min(size > 0 ? size : tr.downloaded, Math.max(0, tr.downloaded))
          : size > 0
            ? Math.round(size * (tr.progress ?? 0))
            : 0;

      return {
        id: `qbittorrent:${tr.hash}`,
        title: tr.name || `Torrent ${tr.hash.slice(0, 8)}`,
        client: 'qbittorrent' as const,
        progress,
        speedBytesPerSec,
        etaSeconds: status === 'seeding' || status === 'paused' ? 0 : etaSeconds,
        status,
        priority: 'normal' as DownloadPriority,
        protocol: 'torrent' as const,
        sizeFormatted: formatBytes(size),
        downloadedFormatted: size > 0 ? formatBytes(downloadedBytes) : undefined,
        downloadedBytes: size > 0 ? downloadedBytes : undefined,
        totalBytes: size > 0 ? size : undefined,
        rawTitle: tr.name,
        downloadId: tr.hash.toLowerCase(),
      };
    });
}

async function postTorrentCommandWithFallback(
  conn: ConnectionConfig,
  v4Endpoint: string,
  v5Endpoint: string,
  hashes: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const body = new URLSearchParams({ hashes }).toString();
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  let res = await qbitRequest(conn, v4Endpoint, { method: 'POST', headers, body }, fetchImpl);
  if (res && res.status === 404) {
    res = await qbitRequest(conn, v5Endpoint, { method: 'POST', headers, body }, fetchImpl);
  }
  return res !== null && res.ok;
}

export async function pauseQbittorrentTorrent(
  conn: ConnectionConfig,
  hash: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  return postTorrentCommandWithFallback(conn, '/api/v2/torrents/pause', '/api/v2/torrents/stop', hash, fetchImpl);
}

export async function resumeQbittorrentTorrent(
  conn: ConnectionConfig,
  hash: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  return postTorrentCommandWithFallback(conn, '/api/v2/torrents/resume', '/api/v2/torrents/start', hash, fetchImpl);
}

export async function deleteQbittorrentTorrent(
  conn: ConnectionConfig,
  hash: string,
  deleteFiles = false,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const body = new URLSearchParams({
    hashes: hash,
    deleteFiles: deleteFiles ? 'true' : 'false',
  }).toString();
  const res = await qbitRequest(
    conn,
    '/api/v2/torrents/delete',
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body },
    fetchImpl,
  );
  return res !== null && res.ok;
}

export async function setAllQbittorrentTorrents(
  conn: ConnectionConfig,
  pause: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const ok = pause
    ? await pauseQbittorrentTorrent(conn, 'all', fetchImpl)
    : await resumeQbittorrentTorrent(conn, 'all', fetchImpl);
  if (!ok) throw new Error(t('media.qbittorrent.noResponse'));
}

const normPath = (p: string) => p.replace(/\/+$/, '') || '/';
const isUnderMount = (dir: string, mount: string) => {
  const d = normPath(dir);
  const m = normPath(mount);
  return m === '/' ? d.startsWith('/') : d === m || d.startsWith(`${m}/`);
};

export async function setQbittorrentTorrentsForMount(
  conn: ConnectionConfig,
  mountPath: string,
  pause: boolean,
  knownMounts: string[] = [],
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const res = await qbitRequest(conn, '/api/v2/torrents/info', { method: 'GET' }, fetchImpl);
  if (!res || !res.ok) throw new Error(t('media.qbittorrent.noResponse'));
  let list: QbittorrentRawTorrent[];
  try {
    list = (await res.json()) as QbittorrentRawTorrent[];
  } catch {
    throw new Error(t('media.qbittorrent.noResponse'));
  }
  if (!Array.isArray(list) || list.length === 0) return 0;

  const targetMount = normPath(mountPath);
  const allMounts = Array.from(new Set([targetMount, ...knownMounts.map(normPath)])).sort(
    (a, b) => b.length - a.length,
  );

  const matchedHashes: string[] = [];
  for (const tr of list) {
    const dir = tr.save_path || tr.content_path;
    if (!dir || !tr.hash) continue;
    const ownerMount = allMounts.find((m) => isUnderMount(dir, m));
    if (ownerMount === targetMount) {
      matchedHashes.push(tr.hash);
    }
  }

  if (matchedHashes.length === 0) return 0;
  const joined = matchedHashes.join('|');
  const ok = pause
    ? await pauseQbittorrentTorrent(conn, joined, fetchImpl)
    : await resumeQbittorrentTorrent(conn, joined, fetchImpl);
  if (!ok) throw new Error(t('media.qbittorrent.noResponse'));
  return matchedHashes.length;
}
