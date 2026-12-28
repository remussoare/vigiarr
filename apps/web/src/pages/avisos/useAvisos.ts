import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AlertsSummary } from '@vigiarr/shared';
import { api } from '../../api';
import { useLive } from '../../live/useLive';

export function useAvisos() {
  const query = useQuery({
    queryKey: ['avisos', 'list'],
    queryFn: () => api<AlertsSummary>('/avisos'),
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
  const live = useLive<AlertsSummary>('alerts');
  return {
    ...query,
    data: live ?? query.data,
  };
}

export function useAvisosCount() {
  const query = useQuery({
    queryKey: ['avisos', 'count'],
    queryFn: () => api<{ total: number; criticos: number; graves: number; avisos: number; info: number }>('/avisos/count'),
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
  const live = useLive<AlertsSummary>('alerts');
  const countData = live ? {
    total: live.total,
    criticos: live.criticos,
    graves: live.graves,
    avisos: live.avisos,
    info: live.info,
  } : query.data;

  return {
    ...query,
    data: countData,
  };
}

export function useDismissAviso() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{ ok: boolean }>('/avisos/dismiss', { method: 'POST', json: { id } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['avisos'] });
    },
  });
}

export function useResetAvisos() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ ok: boolean }>('/avisos/reset', { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['avisos'] });
    },
  });
}
