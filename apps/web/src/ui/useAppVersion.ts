import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

export interface AppHealthInfo {
  ok: boolean;
  version: string;
  startedAt: number;
  builtAt?: string | null;
  revision?: string | null;
}

/** Current running Vigiarr version, build revision and installation/start timestamp from /api/health. */
export function useAppVersion() {
  return useQuery({
    queryKey: ['app', 'health'],
    queryFn: () => api<AppHealthInfo>('/health'),
    staleTime: 5 * 60_000,
    retry: false,
  }).data;
}

export function formatInstallDate(ts?: number | string | null): string | null {
  if (!ts) return null;
  const d = typeof ts === 'number' ? new Date(ts) : new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
