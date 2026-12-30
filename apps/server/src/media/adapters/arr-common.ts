import {
  cleanUrl,
  formatBytes,
  parseTimeLeft,
  queueProblem,
  type QueueProblemSource,
} from './types.js';

export { cleanUrl, formatBytes, parseTimeLeft, queueProblem, type QueueProblemSource };

export interface ArrImage {
  coverType?: string;
  url?: string;
  remoteUrl?: string;
}

/**
 * Resolves a Radarr or Sonarr poster URL safely (SEC-A1).
 * Never appends `?apikey=` or exposes internal base URLs with credentials;
 * local `/MediaCover/...` assets are always proxied through `/api/media/poster/{kind}`.
 */
export function resolveArrPoster(
  poster: ArrImage | ArrImage[] | undefined,
  _baseUrl: string | undefined,
  kind: 'radarr' | 'sonarr',
): string {
  if (!poster) return '';
  const list = Array.isArray(poster) ? poster : [poster];
  if (list.length === 0) return '';
  const selected = list.find((img) => img.coverType === 'poster') || list[0];
  if (!selected) return '';
  if (selected.remoteUrl && selected.remoteUrl.startsWith('https://')) {
    return selected.remoteUrl;
  }
  if (selected.url) {
    const cleanPath = selected.url.split(/[?#]/)[0];
    const idx = cleanPath.indexOf('/MediaCover/');
    if (idx >= 0) {
      const mediaCoverPath = cleanPath.slice(idx);
      return `/api/media/poster/${kind}?path=${encodeURIComponent(mediaCoverPath)}`;
    }
  }
  if (
    selected.remoteUrl &&
    (selected.remoteUrl.startsWith('http://') || selected.remoteUrl.startsWith('https://'))
  ) {
    return selected.remoteUrl;
  }
  return '';
}
