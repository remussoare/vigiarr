/**
 * Shared dynamic-import loaders for lazy routes.
 * Reused by `React.lazy(...)` in `App.tsx`, background idle prefetching, and hover/touch prefetch on nav links
 * so switching tabs is instant even on the first click after a page reload.
 */

export const loadMediaPage = () => import('./pages/MediaPage');
export const loadAccount = () => import('./pages/Account');
export const loadMore = () => import('./pages/More');
export const loadDetecciones = () => import('./pages/casa/DeteccionesPage');
export const loadEnergia = () => import('./pages/casa/Energia');
export const loadServerRoutes = () => import('./pages/server/ServerLayout');
export const loadDockerRoutes = () => import('./pages/docker/DockerLayout');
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

/** Prefetch the JS chunk for a given navigation path (safe to call repeatedly). */
export function prefetchRoute(path: string): void {
  if (path.startsWith('/multimedia') || path.startsWith('/media')) return runOnce('media', loadMediaPage);
  if (path.startsWith('/energia')) return runOnce('energia', loadEnergia);
  if (path.startsWith('/casa/detecciones')) return runOnce('detecciones', loadDetecciones);
  if (path.startsWith('/servidor')) return runOnce('servidor', loadServerRoutes);
  if (path.startsWith('/docker')) return runOnce('docker', loadDockerRoutes);
  if (path.startsWith('/avisos')) return runOnce('avisos', loadAvisosPage);
  if (path.startsWith('/mas')) return runOnce('mas', loadMore);
  if (path.startsWith('/ajustes')) return runOnce('ajustes', loadSettingsRoutes);
  if (path.startsWith('/cuenta')) return runOnce('cuenta', loadAccount);
}

/** Quietly warm all primary route chunks once the browser is idle after initial paint. */
export function prefetchAllRoutes(isAdmin: boolean): () => void {
  const run = () => {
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
  if (typeof ric === 'function') {
    const id = ric(run, { timeout: 1500 });
    return () => cic?.(id);
  }
  const timer = window.setTimeout(run, 800);
  return () => window.clearTimeout(timer);
}
