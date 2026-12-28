import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { useLive } from '../../live/useLive';
import { clearPatch, getPatches, patchMatches, usePatchVersion } from './store';
import type { CasaState, EnergyDay, EnergyNow } from './types';

/** State of the house: initial query + real time (`casa.state`) + pending optimistic changes. */
export function useCasa(): { state: CasaState | undefined; loading: boolean; error: boolean } {
  const q = useQuery({ queryKey: ['casa'], queryFn: () => api<CasaState>('/casa'), staleTime: 30_000 });
  const live = useLive<CasaState>('casa.state', q.data);
  const v = usePatchVersion();
  const base = live ?? q.data;
  const state = useMemo(() => {
    if (!base) return base;
    const patches = getPatches();
    if (!patches.size) return base;
    const devices = { ...base.devices };
    for (const [id, p] of patches) {
      const d = devices[id];
      if (!d) continue;
      if (patchMatches(d, p)) {
        queueMicrotask(() => clearPatch(id));
        continue;
      }
      devices[id] = { ...d, ...(p.state !== undefined ? { state: p.state } : {}), attrs: { ...d.attrs, ...p.attrs } };
    }
    return { ...base, devices };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, v]);
  return { state, loading: q.isLoading, error: q.isError };
}

export function useEnergyNow(enabled = true): EnergyNow | undefined {
  const q = useQuery({ queryKey: ['casa', 'energy', 'now'], queryFn: () => api<EnergyNow | { status: string }>('/casa/energy/now'), enabled, refetchInterval: 15_000 });
  const initial = q.data && 'flows' in q.data ? q.data : undefined;
  const live = useLive<EnergyNow>('casa.energy', initial);
  return live && 'flows' in live ? live : initial;
}

export function useEnergyDay(enabled = true): EnergyDay | undefined {
  return useQuery({ queryKey: ['casa', 'energy', 'day'], queryFn: () => api<EnergyDay>('/casa/energy/day'), enabled, refetchInterval: 60_000 }).data;
}
