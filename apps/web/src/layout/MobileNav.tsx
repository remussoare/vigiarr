import { useTranslation } from 'react-i18next';
import { NavLink, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { visibleItems } from './nav';
import { useFeatures } from '../ui/features';
import { DockerIcon, NavIcon } from '../ui/DockerIcon';
import { prefetchRoute, prefetchRouteData } from '../routes-preload';
import { useAvisosCount } from '../pages/avisos/useAvisos';
import { useActivityRunning } from '../activity/useActivity';

export function MobileNav({ user, hidden = false }: { user: PublicUser; hidden?: boolean }) {
  const { t } = useTranslation('nav');
  const qc = useQueryClient();
  const isAdmin = user.role === 'admin';
  const items = visibleItems(isAdmin, 'mobile', useFeatures(), user.permissions);
  const warmNav = (path: string) => {
    prefetchRoute(path);
    prefetchRouteData(qc, path, isAdmin);
  };
  const { pathname } = useLocation();
  const { data: avisosCount } = useAvisosCount();
  const running = useActivityRunning();

  const matchesDirect = (path: string) =>
    path === '/' ? pathname === '/' : pathname.startsWith(path);
  const directMatched = items.some((i) => i.id !== 'mas' && matchesDirect(i.path));

  const isActiveItem = (i: (typeof items)[number]) =>
    i.id === 'mas' ? matchesDirect(i.path) || !directMatched : matchesDirect(i.path);

  const moreDotColor =
    avisosCount && avisosCount.criticos > 0
      ? 'bg-red-500 animate-pulse'
      : avisosCount && avisosCount.graves > 0
      ? 'bg-orange-500'
      : avisosCount && avisosCount.total > 0
      ? 'bg-amber-500'
      : running
      ? 'bg-[var(--selected-bg)] animate-pulse'
      : null;

  return (
    <nav
      data-nav="mobile"
      aria-label={t('mobileNav')}
      aria-hidden={hidden || undefined}
      className={`md:hidden fixed left-1/2 -translate-x-1/2 bottom-[max(16px,env(safe-area-inset-bottom))] z-40 flex items-center gap-1.5 px-2 h-16 rounded-full bg-surface border border-border shadow-lg nav-glass transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform ${
        hidden ? 'translate-y-[calc(100%+36px)] opacity-0 pointer-events-none' : 'translate-y-0 opacity-100'
      }`}
    >
      {items.map((i) => {
        const active = isActiveItem(i);
        const showDot = i.id === 'mas' && moreDotColor;
        return (
          <NavLink
            key={i.id}
            to={i.to ?? i.path}
            end={i.path === '/'}
            tabIndex={hidden ? -1 : undefined}
            onTouchStart={() => warmNav(i.to ?? i.path)}
            onMouseEnter={() => warmNav(i.to ?? i.path)}
            aria-label={t(i.labelKey)}
            aria-current={active ? 'page' : undefined}
          >
            {() =>
              active ? (
                <span className="relative mn-on nav-active !rounded-full flex items-center gap-2 h-12 px-4 rounded-full bg-selected-bg text-selected-ink">
                  <NavIcon icon={i.icon} className="text-[26px]" />
                  <span className="font-title text-[15px]">{t(i.labelKey)}</span>
                  {showDot && (
                    <span
                      aria-hidden
                      className={`absolute top-2 right-2.5 w-2 h-2 rounded-full ring-2 ring-[var(--selected-bg)] ${moreDotColor}`}
                    />
                  )}
                </span>
              ) : (
                <span data-label={t(i.labelKey)} className="relative mn-off ms w-12 h-12 rounded-full bg-surface-2 text-muted text-[26px]">
                  {i.icon === 'docker' ? <DockerIcon className="w-[24px] h-[24px]" /> : i.icon}
                  {showDot && (
                    <span
                      aria-hidden
                      className={`absolute top-2 right-2 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--surface-2)] ${moreDotColor}`}
                    />
                  )}
                </span>
              )
            }
          </NavLink>
        );
      })}
    </nav>
  );
}
