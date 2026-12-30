import { cleanUrl, safeFetchJson, type ConnectionConfig } from './types.js';

interface ProwlarrIndexerStatus {
  indexerId: number;
  disabledTill?: string | null;
  mostRecentFailure?: string | null;
  initialFailure?: string | null;
}

interface ProwlarrIndexer {
  id: number;
  name?: string;
  enable?: boolean;
}

export interface ProwlarrIndexerIssue {
  id: number;
  name: string;
  disabledTill: string | null;
  mostRecentFailure: string | null;
}

export async function fetchProwlarrIndexerIssues(
  conn: ConnectionConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<ProwlarrIndexerIssue[]> {
  const base = cleanUrl(conn.url);
  const headers = { 'X-Api-Key': conn.apiKey ?? '' };

  const [statuses, indexers] = await Promise.all([
    safeFetchJson<ProwlarrIndexerStatus[]>(`${base}/api/v1/indexerstatus`, headers, fetchImpl),
    safeFetchJson<ProwlarrIndexer[]>(`${base}/api/v1/indexer`, headers, fetchImpl),
  ]);

  if (!Array.isArray(statuses) || statuses.length === 0) return [];

  const nameById = new Map<number, string>();
  if (Array.isArray(indexers)) {
    for (const idx of indexers) {
      if (idx && typeof idx.id === 'number' && idx.name) {
        nameById.set(idx.id, idx.name);
      }
    }
  }

  const now = Date.now();
  const issues: ProwlarrIndexerIssue[] = [];
  for (const st of statuses) {
    if (!st || typeof st.indexerId !== 'number') continue;
    const disabledMs = st.disabledTill ? Date.parse(st.disabledTill) : NaN;
    const isDisabled = Number.isFinite(disabledMs) && disabledMs > now;
    const hasFailure = Boolean(st.mostRecentFailure || st.initialFailure);
    if (!isDisabled && !hasFailure) continue;

    issues.push({
      id: st.indexerId,
      name: nameById.get(st.indexerId) ?? `Indexer #${st.indexerId}`,
      disabledTill: st.disabledTill ?? null,
      mostRecentFailure: st.mostRecentFailure ?? st.initialFailure ?? null,
    });
  }

  return issues;
}
