import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { useLive } from '../../live/useLive';
import type { ContainersResult, ServerNow } from './types';

// Real-time updates arrive over WebSocket; HTTP refetch is a 60s fallback.
const REFRESH_MS = 60_000;

export function useServerNowQuery() {
  const q = useQuery({ queryKey: ['server', 'now'], queryFn: () => api<ServerNow>('/server/now'), staleTime: 15_000, refetchInterval: REFRESH_MS });
  const live = useLive<ServerNow>('glances.now', q.data);
  return { ...q, data: live ?? q.data };
}
export const useServerNow = () => useServerNowQuery().data;

/** `all`: includes the hidden ones (only the admin uses it, for "Show hidden"). */
export function useContainers(all = false) {
  const q = useQuery({ queryKey: ['server', 'containers', all], queryFn: () => api<ContainersResult>(`/server/containers${all ? '?all=1' : ''}`), staleTime: 15_000, refetchInterval: REFRESH_MS });
  const live = useLive<ContainersResult>('docker.containers', q.data);
  // Real time can arrive without an "Open" link or without stats: those from the last query are kept.
  const data = useMemo(() => {
    if (!live || !live.available || !q.data?.available || live === q.data) return live ?? q.data;
    const prev = new Map(q.data.containers.map((c) => [c.id, c]));
    return { ...live, host: live.host ?? q.data.host, containers: live.containers.map((c) => ({ ...c, url: c.url ?? prev.get(c.id)?.url ?? null, stats: c.stats ?? prev.get(c.id)?.stats })) };
  }, [live, q.data]);
  return { ...q, data };
}
