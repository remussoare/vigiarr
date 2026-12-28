import { useEffect, useRef, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import i18n, { isLanguage, type Language } from './index';

export interface SetupStatus {
  needsSetup: boolean;
  language: Language;
}

/** Public query (no session) that says whether the administrator must be created and which language the panel is in. */
export function useSetupStatus() {
  return useQuery({ queryKey: ['setup'], queryFn: () => api<SetupStatus>('/setup/status'), staleTime: 60_000 });
}

/**
 * Sets the panel language (the one from /setup/status) before painting anything, so neither the login screen nor the app
 * flickers in the wrong language. If /setup/status fails it stays in English.
 * Changing the language from Settings: `i18n.changeLanguage(lang)` + update the `['setup']` cache (see Appearance).
 */
export function LanguageProvider({ children }: { children: ReactNode }) {
  const { data, isLoading } = useSetupStatus();
  useTranslation(); // re-renders this node when the language changes
  const target = isLanguage(data?.language) ? data.language : undefined;
  useEffect(() => {
    if (target && i18n.language !== target) void i18n.changeLanguage(target);
  }, [target]);
  // Nothing is shown until the language matches the installation's (only the first time).
  const ready = useRef(false);
  if (!isLoading && (!target || i18n.language === target)) ready.current = true;
  return ready.current ? <>{children}</> : null;
}
