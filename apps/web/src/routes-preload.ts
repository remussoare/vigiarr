import type { QueryClient } from '@tanstack/react-query';
import { api } from './api';

/**
 * Shared dynamic-import loaders for lazy routes and subroutes.
 * Reused by `React.lazy(...)`, background idle prefetching, and hover/touch prefetch on nav links & tabs
 * so switching sections and tabs is instant even on the first click after a page reload.
 */

export const loadInicio = () => import('./pages/casa/Inicio');
export const loadMediaPage = () => import('./pages/MediaPage');
export const loadAccount = () => import('./pages/Account');
export const loadMore = () => import('./pages/More');
export const loadDetecciones = () => import('./pages/casa/DeteccionesPage');
export const loadEnergia = () => import('./pages/casa/Energia');
export const loadServerRoutes = () => import('./pages/server/ServerLayout');
export const loadBackupsCard = () => import('./pages/server/BackupsCard');
export const loadDockerRoutes = () => import('./pages/docker/DockerLayout');
export const loadContainerDetail = () => import('./pages/server/ContainerDetail');
export const loadDockerSpace = () => import('./pages/server/DockerSpace');
export const loadDockerDeploys = () => import('./pages/docker/DockerDeploys');
export const loadProjectsRoutes = () => import('./pages/projects/ProjectsLayout');
export const loadSettingsRoutes = () => import('./pages/settings/SettingsLayout');
export const loadAvisosPage = () => import('./pages/avisos/AvisosPage');

const prefetched = new Set<string>();

function runOnce(key: string, loader: () => Promise<unknown>): void {
  if (prefetched.has(key)) return;
  prefetched.add(key);
  void loader().catch(() => {
    prefetched.delete(key);
  });
}

/** Prefetch the JS chunk(s) for a given navigation path (safe to call repeatedly). */
export function prefetchRoute(path: string): void {
  if (path === '/' || path === '') return runOnce('inicio', loadInicio);
  if (path.startsWith('/multimedia') || path.startsWith('/media')) return runOnce('media', loadMediaPage);
  if (path.startsWith('/energia') || path.startsWith('/casa/energia')) return runOnce('energia', loadEnergia);
  if (path.startsWith('/casa/detecciones')) return runOnce('detecciones', loadDetecciones);
  if (path.startsWith('/servidor')) {
    runOnce('servidor', loadServerRoutes);
    if (path.startsWith('/servidor/backups')) runOnce('servidor-backups', loadBackupsCard);
    return;
  }
  if (path.startsWith('/docker')) {
    runOnce('docker', loadDockerRoutes);
    if (path.startsWith('/docker/proyectos')) runOnce('docker-projects', loadProjectsRoutes);
    else if (path.startsWith('/docker/despliegues')) runOnce('docker-deploys', loadDockerDeploys);
    else if (path.startsWith('/docker/espacio') || path.startsWith('/docker/redes')) runOnce('docker-space', loadDockerSpace);
    else if (/^\/docker\/contenedores\/[^/]+/.test(path)) runOnce('docker-detail', loadContainerDetail);
    return;
  }
  if (path.startsWith('/avisos')) return runOnce('avisos', loadAvisosPage);
  if (path.startsWith('/mas')) return runOnce('mas', loadMore);
  if (path.startsWith('/ajustes')) return runOnce('ajustes', loadSettingsRoutes);
  if (path.startsWith('/cuenta')) return runOnce('cuenta', loadAccount);
}

/**
 * Prefetch the React Query data for Docker and Server routes on user intent (hover/focus/touch).
 * No-op when data is already fresh in cache or during Vitest runs.
 */
export function prefetchRouteData(qc: QueryClient, path: string, isAdmin: boolean): void {
  if (import.meta.env.MODE === 'test') return;
  const warm = (queryKey: readonly unknown[], url: string, staleTime: number) => {
    void qc.prefetchQuery({ queryKey, queryFn: () => api(url), staleTime }).catch(() => undefined);
  };

  if (path === '/docker' || path === '/docker/contenedores') {
    warm(['server', 'containers', false], '/server/containers', 15_000);
    return;
  }
  const detailMatch = path.match(/^\/docker\/contenedores\/([^/?#]+)/);
  if (detailMatch) {
    const name = decodeURIComponent(detailMatch[1]);
    warm(['server', 'sheet', name], `/server/containers/${encodeURIComponent(name)}/sheet`, 15_000);
    return;
  }
  if (isAdmin && path.startsWith('/docker/proyectos')) {
    warm(['admin', 'projects'], '/admin/projects', 20_000);
    return;
  }
  if (isAdmin && path.startsWith('/docker/despliegues')) {
    warm(['admin', 'projects-deploys'], '/admin/projects/deploys', 10_000);
    warm(['admin', 'projects'], '/admin/projects', 20_000);
    return;
  }
  if (isAdmin && (path.startsWith('/docker/espacio') || path.startsWith('/docker/redes'))) {
    warm(['admin', 'docker', 'usage'], '/admin/docker/usage', 30_000);
    if (path.startsWith('/docker/espacio')) warm(['admin', 'docker', 'leftovers'], '/admin/docker/leftovers', 20_000);
    return;
  }
  if (path === '/servidor' || path === '/servidor/resumen') {
    warm(['server', 'now'], '/server/now', 15_000);
    warm(['server', 'monitors'], '/server/monitors', 30_000);
    warm(['server', 'growth'], '/server/growth', 5 * 60_000);
    return;
  }
  if (path.startsWith('/servidor/discos')) {
    warm(['server', 'now'], '/server/now', 15_000);
    warm(['server', 'maintenance'], '/server/maintenance', 30_000);
    warm(['server', 'history', 'temp', '30d'], '/server/history?metric=temp&range=30d', 60_000);
    return;
  }
  if (path.startsWith('/servidor/monitores')) {
    warm(['server', 'monitors'], '/server/monitors', 30_000);
  }
}

/** Quietly warm sibling Docker subroute chunks once the user is inside Docker. */
export function prefetchDockerSubroutes(isAdmin: boolean): () => void {
  const run = () => {
    runOnce('docker-detail', loadContainerDetail);
    if (isAdmin) {
      runOnce('docker-projects', loadProjectsRoutes);
      runOnce('docker-deploys', loadDockerDeploys);
      runOnce('docker-space', loadDockerSpace);
    }
  };
  if (typeof window === 'undefined') return () => undefined;
  const timer = window.setTimeout(run, 400);
  return () => window.clearTimeout(timer);
}

/** Quietly warm all primary route chunks once the landing view has finished painting and the browser is idle. */
export function prefetchAllRoutes(isAdmin: boolean): () => void {
  const run = () => {
    runOnce('inicio', loadInicio);
    runOnce('energia', loadEnergia);
    runOnce('media', loadMediaPage);
    runOnce('detecciones', loadDetecciones);
    runOnce('avisos', loadAvisosPage);
    runOnce('servidor', loadServerRoutes);
    runOnce('docker', loadDockerRoutes);
    runOnce('mas', loadMore);
    if (isAdmin) runOnce('ajustes', loadSettingsRoutes);
    else runOnce('cuenta', loadAccount);
  };

  if (typeof window === 'undefined') return () => undefined;
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
  let idleId: number | undefined;
  const timer = window.setTimeout(() => {
    if (typeof ric === 'function') {
      idleId = ric(run, { timeout: 2000 });
    } else {
      run();
    }
  }, 1200);
  return () => {
    window.clearTimeout(timer);
    if (idleId !== undefined) cic?.(idleId);
  };
}
