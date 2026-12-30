import { existsSync, rmSync } from 'node:fs';
import { t } from '../../i18n/index.js';
import type { AppDeps } from '../../app.js';
import { logAudit } from '../../audit/log.js';
import { updateBackups } from '../../db/schema.js';
import type { User } from '../../users/repo.js';
import { SelfProtectedError, DockerBusyError, NotFoundError, OLD_SUFFIX, dockerCall, findContainer, isInternal, isSelfContainer, nameOf } from './actions.js';
import type { DockerPort } from './port.js';
import { BACKUP_DAYS } from './update-run.js';
import { markPanelAction } from './watcher.js';
import { startActivityRun, type ActivityHandle, type ActivityKind } from '../activity/store.js';
import { stacksOf, summarizeProject } from '../projects/scanner.js';
import { resolveProjectDir } from '../projects/fs.js';
import { composeOp } from '../projects/compose.js';
import { deleteProjectRecord } from '../projects/store.js';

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

/** Inspects containers once to gather both used networks and volume-to-container ownership. */
async function containerResourceMap(deps: Deps): Promise<{ netsUsed: Set<string>; volContainers: Map<string, string[]> }> {
  const netsUsed = new Set<string>();
  const volContainers = new Map<string, string[]>();
  const containers = await deps.docker.listContainers().catch(() => []);
  await Promise.all(
    containers.map(async (c) => {
      const cname = nameOf(c);
      const ins = await deps.docker.inspectContainer(c.Id).catch(() => null);
      for (const name of Object.keys(ins?.NetworkSettings?.Networks ?? {})) netsUsed.add(name);
      for (const m of ins?.Mounts ?? []) {
        if (m.Type === 'volume' && m.Name) {
          const list = volContainers.get(m.Name) ?? [];
          if (!list.includes(cname)) list.push(cname);
          volContainers.set(m.Name, list);
        }
      }
    }),
  );
  for (const list of volContainers.values()) list.sort((a, b) => a.localeCompare(b));
  return { netsUsed, volContainers };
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
  const { netsUsed, volContainers } = await containerResourceMap(deps);
  const listedVolumes = await deps.docker.listVolumes().catch(() => []);
  const volMap = new Map<string, { name: string; sizeBytes: number; inUse: boolean; containers: string[] }>();
  for (const v of df.Volumes ?? []) {
    const containers = volContainers.get(v.Name) ?? [];
    volMap.set(v.Name, {
      name: v.Name,
      sizeBytes: v.UsageData?.Size ?? 0,
      inUse: (v.UsageData?.RefCount ?? 0) > 0 || containers.length > 0,
      containers,
    });
  }
  for (const v of listedVolumes) {
    if (!volMap.has(v.Name)) {
      const containers = volContainers.get(v.Name) ?? [];
      volMap.set(v.Name, {
        name: v.Name,
        sizeBytes: v.UsageData?.Size ?? 0,
        inUse: (v.UsageData?.RefCount ?? 0) > 0 || containers.length > 0,
        containers,
      });
    }
  }
  return {
    imageList: images.map((i) => ({ id: i.Id, tags: i.RepoTags ?? [], sizeBytes: i.Size, inUse: !!i.Containers })),
    networks: networks.map((n) => ({ id: n.Id, name: n.Name, builtin: BUILTIN_NETWORKS.has(n.Name), inUse: netsUsed.has(n.Name) || Object.keys(n.Containers ?? {}).length > 0 })),
    images: { total: images.length, unusedBytes: images.filter((i) => !i.Containers).reduce((a, i) => a + i.Size, 0) },
    volumes: [...volMap.values()],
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
  const stack = raw.Labels?.['com.docker.compose.project'];
  // The "-vigiarr-old" of an update in progress belongs to that operation.
  if (
    deps.dockerLocks?.has(n) ||
    deps.dockerLocks?.has(n.replace(new RegExp(`${OLD_SUFFIX}$`), '')) ||
    (stack && deps.dockerLocks?.has(`project:${stack}`))
  ) {
    throw new DockerBusyError();
  }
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

export interface DeleteStackOptions {
  confirm: unknown;
  deleteVolumes?: boolean;
  deleteDataFolder?: boolean;
}

/**
 * Permanently deletes an entire stack: all its containers, optionally its Docker named volumes
 * and its project data folder under stacksDir (`/opt/stacks/<stack>`). Never touches Vigiarr itself.
 */
export async function deleteStack(deps: Deps, user: User, stack: string, opts: DeleteStackOptions) {
  if (!stack || opts.confirm !== stack) throw new ConfirmMismatchError();

  const all = await deps.docker.listContainers();
  const selfId = deps.docker.selfId();
  const members = all.filter((c) => c.Labels?.['com.docker.compose.project'] === stack && !isInternal(c));

  const projectLockKey = `project:${stack}`;
  if (members.some((c) => isSelfContainer(c, selfId))) throw new SelfProtectedError();
  if (deps.dockerLocks?.has(projectLockKey) || members.some((c) => deps.dockerLocks?.has(nameOf(c)))) throw new DockerBusyError();

  const stacksDir = stacksOf(deps.config);
  let projectDir: string | null = null;
  try {
    const candidate = resolveProjectDir(stacksDir, stack);
    if (existsSync(candidate)) projectDir = candidate;
  } catch {
    /* stack name is not a valid project folder under stacksDir */
  }

  if (!members.length && !projectDir) throw new NotFoundError();

  const deleteVolumes = Boolean(opts.deleteVolumes);
  const deleteDataFolder = Boolean(opts.deleteDataFolder);

  const locks = deps.dockerLocks;
  locks?.add(projectLockKey);
  try {
    return await tracked(deps, user, 'delete', `stack:${stack}`, async (run) => {
    // 1. Collect named volumes used by stack containers before removal.
    const namedVolumes = new Set<string>();
    if (deleteVolumes) {
      for (const c of members) {
        const ins = await deps.docker.inspectContainer(c.Id).catch(() => null);
        for (const m of ins?.Mounts ?? []) {
          if (m.Type === 'volume' && m.Name) namedVolumes.add(m.Name);
        }
      }
    }

    // 2. If a compose project folder exists, try `docker compose down --remove-orphans` first.
    if (projectDir && deps.compose) {
      const composeFile = summarizeProject(stacksDir, stack)?.composeFile;
      if (composeFile) {
        run.step(`Deteniendo stack ${stack}`);
        try {
          const extra = ['--remove-orphans', ...(deleteVolumes ? ['--volumes'] : [])];
          await composeOp(deps.compose, projectDir, composeFile, 'down', [], extra);
        } catch {
          /* fall through to direct container/volume cleanup */
        }
      }
    }

    // 3. Remove any remaining containers belonging to the stack.
    const remaining = (await deps.docker.listContainers().catch(() => members)).filter(
      (c) => c.Labels?.['com.docker.compose.project'] === stack && !isSelfContainer(c, selfId) && !isInternal(c),
    );
    const removedContainers: string[] = [];
    for (let i = 0; i < remaining.length; i++) {
      const c = remaining[i];
      const n = nameOf(c);
      run.step(`Eliminando contenedor ${n} (${i + 1}/${remaining.length})`);
      markPanelAction(deps, n, 'delete');
      try {
        await dockerCall(() => deps.docker.removeContainer(c.Id, { force: true, volumes: deleteVolumes }));
        removedContainers.push(n);
      } catch (e) {
        deps.panelActions?.delete(n);
        throw e;
      }
    }

    // 4. Remove collected named volumes if requested.
    const removedVolumes: string[] = [];
    if (deleteVolumes && namedVolumes.size > 0) {
      run.step(`Eliminando volúmenes (${namedVolumes.size})`);
      for (const vol of namedVolumes) {
        try {
          await deps.docker.removeVolume(vol);
          removedVolumes.push(vol);
        } catch {
          /* already removed by compose down or shared with another container */
        }
      }
    }

    // 5. Permanently delete project data folder under stacksDir if requested.
    let deletedFolder: string | null = null;
    if (deleteDataFolder && projectDir && existsSync(projectDir)) {
      run.step(`Eliminando carpeta de datos (${stack})`);
      rmSync(projectDir, { recursive: true, force: true });
      deletedFolder = projectDir;
      try {
        deleteProjectRecord(deps.db, stack);
      } catch {
        /* non-fatal */
      }
    }

    logAudit(
      deps.db,
      {
        userId: user.id,
        action: 'docker.delete_stack',
        target: `stack:${stack}`,
        details: {
          removedContainers: removedContainers.length || members.length,
          removedVolumes,
          deletedFolder,
          deleteVolumes,
          deleteDataFolder,
        },
      },
      deps.clock,
    );
    return {
      ok: true as const,
      stack,
      removedContainers: removedContainers.length || members.length,
      removedVolumes,
      deletedFolder,
    };
    });
  } finally {
    locks?.delete(projectLockKey);
  }
}
