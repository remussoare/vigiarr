import { lazy, Suspense } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { PublicUser } from '@vigiarr/shared';
import { Placeholder } from '../Placeholder';
import { formatInstallDate, useAppVersion } from '../../ui/useAppVersion';
import { NavIcon } from '../../ui/DockerIcon';

const Connections = lazy(() => import('./Connections').then((m) => ({ default: m.Connections })));
const Users = lazy(() => import('./Users').then((m) => ({ default: m.Users })));
const Appearance = lazy(() => import('./Appearance').then((m) => ({ default: m.Appearance })));
const ServerSettings = lazy(() => import('./ServerSettings').then((m) => ({ default: m.ServerSettings })));
const MediaSettings = lazy(() => import('./MediaSettings').then((m) => ({ default: m.MediaSettings })));
const CasaSettings = lazy(() => import('./CasaSettings').then((m) => ({ default: m.CasaSettings })));
const NotificationSettingsPage = lazy(() => import('./NotificationSettings').then((m) => ({ default: m.NotificationSettingsPage })));
const AutomationsSettings = lazy(() => import('./AutomationsSettings').then((m) => ({ default: m.AutomationsSettings })));
const RuleEditorPage = lazy(() => import('./automations/RuleEditorPage').then((m) => ({ default: m.RuleEditorPage })));

const SettingsFallback = () => (
  <div className="flex-1 grid place-items-center py-10 text-muted" role="status">
    <span className="ms text-[22px] animate-spin" aria-hidden="true">progress_activity</span>
  </div>
);

const TABS = [
  { path: 'conexiones', labelKey: 'tabs.conexiones', icon: 'hub' },
  { path: 'multimedia', labelKey: 'tabs.multimedia', icon: 'movie' },
  { path: 'casa', labelKey: 'tabs.casa', icon: 'home_app_logo' },
  { path: 'automatizaciones', labelKey: 'tabs.automatizaciones', icon: 'auto_mode' },
  { path: 'alertas', labelKey: 'tabs.alertas', icon: 'notifications_active' },
  { path: 'usuarios', labelKey: 'tabs.usuarios', icon: 'group' },
  { path: 'apariencia', labelKey: 'tabs.apariencia', icon: 'palette' },
  { path: 'servidor', labelKey: 'tabs.servidor', icon: 'dns' },
];

/** Settings: admin only. Any other user is sent back to Home. */
export function SettingsRoutes({ user }: { user: PublicUser }) {
  const { t } = useTranslation('settings-layout');
  const { pathname } = useLocation();
  const appInfo = useAppVersion();
  if (user.role !== 'admin') {
    // Settings › Home does not exist for family members; the rest of the settings send them back to Home.
    return pathname.replace(/\/+$/, '').endsWith('/ajustes/casa') ? <Placeholder title={t('notFound.title')} note={t('notFound.note')} /> : <Navigate to="/" replace />;
  }
  // The automations editor is a page of its own: without the Settings title or tabs.
  if (/\/ajustes\/automatizaciones\/[^/]+\/?$/.test(pathname)) {
    return (
      <section className="max-w-7xl w-full">
        <Suspense fallback={<SettingsFallback />}>
          <Routes>
            <Route path="automatizaciones/:id" element={<RuleEditorPage />} />
          </Routes>
        </Suspense>
      </section>
    );
  }
  return (
    <section className="w-full flex flex-col gap-4">
      <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1.5 sm:gap-3">
        <h1 className="page-title font-title text-2xl font-bold tracking-tight">{t('title')}</h1>
        {appInfo && (
          <span
            className="self-start sm:self-auto inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full text-[11px] sm:text-[11.5px] font-mono bg-surface-2 border border-border text-muted"
            title={appInfo.builtAt ? t('builtAt', { date: formatInstallDate(appInfo.builtAt) }) : undefined}
          >
            <span className="font-semibold text-ink">v{appInfo.version}</span>
            {appInfo.revision && <span>· {appInfo.revision}</span>}
            <span>· {t('installedAt', { date: formatInstallDate(appInfo.startedAt) })}</span>
          </span>
        )}
      </div>
      <nav aria-label={t('sectionsAria')} className="page-tabs">
        {TABS.map((tab) => (
          <NavLink key={tab.path} to={tab.path} className="page-tab">
            <NavIcon icon={tab.icon} className="text-[18px]" />
            {t(tab.labelKey)}
          </NavLink>
        ))}
      </nav>
      <Suspense fallback={<SettingsFallback />}>
        <Routes>
          <Route index element={<Navigate to="conexiones" replace />} />
          <Route path="conexiones" element={<Connections />} />
          <Route path="alertas" element={<NotificationSettingsPage />} />
          <Route path="avisos" element={<Navigate to="/ajustes/alertas" replace />} />
          <Route path="notificaciones" element={<Navigate to="/ajustes/alertas?tab=canales" replace />} />
          <Route path="multimedia" element={<MediaSettings />} />
          <Route path="casa" element={<CasaSettings />} />
          <Route path="automatizaciones" element={<AutomationsSettings />} />
          <Route path="usuarios" element={<Users me={user} />} />
          <Route path="apariencia" element={<Appearance me={user} />} />
          <Route path="servidor" element={<ServerSettings />} />
          <Route path="cuenta" element={<Navigate to="/cuenta" replace />} />
        </Routes>
      </Suspense>
    </section>
  );
}
