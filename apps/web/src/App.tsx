import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicUser } from '@vigiarr/shared';
import { Gate } from './auth/Gate';
import { Shell } from './layout/Shell';
import { Placeholder } from './pages/Placeholder';
import { LanguageProvider } from './i18n/LanguageProvider';
import { ErrorBoundary } from './ui/ErrorBoundary';
import {
  loadAccount,
  loadAvisosPage,
  loadDockerRoutes,
  loadInicio,
  loadMediaPage,
  loadMore,
  loadServerRoutes,
  loadSettingsRoutes,
  prefetchAllRoutes,
  prefetchRoute,
} from './routes-preload';

// Start loading the initial route's JS chunk(s) immediately in parallel with /setup/status and /me
// so reloading on /, /docker/*, /servidor/*, etc. has zero extra chunk waterfall after auth resolves.
if (typeof window !== 'undefined') {
  prefetchRoute(window.location.pathname);
}

const Inicio = lazy(() => loadInicio().then((m) => ({ default: m.Inicio })));
const MediaPage = lazy(() => loadMediaPage().then((m) => ({ default: m.MediaPage })));
const CasaLayout = lazy(() => import('./pages/casa/CasaLayout').then((m) => ({ default: m.CasaLayout })));
const Account = lazy(() => loadAccount().then((m) => ({ default: m.Account })));
const More = lazy(() => loadMore().then((m) => ({ default: m.More })));
const ServerRoutes = lazy(() => loadServerRoutes().then((m) => ({ default: m.ServerRoutes })));
const DockerRoutes = lazy(() => loadDockerRoutes().then((m) => ({ default: m.DockerRoutes })));
const SettingsRoutes = lazy(() => loadSettingsRoutes().then((m) => ({ default: m.SettingsRoutes })));
const AvisosPage = lazy(() => loadAvisosPage().then((m) => ({ default: m.AvisosPage })));
const InviteAcceptPage = lazy(() => import('./pages/InviteAcceptPage').then((m) => ({ default: m.InviteAcceptPage })));

function AppRoutes({ user }: { user: PublicUser }) {
  const { t } = useTranslation('common');
  const qc = useQueryClient();

  useEffect(() => prefetchAllRoutes(user.role === 'admin'), [user.role]);

  return (
    <Routes>
      <Route element={<Shell user={user} />}>
        <Route index element={<Inicio user={user} />} />
        <Route path="energia" element={<Navigate to="/casa/energia" replace />} />
        <Route path="casa/*" element={<CasaLayout user={user} />} />
        <Route path="multimedia" element={<MediaPage />} />
        <Route path="media" element={<Navigate to="/multimedia" replace />} />
        <Route path="servidor/*" element={<ServerRoutes user={user} />} />
        <Route path="docker/*" element={<DockerRoutes user={user} />} />
        <Route path="avisos" element={<AvisosPage user={user} />} />
        <Route path="mas" element={<More user={user} onLoggedOut={() => qc.invalidateQueries()} />} />
        <Route path="ajustes/*" element={<SettingsRoutes user={user} />} />
        <Route path="cuenta" element={<Account user={user} onLoggedOut={() => qc.invalidateQueries()} />} />
        <Route path="*" element={<Placeholder title={t('notFound.title')} note={t('notFound.note')} />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <LanguageProvider>
        <Routes>
          <Route
            path="/invitacion/:token"
            element={
              <Suspense fallback={null}>
                <InviteAcceptPage />
              </Suspense>
            }
          />
          <Route
            path="*"
            element={
              <Gate>
                {(user) => <AppRoutes user={user} />}
              </Gate>
            }
          />
        </Routes>
      </LanguageProvider>
    </ErrorBoundary>
  );
}
