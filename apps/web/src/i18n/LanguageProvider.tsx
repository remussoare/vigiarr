import { useEffect, useRef, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicUser } from '@vigiarr/shared';
import { api } from '../api';
import i18n, { isLanguage, readStoredLanguage, writeStoredLanguage, type Language } from './index';

export interface SetupStatus {
  needsSetup: boolean;
  language: Language;
}

/** Public query (no session) that says whether the administrator must be created and which language the panel is in. */
export function useSetupStatus() {
  return useQuery({ queryKey: ['setup'], queryFn: () => api<SetupStatus>('/setup/status'), staleTime: 60_000 });
}

/**
 * Sets the panel language (the one from /setup/status) before painting anything on a brand-new browser.
 * On repeat visits, renders immediately with the remembered language from localStorage and reconciles
 * silently with /setup/status so there is no blank-screen round-trip.
 */
export function LanguageProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { data, isLoading } = useSetupStatus();
  useTranslation(); // re-renders this node when the language changes
  const target = isLanguage(data?.language) ? data.language : undefined;
  useEffect(() => {
    // Kick off /api/me in parallel with /api/setup/status so Gate doesn't wait a second round-trip.
    void qc.prefetchQuery({ queryKey: ['me'], queryFn: () => api<PublicUser>('/me'), staleTime: 10_000 });
  }, [qc]);
  useEffect(() => {
    if (target) {
      writeStoredLanguage(target);
      if (i18n.language !== target) void i18n.changeLanguage(target);
    }
  }, [target]);
  // If we already know the installation's language from a previous visit, paint immediately.
  const ready = useRef(readStoredLanguage() !== null);
  if (!isLoading && (!target || i18n.language === target)) ready.current = true;
  return ready.current ? <>{children}</> : null;
}
