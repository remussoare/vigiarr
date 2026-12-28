import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { Feature } from '../layout/nav';

export type Features = Record<Feature, boolean>;

/** Which sections have something connected. `undefined` while loading or on failure: the menu then shows everything. */
export function useFeatures(): Features | undefined {
  return useQuery({ queryKey: ['features'], queryFn: () => api<Features>('/features'), staleTime: 30_000, refetchInterval: 60_000, retry: false }).data;
}
