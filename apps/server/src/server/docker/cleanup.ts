import { t } from '../../i18n/index.js';
import type { AppDeps } from '../../app.js';
import { logAudit } from '../../audit/log.js';
import { updateBackups } from '../../db/schema.js';
import type { User } from '../../users/repo.js';
import { SelfProtectedError, DockerBusyError, NotFoundError, OLD_SUFFIX, dockerCall, findContainer, nameOf } from './actions.js';
import type { DockerPort } from './port.js';
import { BACKUP_DAYS } from './update-run.js';
import { markPanelAction } from './watcher.js';
import { startActivityRun, type ActivityHandle, type ActivityKind } from '../activity/store.js';

type Deps = AppDeps & { docker: DockerPort };
export class ConfirmMismatchError extends Error {}
export class BuiltinNetworkError extends Error {}
export class NameTakenError extends Error {}
const BUILTIN_NETWORKS = new Set(['bridge', 'host', 'none']);

const validBackups = (deps: Deps, now: number) =>
  new Set(deps.db.select().from(updateBackups).all().filter((b) => now - b.createdAt <= BACKUP_DAYS * 24 * 3600_000).map((b) => b.imageId));

/** Images used by any container (in any state). /images/json returns Containers: -1, so it is computed here. */
async function imagesInUse(deps: Deps): Promise<Set<string>> {
  return new Set((await deps.docker.listContainers()).map((c) => c.ImageID));
}

/** Names of the networks used by any container, by inspecting them: the network list does not always include "Containers". */
async function networksInUse(deps: Deps): Promise<Set<string>> {
  const names = new Set<string>();
  const containers = await deps.docker.listContainers().catch(() => []);
  await Promise.all(
    containers.map(async (c) => {
      const ins = await deps.docker.inspectContainer(c.Id).catch(() => null);
      for (const name of Object.keys(ins?.NetworkSettings?.Networks ?? {})) names.add(name);
    }),
  );
  return names;
}

export const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/;

/** Error from a removal or cleanup, translated for the activity history. */
function activityError(e: unknown): string {
  if (e instanceof NotFoundError) return t('activity.error.notFound');
  if (e instanceof BuiltinNetworkError) return t('activity.error.builtinNetwork');
  if (e instanceof NameTakenError) return t('activity.error.nameTaken');
  if (e instanceof ConfirmMismatchError) return t('activity.error.confirmMismatch');
  const m = (e as Error)?.message ?? '';
  if (/has dependent|is in use|being used|Conflict/i.test(m)) return t('activity.error.inUse');
  return t('activity.error.docker');
}

/** Wraps a panel action in an activity with steps (published on `activity.now`). */
async function tracked<T>(deps: Deps, user: User, kind: ActivityKind, target: string, fn: (run: ActivityHandle) => Promise<T>): Promise<T> {
  const run = startActivityRun(deps, { kind, target, userId: user.id, by: user.username });
  try {
    const v = await fn(run);
    run.done();
    return v;
  } catch (e) {
    run.fail(activityError(e));
    throw e;
  }
}

export async function dockerUsage(deps: Deps) {
  const df = await deps.docker.df();
  const inUse = await imagesInUse(deps);
  const images = (await deps.docker.listImages()).map((i) => ({ ...i, Containers: inUse.has(i.Id) ? 1 : 0 }));
  const backups = deps.db.select().from(updateBackups).all();
  const networks = await deps.docker.listNetworks();
  const netsUsed = await networksInUse(deps);
  return {
    imageList: images.map((i) => ({ id: i.Id, tags: i.RepoTags ?? [], sizeBytes: i.Size, inUse: !!i.Containers })),
    networks: networks.map((n) => ({ id: n.Id, name: n.Name, builtin: BUILTIN_NETWORKS.has(n.Name), inUse: netsUsed.has(n.Name) || Object.keys(n.Containers ?? {}).length > 0 })),
    images: { total: images.length, unusedBytes: images.filter((i) => !i.Containers).reduce((a, i) => a + i.Size, 0) },
    volumes: (df.Volumes ?? []).map((v) => ({ name: v.Name, sizeBytes: v.UsageData?.Size ?? 0, inUse: (v.UsageData?.RefCount ?? 0) > 0 })),
    buildCacheBytes: (df.BuildCache ?? []).reduce((a, b) => a + (b.Size ?? 0), 0),
    backups: backups.map((b) => {
      const img = images.find((i) => i.Id === b.imageId);
      const nonBackupTag = (img?.RepoTags ?? []).find((t) => t && !t.startsWith('vigiarr-backup/') && !t.startsWith('<none>'));
      const labelVer = (img as any)?.Labels?.['org.opencontainers.image.version']
        ?? (img as any)?.Labels?.['version']
        ?? (img as any)?.Labels?.['org.label-schema.version']
        ?? (img as any)?.Labels?.['build_version'];
      const tagVer = nonBackupTag?.includes(':') ? nonBackupTag.split(':')[1] : undefined;
      const version = labelVer ?? tagVer ?? (b.imageRef.includes(':') ? b.imageRef.split(':')[1] : undefined) ?? '—';
      return {
        container: b.container,
        image: b.imageRef,
        originalTag: nonBackupTag ?? null,
        version,
        createdAt: b.createdAt,
        sizeBytes: img?.Size ?? 0,
      };
    }),
  };
}

/** Removes images not used by any container (except current backups) and the build cache. Never volumes. */
export async function cleanDocker(deps: Deps, user: User, now: number) {
  return tracked(deps, user, 'clean', 'docker', async (run) => {
    const keep = validBackups(deps, now);
    const removedImages: string[] = [];
    let freedBytes = 0;
    const inUse = await imagesInUse(deps);
    run.step(t('activity.step.deleteUnusedImages'));
    for (const img of await deps.docker.listImages()) {
      if (inUse.has(img.Id) || keep.has(img.Id)) continue;
      try {
        await deps.docker.removeImage(img.Id);
        removedImages.push(img.Id);
        freedBytes += img.Size;
      } catch {
        /* in use by a stopped or dependent container: left alone */
      }
    }
    run.step(t('activity.step.pruneBuildCache'));
    freedBytes += await deps.docker.pruneBuildCache().catch(() => 0);
    logAudit(deps.db, { userId: user.id, action: 'docker.clean', target: 'docker', details: { removedImages, freedBytes } }, deps.clock);
    run.done({ freedBytes, removedImages: removedImages.length });
    return { freedBytes, removedImages };
  });
}

/** Removes volumes not used by any container. Recorded in Activity with the amount freed. */
export async function pruneOrphanVolumes(deps: Deps, user: User) {
  return tracked(deps, user, 'clean', 'docker:volumes', async (run) => {
    run.step(t('activity.step.deleteUnusedVolumes'));
    const res = await deps.docker.pruneVolumes();
    logAudit(deps.db, { userId: user.id, action: 'docker.prune_volumes', target: 'docker:volumes', details: res }, deps.clock);
    run.done({ freedBytes: res.freedBytes, removedVolumes: res.deleted.length });
    return res;
  });
}

export async function deleteContainer(deps: Deps, user: User, name: string, force: boolean, volumes = false) {
  const { raw, isSelf } = await findContainer(deps.docker, name);
  if (isSelf) throw new SelfProtectedError();
  const n = nameOf(raw);
  // The "-vigiarr-old" of an update in progress belongs to that operation.
  if (deps.dockerLocks?.has(n) || deps.dockerLocks?.has(n.replace(new RegExp(`${OLD_SUFFIX}$`), ''))) throw new DockerBusyError();
  markPanelAction(deps, n, 'delete');
  try {
    await tracked(deps, user, 'delete', `container:${n}`, async (run) => {
      run.step(t(volumes ? 'activity.step.deleteContainerAndVolumes' : 'activity.step.deleteContainer', { name: n }));
      await dockerCall(() => deps.docker.removeContainer(raw.Id, { force, volumes }));
    });
  } catch (e) {
    deps.panelActions?.delete(n);
    throw e;
  }
  logAudit(deps.db, { userId: user.id, action: 'docker.delete_container', target: `container:${n}`, details: { force, volumes } }, deps.clock);
}

export async function deleteImage(deps: Deps, user: User, id: string) {
  // Only ids or labels that exist as given (avoids injecting parameters into the Docker URL).
  const img = (await deps.docker.listImages()).find((i) => i.Id === id || i.RepoTags?.includes(id));
  if (!img) throw new NotFoundError();
  await tracked(deps, user, 'delete', `image:${img.RepoTags?.[0] ?? img.Id}`, async (run) => {
    run.step(t('activity.step.deleteImage'));
    await dockerCall(() => deps.docker.removeImage(img.Id));
  });
  logAudit(deps.db, { userId: user.id, action: 'docker.delete_image', target: `image:${img.Id}`, details: { tags: img.RepoTags } }, deps.clock);
}

export async function deleteVolume(deps: Deps, user: User, name: string, confirm: unknown) {
  if (!NAME.test(name) || !(await deps.docker.listVolumes()).some((v) => v.Name === name)) throw new NotFoundError();
  if (confirm !== name) throw new ConfirmMismatchError();
  await tracked(deps, user, 'delete', `volume:${name}`, async (run) => {
    run.step(t('activity.step.deleteVolume'));
    await dockerCall(() => deps.docker.removeVolume(name));
  });
  logAudit(deps.db, { userId: user.id, action: 'docker.delete_volume', target: `volume:${name}` }, deps.clock);
}

export async function deleteNetwork(deps: Deps, user: User, id: string) {
  if (BUILTIN_NETWORKS.has(id)) throw new BuiltinNetworkError();
  const nets = await deps.docker.listNetworks();
  const net = nets.find((n) => n.Id === id || n.Name === id);
  if (!net) throw new NotFoundError();
  if (net && BUILTIN_NETWORKS.has(net.Name)) throw new BuiltinNetworkError();
  await tracked(deps, user, 'delete', `network:${net.Name}`, async (run) => {
    run.step(t('activity.step.deleteNetwork'));
    await dockerCall(() => deps.docker.removeNetwork(net.Id));
  });
  logAudit(deps.db, { userId: user.id, action: 'docker.delete_network', target: `network:${net.Name}`, details: {} }, deps.clock);
}

export async function createVolume(deps: Deps, user: User, name: string) {
  if ((await deps.docker.listVolumes()).some((v) => v.Name === name)) throw new NameTakenError();
  await dockerCall(() => deps.docker.createVolume(name));
  logAudit(deps.db, { userId: user.id, action: 'docker.create_volume', target: `volume:${name}`, details: {} }, deps.clock);
}

export async function createNetwork(deps: Deps, user: User, name: string) {
  if ((await deps.docker.listNetworks()).some((n) => n.Name === name)) throw new NameTakenError();
  await dockerCall(() => deps.docker.createNetwork(name));
  logAudit(deps.db, { userId: user.id, action: 'docker.create_network', target: `network:${name}`, details: {} }, deps.clock);
}
