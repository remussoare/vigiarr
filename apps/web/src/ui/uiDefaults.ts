import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

export interface UiDefaults {
  defaultMenu: 'abierto' | 'plegado';
  defaultContainersView: 'baldosas' | 'tarjetas' | 'filas';
}

const UI_DEFAULTS_CACHE_KEY = 'vigiarr.uiDefaults';

/** Defaults chosen by the admin for whoever signs in for the first time (menu, containers view). */
export function useUiDefaults() {
  return useQuery({
    queryKey: ['ui-defaults'],
    queryFn: async () => {
      const res = await api<UiDefaults>('/ui-defaults');
      try {
        localStorage.setItem(UI_DEFAULTS_CACHE_KEY, JSON.stringify(res));
      } catch {
        /* ignore */
      }
      return res;
    },
    initialData: () => {
      try {
        const raw = localStorage.getItem(UI_DEFAULTS_CACHE_KEY);
        return raw ? (JSON.parse(raw) as UiDefaults) : undefined;
      } catch {
        return undefined;
      }
    },
    initialDataUpdatedAt: 0,
    staleTime: 10 * 60_000,
    retry: false,
  }).data;
}
