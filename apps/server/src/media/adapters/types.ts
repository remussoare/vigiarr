import { t, type MessageKey } from '../../i18n/index.js';

export interface ConnectionConfig {
  url: string;
  apiKey: string | null;
}

export function cleanUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

const AUTH_HEADER_NAMES = new Set(['x-api-key', 'x-plex-token', 'x-goog-api-key', 'authorization']);

function hasAuthHeaders(headers?: HeadersInit): boolean {
  if (!headers) return false;
  if (headers instanceof Headers) {
    for (const [k, v] of headers.entries()) {
      if (v && AUTH_HEADER_NAMES.has(k.toLowerCase())) return true;
    }
    return false;
  }
  const entries = Array.isArray(headers) ? headers : Object.entries(headers);
  return entries.some(([k, v]) => Boolean(v) && AUTH_HEADER_NAMES.has(k.toLowerCase()));
}

export async function safeFetch(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5000,
): Promise<Response | null> {
  try {
    const restrictRedirects = init.redirect === undefined && hasAuthHeaders(init.headers);
    if (!restrictRedirects) {
      return await fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    }
    const baseOrigin = new URL(url).origin;
    let currentUrl = url;
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetchImpl(currentUrl, {
        ...init,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return res;
        const nextUrl = new URL(location, currentUrl);
        if (nextUrl.origin !== baseOrigin) return res;
        currentUrl = nextUrl.toString();
        continue;
      }
      return res;
    }
    return null;
  } catch {
    return null;
  }
}

export async function safeFetchJson<T>(
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5000,
): Promise<T | null> {
  const res = await safeFetch(url, { headers }, fetchImpl, timeoutMs);
  if (!res || !res.ok) return null;
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function parseTimeLeft(timeLeft?: string | null): number {
  if (!timeLeft) return 0;
  try {
    let days = 0;
    let timePart = timeLeft.trim();
    if (timePart.includes('.')) {
      const parts = timePart.split('.');
      if (parts.length === 2 && !parts[1].includes(':')) {
        timePart = parts[0];
      } else if (parts.length === 2) {
        days = parseInt(parts[0], 10) || 0;
        timePart = parts[1];
      }
    }
    const [hStr, mStr, sStr] = timePart.split(':');
    const hours = parseInt(hStr, 10) || 0;
    const minutes = parseInt(mStr, 10) || 0;
    const seconds = parseInt(sStr, 10) || 0;
    return days * 86400 + hours * 3600 + minutes * 60 + seconds;
  } catch {
    return 0;
  }
}

const monthName = (i: number) => t(`media.date.month.${i}` as MessageKey);
const weekdayName = (i: number) => t(`media.date.weekday.${i}` as MessageKey);

/** Whether the date falls today (local day). Structured field so the web does not depend on the `dayLabel` text. */
export function isTodayDate(dateStr: string): boolean {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return false;
  const now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

export function formatDayLabel(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const diffDays = Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    const dayNum = d.getDate();
    const month = monthName(d.getMonth());
    const dayName = weekdayName(d.getDay());

    const p = { day: dayNum, month };
    if (diffDays === 0) return t('media.date.today', p);
    if (diffDays === 1) return t('media.date.tomorrow', p);
    if (diffDays === -1) return t('media.date.yesterday', p);
    return t('media.date.weekday', { weekday: dayName, ...p });
  } catch {
    return dateStr;
  }
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(i >= 3 ? 1 : 0)} ${units[i]}`;
}

export function formatRelativeTime(dateInput?: string | number | null): string {
  if (!dateInput) return t('media.added.recently');
  try {
    let d: Date;
    if (typeof dateInput === 'number') {
      d = new Date(dateInput > 1e11 ? dateInput : dateInput * 1000);
    } else {
      d = new Date(dateInput);
    }
    if (isNaN(d.getTime())) return t('media.added.recently');

    const now = Date.now();
    const diffSec = Math.max(0, Math.floor((now - d.getTime()) / 1000));
    const diffMin = Math.floor(diffSec / 60);
    const diffHours = Math.floor(diffMin / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMin < 2) return t('media.added.moment');
    if (diffMin < 60) return t('media.added.minutes', { n: diffMin });
    if (diffHours < 24) return t('media.added.hours', { n: diffHours });
    if (diffDays === 1) return t('media.added.yesterday');
    if (diffDays < 7) return t('media.added.days', { n: diffDays });
    if (diffDays < 30) {
      const weeks = Math.floor(diffDays / 7);
      return t('media.added.weeks', { n: weeks });
    }
    const day = d.getDate();
    const month = monthName(d.getMonth());
    const year = d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : '';
    return t('media.added.on', { day, month, year });
  } catch {
    return t('media.added.recently');
  }
}

/** Whether it is already released (structured field next to `releaseLabel`). */
export function isReleased(dateInput?: string | null): boolean | undefined {
  if (!dateInput) return undefined;
  const d = new Date(dateInput);
  return isNaN(d.getTime()) ? undefined : d.getTime() < Date.now();
}

export function formatReleaseDate(dateInput?: string | null): string {
  if (!dateInput) return '';
  try {
    const d = new Date(dateInput);
    if (isNaN(d.getTime())) return '';
    const now = new Date();
    const day = d.getDate();
    const month = monthName(d.getMonth());
    const isFutureYear = d.getFullYear() > now.getFullYear();
    const yearStr = isFutureYear ? ` ${d.getFullYear()}` : '';
    return t(d.getTime() < now.getTime() ? 'media.release.released' : 'media.release.upcoming', { day, month, year: yearStr });
  } catch {
    return '';
  }
}



/** What Radarr and Sonarr report about a download in their queue when something goes wrong. */
export interface QueueProblemSource {
  status?: string;
  trackedDownloadStatus?: string;
  trackedDownloadState?: string;
  errorMessage?: string;
  statusMessages?: Array<{ title?: string; messages?: string[] }>;
}

/** Common Arr messages (in English) → Spanish; unknown ones come out as they are. */
const ARR_MESSAGES: [RegExp, MessageKey][] = [
  [/no files found are eligible for import/i, 'media.queue.msg.noEligibleFiles'],
  [/not a custom format upgrade/i, 'media.queue.msg.notCustomFormatUpgrade'],
  [/not an upgrade for existing/i, 'media.queue.msg.notUpgrade'],
  [/has the same filesize as existing/i, 'media.queue.msg.sameSize'],
  [/unable to determine if file is a sample/i, 'media.queue.msg.sampleUnknown'],
  [/\bsample\b/i, 'media.queue.msg.sample'],
  [/one or more episodes expected in this release were not imported/i, 'media.queue.msg.missingEpisodes'],
  [/found matching (series|movie)/i, 'media.queue.msg.matchedHistory'],
  [/episode file already imported/i, 'media.queue.msg.episodeImported'],
  [/no audio tracks detected/i, 'media.queue.msg.noAudio'],
  [/(download|torrent) (is )?(missing|not found)|not found in client/i, 'media.queue.msg.clientLostIt'],
  [/(unable to|cannot|can't) (communicate|connect)|connection refused/i, 'media.queue.msg.clientUnreachable'],
  [/stalled|no connections/i, 'media.queue.msg.stalled'],
];
const translateArr = (m: string) => {
  const key = ARR_MESSAGES.find(([re]) => re.test(m))?.[1];
  return key ? t(key) : m.trim();
};

/**
 * Do Radarr/Sonarr flag this download with a warning or error? Returns the level and a reason in Spanish
 * ("Importación bloqueada: no hay archivos válidos para importar"); `undefined` if all is well.
 */
export function queueProblem(r: QueueProblemSource, source: 'radarr' | 'sonarr'): { level: 'warning' | 'error'; message: string; source: 'radarr' | 'sonarr' } | undefined {
  const tds = (r.trackedDownloadStatus ?? '').toLowerCase();
  const state = (r.trackedDownloadState ?? '').toLowerCase();
  const bad = ['importblocked', 'importfailed', 'failed', 'failedpending'].includes(state);
  if (tds !== 'warning' && tds !== 'error' && !bad) return undefined;
  const lead =
    state === 'importblocked' ? t('media.queue.lead.importBlocked')
    : state === 'importfailed' ? t('media.queue.lead.importFailed')
    : state === 'failed' || state === 'failedpending' ? t('media.queue.lead.downloadFailed')
    : tds === 'error' ? t('media.queue.lead.error')
    : t('media.queue.lead.warning');
  const raw = (r.statusMessages ?? []).flatMap((s) => s.messages ?? []).find((m) => m?.trim()) ?? r.errorMessage?.trim();
  const level = tds === 'error' || state === 'importfailed' || state === 'failed' || state === 'failedpending' ? 'error' : 'warning';
  return { level, message: raw ? t('media.queue.withReason', { lead, reason: translateArr(raw) }) : lead, source };
}

/** A Radarr/Sonarr history record (only what is read; everything optional). */
export interface HistoryRecord {
  id?: number;
  eventType?: unknown;
  date?: string;
  sourceTitle?: string;
  data?: { message?: unknown };
  movie?: { title?: string; year?: number };
  series?: { title?: string };
  episode?: { seasonNumber?: number; episodeNumber?: number };
}

export interface HistoryFailure {
  id: string;
  title: string;
  reason: string;
  source: 'Radarr' | 'Sonarr';
  at: number;
}

const HISTORY_MESSAGES: [RegExp, MessageKey][] = [
  [/(removed|deleted) (from|by) (the )?(download )?client|no longer (available|in)/i, 'media.history.removedFromClient'],
  [/manually (removed|marked)/i, 'media.history.manuallyDiscarded'],
  [/blocklist|blacklist/i, 'media.history.blocklisted'],
  [/(import|importing).*(fail|error)|failed.*import/i, 'media.history.importFailed'],
];
const translateHistory = (m: string) => {
  const key = HISTORY_MESSAGES.find(([re]) => re.test(m))?.[1];
  return key ? t(key) : translateArr(m);
};

/**
 * Downloads discarded according to the history (eventType "downloadFailed"). Read defensively: whatever is missing
 * (title, reason, date) has a fallback and a record without an id is ignored.
 */
export function historyFailures(raw: unknown, source: 'Radarr' | 'Sonarr'): HistoryFailure[] {
  const list: HistoryRecord[] = Array.isArray(raw) ? raw : Array.isArray((raw as { records?: unknown })?.records) ? (raw as { records: HistoryRecord[] }).records : [];
  const out: HistoryFailure[] = [];
  for (const r of list) {
    if (!r || typeof r.eventType !== 'string' || r.eventType.toLowerCase() !== 'downloadfailed' || r.id === undefined || r.id === null) continue;
    let title = r.sourceTitle?.trim() || t('media.unknown.download');
    if (source === 'Radarr' && r.movie?.title) title = `${r.movie.title}${r.movie.year ? ` (${r.movie.year})` : ''}`;
    if (source === 'Sonarr' && r.series?.title) {
      const e = r.episode;
      const ep = e?.seasonNumber !== undefined && e?.episodeNumber !== undefined ? ` • S${String(e.seasonNumber).padStart(2, '0')}E${String(e.episodeNumber).padStart(2, '0')}` : '';
      title = `${r.series.title}${ep}`;
    }
    const msg = typeof r.data?.message === 'string' ? r.data.message.trim() : '';
    const at = r.date ? Date.parse(r.date) : NaN;
    out.push({ id: `${source.toLowerCase()}:${r.id}`, title, reason: msg ? translateHistory(msg) : t('media.history.discarded'), source, at: Number.isFinite(at) ? at : 0 });
  }
  return out;
}
