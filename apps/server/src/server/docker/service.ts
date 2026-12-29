import type { AppDeps } from '../../app.js';
import { t } from '../../i18n/index.js';
import { getSettings } from '../../settings/store.js';
import { getMeta, syncMeta } from './meta.js';
import { effectiveUpdateStatus, getUpdates } from './updates.js';
import { iconFor, isInternal, toContainerView, type ContainerView } from './model.js';
import type { ContainerStats, DockerPort } from './port.js';

export type ContainersResult = { available: true; /** IP or name of the home server, to open the ports. */ host?: string | null; containers: (ContainerView & { stats?: ContainerStats })[] } | { available: false; reason: string };

const STATS_TTL = 10_000;

/** List of containers with metadata and cached stats (docker stats takes ~1 s per container). */
export function createDockerService(deps: AppDeps & { docker: DockerPort }) {
  const clock = deps.clock ?? Date.now;
  const stats = new Map<string, { at: number; value: ContainerStats }>();
  let refreshing = false;

  async function refreshStats(ids: string[]) {
    if (refreshing) return;
    refreshing = true;
    try {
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
    } finally {
      refreshing = false;
    }
  }

  async function list(opts: { lanHost: string; refreshStats?: boolean }): Promise<ContainersResult> {
    let raws;
    try {
      if (!(await deps.docker.ping())) return { available: false, reason: t('docker.unavailable.noResponse') };
      raws = (await deps.docker.listContainers()).filter((r) => !isInternal(r));
    } catch (e) {
      return { available: false, reason: (e as Error).message };
    }
    const now = clock();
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
        const ins = await deps.docker.inspectContainer(r.Id).catch(() => null);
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
    if (opts.refreshStats !== false && running.some((id) => !stats.has(id) || now - stats.get(id)!.at > STATS_TTL)) void refreshStats(running);
    return { available: true, host: lanHost || null, containers: views };
  }

  return { list };
}
export type DockerService = ReturnType<typeof createDockerService>;
