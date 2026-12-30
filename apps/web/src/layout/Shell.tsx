import { Suspense, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { PublicUser } from '@vigiarr/shared';
import { Rail } from './Rail';
import { MobileNav } from './MobileNav';
import { ActivityDrawer } from '../activity/ActivityDrawer';
import { CommandPalette } from './CommandPalette';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { useLiveReconnecting } from '../live/useLive';

/** What the layout shares with the pages (e.g. "More" opens the Activity drawer on mobile). */
export interface ShellContext {
  openActivity: () => void;
}

export function Shell({ user }: { user: PublicUser }) {
  const { t } = useTranslation('common');
  const [activityOpen, setActivityOpen] = useState(false);
  const [navHidden, setNavHidden] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const lastTop = useRef(0);
  const { pathname } = useLocation();
  const reconnecting = useLiveReconnecting();
  const isRuleEditor = /^\/ajustes\/automatizaciones\/[^/]+\/?$/.test(pathname);

  useEffect(() => {
    setNavHidden(false);
    lastTop.current = mainRef.current?.scrollTop ?? 0;
  }, [pathname]);

  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    let acc = 0;
    const onScroll = () => {
      const y = el.scrollTop;
      const dy = y - lastTop.current;
      lastTop.current = y;
      if (y < 24) {
        acc = 0;
        setNavHidden(false);
        return;
      }
      // Reset accumulated delta if scroll direction reverses.
      if ((dy > 0 && acc < 0) || (dy < 0 && acc > 0)) acc = 0;
      acc += dy;
      if (acc > 36 && y > 80) {
        setNavHidden(true);
        acc = 0;
      } else if (acc < -16) {
        setNavHidden(false);
        acc = 0;
      }
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div className="flex h-screen overflow-hidden">
      <Rail user={user} onOpenActivity={() => setActivityOpen(true)} />
      <main ref={mainRef} className="dots flex-1 min-w-0 px-4 md:px-6 pt-6 pb-28 md:pb-8 flex flex-col overflow-y-auto">
        <div className="w-full max-w-[1440px] 2xl:max-w-[1536px] mx-auto flex-1 flex flex-col min-w-0">
          <ErrorBoundary key={pathname}>
            <Suspense
              fallback={
                <div className="flex-1 grid place-items-center py-12 text-muted" role="status">
                  <span className="ms text-[24px] animate-spin" aria-hidden="true">progress_activity</span>
                </div>
              }
            >
              <Outlet context={{ openActivity: () => setActivityOpen(true) } satisfies ShellContext} />
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>
      {reconnecting && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-3 right-3 z-50 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface border border-border shadow-lg text-xs font-semibold text-muted"
        >
          <span aria-hidden className="ms text-[15px] animate-spin text-[var(--warn)]">sync</span>
          <span>{t('reconnecting')}</span>
        </div>
      )}
      {!isRuleEditor && <MobileNav user={user} hidden={navHidden} />}
      <CommandPalette user={user} onOpenActivity={() => setActivityOpen(true)} />
      {activityOpen && <ActivityDrawer user={user} onClose={() => setActivityOpen(false)} />}
    </div>
  );
}

