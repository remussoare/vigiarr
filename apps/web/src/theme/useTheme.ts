import { useEffect, useState } from 'react';
import type { ThemeId } from '@vigiarr/shared';

export type ResolvedTheme = Exclude<ThemeId, 'auto'>;

export function resolveTheme(pref: ThemeId, systemDark: boolean): ResolvedTheme {
  if (pref === 'auto') return systemDark ? 'noche' : 'nordic';
  if ((['perla', 'indigo', 'tesla', 'cristal'] as string[]).includes(pref)) return 'nordic';
  return pref;
}

/** Applies the user's theme on <html data-theme> and follows the system if it is "auto". */
export function useTheme(pref: ThemeId = 'auto'): ResolvedTheme {
  const [dark, setDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)').matches : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    setDark(mq.matches);
    const on = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const theme = resolveTheme(pref, dark);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return theme;
}
