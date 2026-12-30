import { t } from '../../i18n/index.js';
import type { DownloadItem, DownloadPriority, DownloadStatus } from '@vigiarr/shared';
import { cleanUrl, formatBytes, safeFetch, type ConnectionConfig } from './types.js';

interface TransmissionTorrent {
  id: number;
  name?: string;
  hashString?: string;
  status?: number;
  percentDone?: number;
  rateDownload?: number;
  rateUpload?: number;
  eta?: number;
  totalSize?: number;
  sizeWhenDone?: number;
  uploadedEver?: number;
  uploadRatio?: number;
  downloadDir?: string;
  bandwidthPriority?: number;
}

interface TransmissionRpcResponse {
  result?: string;
  arguments?: {
    torrents?: TransmissionTorrent[];
  };
}

let cachedSessionId: string | null = null;

function buildHeaders(conn: ConnectionConfig, sessionId?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (sessionId) {
    headers['X-Transmission-Session-Id'] = sessionId;
  }
  if (conn.apiKey) {
    headers.Authorization = `Basic ${Buffer.from(conn.apiKey).toString('base64')}`;
  }
  return headers;
}

/** Normalizes a user-provided Transmission URL (including `/transmission/web/` or `/transmission/rpc`) to the RPC endpoint. */
export function transmissionRpcUrl(rawUrl: string): string {
  const base = cleanUrl(rawUrl.trim());
  if (/\/transmission\/rpc$/i.test(base)) return base;
  if (/\/transmission\/web$/i.test(base)) return base.replace(/\/transmission\/web$/i, '/transmission/rpc');
  if (/\/transmission$/i.test(base)) return `${base}/rpc`;
  return `${base}/transmission/rpc`;
}

export async function sendTransmissionRpc<T = TransmissionRpcResponse>(
  conn: ConnectionConfig,
  method: string,
  args: Record<string, unknown> = {},
  fetchImpl: typeof fetch = fetch,
): Promise<T | null> {
  const endpoint = transmissionRpcUrl(conn.url);
  const body = JSON.stringify({ method, arguments: args });

  // First try with cached session ID (if available)
  let res = await safeFetch(
    endpoint,
    {
      method: 'POST',
      headers: buildHeaders(conn, cachedSessionId),
      body,
    },
    fetchImpl,
  );

  // If 409 Conflict, extract new session ID and retry once
  if (res && res.status === 409) {
    const newSessionId = res.headers.get('x-transmission-session-id');
    if (newSessionId) {
      cachedSessionId = newSessionId;
      res = await safeFetch(
        endpoint,
        {
          method: 'POST',
          headers: buildHeaders(conn, cachedSessionId),
          body,
        },
        fetchImpl,
      );
    }
  }

  if (!res || !res.ok) return null;
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function fetchTransmissionTorrents(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<DownloadItem[]> {
  const res = await sendTransmissionRpc(
    conn,
    'torrent-get',
    {
      fields: [
        'id',
        'name',
        'hashString',
        'status',
        'percentDone',
        'rateDownload',
        'rateUpload',
        'eta',
        'totalSize',
        'sizeWhenDone',
        'downloadDir',
        'bandwidthPriority',
      ],
    },
    fetchImpl,
  );

  if (!res?.arguments?.torrents || !Array.isArray(res.arguments.torrents)) {
    return [];
  }

  return res.arguments.torrents.map((t) => {
    // Transmission status codes:
    // 0: STOPPED (paused)
    // 1: CHECK_WAIT, 2: CHECK, 3: DOWNLOAD_WAIT (queued)
    // 4: DOWNLOAD (downloading)
    // 5: SEED_WAIT, 6: SEED (seeding)
    let status: DownloadStatus = 'downloading';
    if (t.status === 0) status = 'paused';
    else if (t.status === 1 || t.status === 2 || t.status === 3) status = 'queued';
    else if (t.status === 5 || t.status === 6) status = 'seeding';
    else if (t.status === 4) status = 'downloading';

    const progress = Math.min(100, Math.max(0, Math.round((t.percentDone ?? 0) * 100)));
    const speedBytesPerSec = status === 'seeding' ? (t.rateUpload ?? 0) : (t.rateDownload ?? 0);
    const etaSeconds = (t.eta && t.eta > 0) ? t.eta : 0;
    const size = t.sizeWhenDone || t.totalSize || 0;
    const downloadedBytes = size > 0 ? Math.min(size, Math.max(0, Math.round(size * (t.percentDone ?? 0)))) : 0;

    const priority: DownloadPriority =
      t.bandwidthPriority === 1 ? 'high' : t.bandwidthPriority === -1 ? 'low' : 'normal';

    return {
      id: `transmission:${t.id}`,
      title: t.name || `Torrent #${t.id}`,
      client: 'transmission' as const,
      progress,
      speedBytesPerSec,
      etaSeconds,
      status,
      priority,
      protocol: 'torrent' as const,
      sizeFormatted: formatBytes(size),
      downloadedFormatted: size > 0 ? formatBytes(downloadedBytes) : undefined,
      downloadedBytes: size > 0 ? downloadedBytes : undefined,
      totalBytes: size > 0 ? size : undefined,
      rawTitle: t.name,
      downloadId: t.hashString?.toLowerCase(),
    };
  });
}

export async function pauseTransmissionTorrent(
  conn: ConnectionConfig,
  torrentId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const res = await sendTransmissionRpc(conn, 'torrent-stop', { ids: [torrentId] }, fetchImpl);
  return res?.result === 'success';
}

export async function resumeTransmissionTorrent(
  conn: ConnectionConfig,
  torrentId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const res = await sendTransmissionRpc(conn, 'torrent-start', { ids: [torrentId] }, fetchImpl);
  return res?.result === 'success';
}

export async function setTransmissionPriority(
  conn: ConnectionConfig,
  torrentId: number,
  priority: DownloadPriority,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const bandwidthPriority = priority === 'high' ? 1 : priority === 'low' ? -1 : 0;
  const res = await sendTransmissionRpc(
    conn,
    'torrent-set',
    { ids: [torrentId], bandwidthPriority },
    fetchImpl,
  );
  return res?.result === 'success';
}

export async function deleteTransmissionTorrent(
  conn: ConnectionConfig,
  torrentId: number,
  deleteLocalData = false,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const res = await sendTransmissionRpc(
    conn,
    'torrent-remove',
    { ids: [torrentId], 'delete-local-data': deleteLocalData },
    fetchImpl,
  );
  return res?.result === 'success';
}

/** Pauses or resumes all torrents (without `ids` Transmission acts on all of them). Throws if it does not respond or rejects. */
export async function setAllTransmissionTorrents(
  conn: ConnectionConfig,
  pause: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const res = await sendTransmissionRpc(conn, pause ? 'torrent-stop' : 'torrent-start', {}, fetchImpl);
  if (!res) throw new Error(t('media.transmission.noResponse'));
  if (res.result !== 'success') throw new Error(t('media.transmission.rejected', { result: res.result ?? t('media.transmission.noAnswer') }));
}

const normPath = (p: string) => p.replace(/\/+$/, '') || '/';
const isUnderMount = (dir: string, mount: string) => {
  const d = normPath(dir);
  const m = normPath(mount);
  return m === '/' ? d.startsWith('/') : d === m || d.startsWith(`${m}/`);
};

/**
 * Pauses or resumes only the torrents whose `downloadDir` belongs to `mount`.
 * Never pauses torrents downloading to a different disk/mount.
 */
export async function setTransmissionTorrentsForMount(
  conn: ConnectionConfig,
  pause: boolean,
  mount: string,
  knownMounts: string[] = [],
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const listRes = await sendTransmissionRpc(
    conn,
    'torrent-get',
    { fields: ['id', 'downloadDir'] },
    fetchImpl,
  );
  if (!listRes) throw new Error(t('media.transmission.noResponse'));
  if (listRes.result !== 'success') {
    throw new Error(t('media.transmission.rejected', { result: listRes.result ?? t('media.transmission.noAnswer') }));
  }
  const torrents = Array.isArray(listRes.arguments?.torrents) ? listRes.arguments!.torrents : [];
  if (torrents.length === 0) return 0;

  const targetMount = normPath(mount);
  const allMounts = Array.from(new Set([targetMount, ...knownMounts.map(normPath)])).sort((a, b) => b.length - a.length);

  const matchedIds: number[] = [];
  for (const tr of torrents) {
    if (!tr.downloadDir) continue;
    const ownerMount = allMounts.find((m) => isUnderMount(tr.downloadDir!, m));
    if (ownerMount === targetMount) {
      matchedIds.push(tr.id);
    }
  }

  if (matchedIds.length === 0) return 0;

  const res = await sendTransmissionRpc(
    conn,
    pause ? 'torrent-stop' : 'torrent-start',
    { ids: matchedIds },
    fetchImpl,
  );
  if (!res) throw new Error(t('media.transmission.noResponse'));
  if (res.result !== 'success') {
    throw new Error(t('media.transmission.rejected', { result: res.result ?? t('media.transmission.noAnswer') }));
  }
  return matchedIds.length;
}
