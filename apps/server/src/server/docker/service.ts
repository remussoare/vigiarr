import type { AppDeps } from '../../app.js';
import { t } from '../../i18n/index.js';
import { getSettings } from '../../settings/store.js';
import { getMeta, syncMeta } from './meta.js';
import { effectiveUpdateStatus, getUpdates } from './updates.js';
import { iconFor, isInternal, toContainerView, type ContainerView } from './model.js';
import type { ContainerInspect, ContainerStats, DockerPort } from './port.js';

export type ContainersResult = { available: true; /** IP or name of the home server, to open the ports. */ host?: string | null; containers: (ContainerView & { stats?: ContainerStats })[] } | { available: false; reason: string };

const STATS_TTL = 10_000;
const INSPECT_TTL = 15_000;

/** List of containers with metadata and cached stats (docker stats takes ~1 s per container). */
export function createDockerService(deps: AppDeps & { docker: DockerPort }) {
  const clock = deps.clock ?? Date.now;
  const stats = new Map<string, { at: number; value: ContainerStats }>();
  const inspectCache = new Map<string, { at: number; key: string; value: ContainerInspect | null }>();
  let refreshing: Promise<void> | null = null;

  async function refreshStats(ids: string[]) {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      // Bounded concurrency (5 at a time) avoids opening 30-50 simultaneous docker stats sockets.
      const CONCURRENCY = 5;
      for (let i = 0; i < ids.length; i += CONCURRENCY) {
        const batch = ids.slice(i, i + CONCURRENCY);
        await Promise.all(batch.map(async (id) => {
          try {
            stats.set(id, { at: clock(), value: await deps.docker.stats(id) });
          } catch {
            stats.delete(id);
          }
        }));
      }
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function list(opts: { lanHost: string; refreshStats?: boolean; awaitStats?: boolean }): Promise<ContainersResult> {
    let raws;
    try {
      if (!(await deps.docker.ping())) return { available: false, reason: t('docker.unavailable.noResponse') };
      raws = (await deps.docker.listContainers()).filter((r) => !isInternal(r));
    } catch (e) {
      return { available: false, reason: (e as Error).message };
    }
    const now = clock();
    const seenIds = new Set(raws.map((r) => r.Id));
    for (const id of inspectCache.keys()) if (!seenIds.has(id)) inspectCache.delete(id);
    for (const id of stats.keys()) if (!seenIds.has(id)) stats.delete(id);

    syncMeta(deps.db, raws.map((r) => (r.Names[0] ?? r.Id).replace(/^\//, '')), now);
    const meta = getMeta(deps.db);
    const lanHost = getSettings(deps.db).serverLanHost || opts.lanHost;
    const selfId = deps.docker.selfId();
    const updates = getUpdates(deps.db);
    const icons = deps.icons!;
    const iconUrl = (image: string) => icons.localUrl(image) ?? iconFor(image);
    const views = await Promise.all(
      raws.map(async (r) => {
        const name = (r.Names[0] ?? r.Id).replace(/^\//, '');
        const m = meta.get(name);
        const cacheKey = `${r.State}|${r.Status}|${r.ImageID}`;
        const cached = inspectCache.get(r.Id);
        let ins: ContainerInspect | null;
        if (cached && cached.key === cacheKey && now - cached.at < INSPECT_TTL) {
          ins = cached.value;
        } else {
          ins = await deps.docker.inspectContainer(r.Id).catch(() => null);
          inspectCache.set(r.Id, { at: now, key: cacheKey, value: ins });
        }
        const v = toContainerView(r, ins, m, { lanHost, selfId, icon: iconUrl });
        // Downloads the icon derived from the image in the background (if there is no own one or label).
        if (!m?.icon && !r.Labels?.['vigiarr.icon']) icons.ensure(r.Image);
        const imageRef = r.Image.startsWith('sha256:') ? (ins?.Config?.Image || r.Image) : r.Image;
        const u = effectiveUpdateStatus(updates.get(imageRef) ?? updates.get(r.Image), r.ImageID);
        v.update = u?.status ?? 'unknown';
        v.updateTo = u?.remoteVersion ?? null;
        v.updateFrom = u?.localVersion ?? null;
        const s = stats.get(r.Id);
        return s ? { ...v, stats: s.value } : v;
      }),
    );
    const running = views.filter((v) => v.state === 'running').map((v) => v.id);
    const needsStats = opts.refreshStats !== false && running.some((id) => !stats.has(id) || now - stats.get(id)!.at > STATS_TTL);
    if (needsStats) {
      if (opts.awaitStats) {
        await refreshStats(running);
        const withFreshStats = views.map((v) => {
          const s = stats.get(v.id);
          return s ? { ...v, stats: s.value } : v;
        });
        return { available: true, host: lanHost || null, containers: withFreshStats };
      }
      void refreshStats(running);
    }
    return { available: true, host: lanHost || null, containers: views };
  }

  return { docker: deps.docker, list };
}
export type DockerService = ReturnType<typeof createDockerService>;

/** Returns the shared DockerService for `deps`, recreating it only if `docker` was swapped (e.g. in tests). */
export function getDockerService(deps: AppDeps, docker: DockerPort = deps.docker!): DockerService {
  if (deps.dockerService && deps.dockerService.docker === docker) {
    return deps.dockerService;
  }
  const svc = createDockerService({ ...deps, docker });
  deps.dockerService = svc;
  return svc;
}
