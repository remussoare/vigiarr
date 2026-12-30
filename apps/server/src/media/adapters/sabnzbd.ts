import type { DownloadItem, DownloadPriority, DownloadStatus } from '@vigiarr/shared';
import { t } from '../../i18n/index.js';
import { cleanUrl, formatBytes, parseTimeLeft, safeFetch, safeFetchJson, type ConnectionConfig } from './types.js';

interface SabnzbdSlot {
  nzo_id: string;
  filename?: string;
  status?: string;
  percentage?: string;
  mb?: string;
  mbleft?: string;
  timeleft?: string;
  priority?: string;
}

interface SabnzbdQueueResponse {
  queue?: {
    paused?: boolean;
    kbpersec?: string;
    slots?: SabnzbdSlot[];
  };
}

function buildSabUrl(conn: ConnectionConfig, params: Record<string, string>): string {
  const base = cleanUrl(conn.url);
  const qs = new URLSearchParams({ output: 'json', ...params });
  if (conn.apiKey) qs.set('apikey', conn.apiKey);
  return `${base}/api?${qs.toString()}`;
}

function mapSabPriority(raw?: string): DownloadPriority {
  const p = (raw ?? '').toLowerCase();
  if (p === 'high' || p === 'force') return 'high';
  if (p === 'low') return 'low';
  return 'normal';
}

export async function fetchSabnzbdQueue(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<DownloadItem[]> {
  const url = buildSabUrl(conn, { mode: 'queue' });
  const res = await safeFetchJson<SabnzbdQueueResponse>(url, {}, fetchImpl);
  const slots = res?.queue?.slots;
  if (!Array.isArray(slots)) return [];

  const queuePaused = Boolean(res?.queue?.paused);
  const totalSpeedBytes = Math.max(0, Math.round((parseFloat(res?.queue?.kbpersec ?? '0') || 0) * 1024));
  const activeDownloadingIndices = slots
    .map((s, idx) => {
      const st = (s.status ?? '').toLowerCase();
      return !queuePaused && !st.includes('pause') && !st.includes('queue') ? idx : -1;
    })
    .filter((idx) => idx >= 0);

  return slots
    .filter((slot) => slot && typeof slot.nzo_id === 'string' && slot.nzo_id.length > 0)
    .map((slot, idx) => {
      const rawStatus = (slot.status ?? '').toLowerCase();
      let status: DownloadStatus = 'downloading';
      if (queuePaused || rawStatus.includes('pause')) {
        status = 'paused';
      } else if (rawStatus.includes('queue')) {
        status = 'queued';
      }

      const mb = parseFloat(slot.mb ?? '0') || 0;
      const mbleft = parseFloat(slot.mbleft ?? '0') || 0;
      const totalBytes = Math.max(0, Math.round(mb * 1024 * 1024));
      const leftBytes = Math.max(0, Math.round(mbleft * 1024 * 1024));
      const downloadedBytes = Math.max(0, totalBytes - leftBytes);

      const parsedPct = parseFloat(slot.percentage ?? '');
      const progress = Number.isFinite(parsedPct)
        ? Math.min(100, Math.max(0, Math.round(parsedPct)))
        : totalBytes > 0
          ? Math.min(100, Math.max(0, Math.round((downloadedBytes / totalBytes) * 100)))
          : 0;

      const isActive = status === 'downloading' && activeDownloadingIndices.includes(idx);
      const speedBytesPerSec =
        isActive && activeDownloadingIndices.length > 0
          ? Math.round(totalSpeedBytes / activeDownloadingIndices.length)
          : 0;

      return {
        id: `sabnzbd:${slot.nzo_id}`,
        title: slot.filename || `NZB ${slot.nzo_id}`,
        client: 'sabnzbd' as const,
        progress,
        speedBytesPerSec,
        etaSeconds: status === 'paused' ? 0 : parseTimeLeft(slot.timeleft),
        status,
        priority: mapSabPriority(slot.priority),
        protocol: 'usenet' as const,
        sizeFormatted: formatBytes(totalBytes),
        downloadedFormatted: totalBytes > 0 ? formatBytes(downloadedBytes) : undefined,
        downloadedBytes: totalBytes > 0 ? downloadedBytes : undefined,
        totalBytes: totalBytes > 0 ? totalBytes : undefined,
        rawTitle: slot.filename,
        downloadId: slot.nzo_id.toLowerCase(),
      };
    });
}

export async function pauseSabnzbdItem(
  conn: ConnectionConfig,
  nzoId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const url = buildSabUrl(conn, { mode: 'queue', name: 'pause', value: nzoId });
  const res = await safeFetch(url, { method: 'GET' }, fetchImpl);
  return res !== null && res.ok;
}

export async function resumeSabnzbdItem(
  conn: ConnectionConfig,
  nzoId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const url = buildSabUrl(conn, { mode: 'queue', name: 'resume', value: nzoId });
  const res = await safeFetch(url, { method: 'GET' }, fetchImpl);
  return res !== null && res.ok;
}

export async function deleteSabnzbdItem(
  conn: ConnectionConfig,
  nzoId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const url = buildSabUrl(conn, { mode: 'queue', name: 'delete', value: nzoId });
  const res = await safeFetch(url, { method: 'GET' }, fetchImpl);
  return res !== null && res.ok;
}

export async function setAllSabnzbdQueue(
  conn: ConnectionConfig,
  pause: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = buildSabUrl(conn, { mode: pause ? 'pause' : 'resume' });
  const res = await safeFetch(url, { method: 'GET' }, fetchImpl);
  if (!res || !res.ok) throw new Error(t('media.sabnzbd.noResponse'));
}
