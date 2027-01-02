import { lazy, Suspense } from 'react';
import { NavLink, Route, Routes, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { api } from '../../api';
import { fmtBytes } from '../../ui/format';
import { Summary } from './Summary';
import { Disks } from './Disks';
import { ExternalMonitorsCard } from './ExternalMonitorsCard';
import { Placeholder } from '../Placeholder';
import { useServerNowQuery } from './useServer';
import type { ServerNow } from './types';
import { NavIcon } from '../../ui/DockerIcon';
import { loadBackupsCard, prefetchRoute, prefetchRouteData } from '../../routes-preload';

const BackupsCard = lazy(() => loadBackupsCard().then((m) => ({ default: m.BackupsCard })));

const TABS: { to: string; labelKey: string; icon: string; end?: boolean; admin?: boolean }[] = [
  { to: '', labelKey: 'tabs.summary', icon: 'monitoring', end: true },
  { to: 'discos', labelKey: 'tabs.disks', icon: 'hard_drive' },
  { to: 'monitores', labelKey: 'tabs.monitors', icon: 'language' },
];

export function ServerRoutes({ user }: { user: PublicUser }) {
  const { t } = useTranslation('server');
  const qc = useQueryClient();
  const isAdmin = user.role === 'admin';
  const warmTab = (to: string) => {
    const full = to ? `/servidor/${to}` : '/servidor';
    prefetchRoute(full);
    prefetchRouteData(qc, full, isAdmin);
  };
  const nowQ = useServerNowQuery();
  const now = nowQ.data as ServerNow | undefined;
  const monQ = useQuery({
    queryKey: ['server', 'monitors'],
    queryFn: () => api<{ monitors: { enabled: boolean; lastStatus: string; sslDaysLeft: number | null }[] }>('/server/monitors'),
    staleTime: 30_000,
  });
  const monEnabled = (monQ.data?.monitors ?? []).filter((m) => m.enabled);
  const monHasDown = monEnabled.some((m) => m.lastStatus === 'down');
  const monHasSslWarn = monEnabled.some((m) => m.sslDaysLeft != null && m.sslDaysLeft <= 14);
  const hostLine = now?.glances?.available
    ? (() => {
        const s = now.glances.snapshot;
        const host = s.host;
        return [
          host?.hostname,
          host?.ip,
          host?.os,
          host?.kernel && t('summary.host.kernel', { version: host.kernel.split('-')[0] }),
          host?.cpuModel?.replace(/^\d+th Gen /, '').replace(/\(R\)|\(TM\)|Core/g, '').replace(/\s+/g, ' ').trim(),
          t('summary.host.cores', { count: s.cpu.cores }),
          fmtBytes(s.mem.totalBytes, 0),
        ]
          .filter(Boolean)
          .join(' · ');
      })()
    : null;
  return (
    <section className="w-full flex flex-col gap-4 flex-1 min-h-0">
      <div className="min-w-0">
        <h1 className="page-title font-title text-2xl font-bold tracking-tight">{t('title')}</h1>
        {hostLine && <p className="text-[12.5px] sm:text-[13px] text-muted mt-0.5 truncate md:whitespace-normal" title={hostLine}>{hostLine}</p>}
      </div>
      <nav aria-label={t('tabs.aria')} className="page-tabs">
        {TABS.filter((tab) => !tab.admin || isAdmin).map((tab) => (
          <NavLink
            key={tab.labelKey}
            to={tab.to}
            end={tab.end}
            onMouseEnter={() => warmTab(tab.to)}
            onFocus={() => warmTab(tab.to)}
            onTouchStart={() => warmTab(tab.to)}
            className="page-tab"
          >
            <NavIcon icon={tab.icon} className="text-[18px]" />
            {t(tab.labelKey)}
            {tab.to === 'monitores' && (monHasDown || monHasSslWarn) && (
              <span
                aria-hidden
                className={`w-2 h-2 rounded-full ${monHasDown ? 'bg-red-500 animate-pulse' : 'bg-amber-500'}`}
              />
            )}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<Summary isAdmin={isAdmin} />} />
        <Route path="resumen" element={<Navigate to="/servidor" replace />} />
        <Route path="discos" element={<Disks isAdmin={isAdmin} />} />
        <Route path="monitores" element={<ExternalMonitorsCard isAdmin={isAdmin} />} />
        {isAdmin && (
          <Route
            path="backups"
            element={
              <Suspense fallback={null}>
                <BackupsCard />
              </Suspense>
            }
          />
        )}
        <Route path="*" element={<Placeholder title={t('notFound.title')} note={t('notFound.note')} />} />
      </Routes>
    </section>
  );
}
