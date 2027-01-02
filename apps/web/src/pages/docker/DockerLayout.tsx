import { lazy, Suspense, useEffect } from 'react';
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { Containers } from '../server/Containers';
import { Placeholder } from '../Placeholder';
import { NavIcon } from '../../ui/DockerIcon';
import {
  loadContainerDetail,
  loadDockerDeploys,
  loadDockerSpace,
  loadProjectsRoutes,
  prefetchDockerSubroutes,
  prefetchRoute,
  prefetchRouteData,
} from '../../routes-preload';

const ContainerDetail = lazy(() => loadContainerDetail().then((m) => ({ default: m.ContainerDetail })));
const DockerSpace = lazy(() => loadDockerSpace().then((m) => ({ default: m.DockerSpace })));
const DockerDeploys = lazy(() => loadDockerDeploys().then((m) => ({ default: m.DockerDeploys })));
const ProjectsRoutes = lazy(() => loadProjectsRoutes().then((m) => ({ default: m.ProjectsRoutes })));

const TABS: { to: string; labelKey: string; icon: string; admin?: boolean }[] = [
  { to: 'contenedores', labelKey: 'tabs.containers', icon: 'deployed_code' },
  { to: 'proyectos', labelKey: 'tabs.projects', icon: 'folder_code', admin: true },
  { to: 'despliegues', labelKey: 'tabs.deploys', icon: 'rocket_launch', admin: true },
  { to: 'espacio', labelKey: 'tabs.space', icon: 'donut_large', admin: true },
  { to: 'redes', labelKey: 'tabs.networks', icon: 'lan', admin: true },
];

export function DockerRoutes({ user }: { user: PublicUser }) {
  const { t } = useTranslation('containers');
  const qc = useQueryClient();
  const isAdmin = user.role === 'admin';
  useEffect(() => prefetchDockerSubroutes(isAdmin), [isAdmin]);
  const warmTab = (to: string) => {
    const full = `/docker/${to}`;
    prefetchRoute(full);
    prefetchRouteData(qc, full, isAdmin);
  };
  return (
    <section className="w-full flex flex-col gap-4 flex-1 min-h-0">
      <h1 className="page-title font-title text-2xl font-bold tracking-tight">Docker</h1>
      <nav aria-label={t('tabs.aria')} className="page-tabs">
        {TABS.filter((tab) => !tab.admin || isAdmin).map((tab) => (
          <NavLink
            key={tab.labelKey}
            to={tab.to}
            onMouseEnter={() => warmTab(tab.to)}
            onFocus={() => warmTab(tab.to)}
            onTouchStart={() => warmTab(tab.to)}
            className="page-tab"
          >
            <NavIcon icon={tab.icon} className="text-[18px]" />
            {t(tab.labelKey)}
          </NavLink>
        ))}
      </nav>
      <Suspense fallback={null}>
        <Routes>
          <Route index element={<Navigate to="contenedores" replace />} />
          <Route path="contenedores" element={<Containers isAdmin={isAdmin} userKey={user.username} />} />
          <Route path="contenedores/:name" element={<ContainerDetail isAdmin={isAdmin} />} />
          {isAdmin && <Route path="proyectos/*" element={<ProjectsRoutes user={user} />} />}
          {isAdmin && <Route path="despliegues" element={<DockerDeploys />} />}
          {isAdmin && <Route path="espacio" element={<DockerSpace section="espacio" />} />}
          {isAdmin && <Route path="redes" element={<DockerSpace section="redes" />} />}
          <Route path="*" element={<Placeholder title={t('notFound.title')} note={t('notFound.note')} />} />
        </Routes>
      </Suspense>
    </section>
  );
}
