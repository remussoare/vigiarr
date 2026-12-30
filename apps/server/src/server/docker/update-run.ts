import { t } from '../../i18n/index.js';
import { eq, lt, or, sql } from 'drizzle-orm';
import type { AppDeps } from '../../app.js';
import { logAudit } from '../../audit/log.js';
import { updateBackups } from '../../db/schema.js';
import type { User } from '../../users/repo.js';
import { DockerBusyError, DockerConflictError, ProtectedError, SelfProtectedError, OLD_SUFFIX, dockerCall, findContainer, isInternal, nameOf } from './actions.js';
import { formatPullProgress, type ContainerInspect, type DockerPort, type ImageInfo } from './port.js';
import { explainPortConflict } from './port-conflict.js';
import { refreshImageAfterUpdate } from './updates.js';
import { markPanelAction } from './watcher.js';
import { startActivityRun, type ActivityHandle } from '../activity/store.js';
import { removeKeepingData, removeWithRetry, settleOld, withLock } from './leftovers.js';

export class NoBackupError extends Error {}
export class LeftoverOldError extends Error {}
/** The new one did not start and could not be removed either: left half-done and the original keeps its "-vigiarr-old" name. */
export class StuckNewError extends Error {
  constructor(public stuck: string, public original: string) {
    super(t('activity.error.stuckNew', { stuck, original }));
  }
}
export class HasDependentsError extends Error {
  constructor(public dependents: string[]) {
    super('has_dependents');
  }
}
export const BACKUP_DAYS = 14;
export const BACKUP_REPO = 'vigiarr-backup';
/** Label that remembers the original image of a container rolled back to a previous version. */
export const ORIGINAL_IMAGE_LABEL = 'vigiarr.original-image';

type Deps = AppDeps & { docker: DockerPort };
type ImageDefaults = NonNullable<ImageInfo['Config']>;

/** Valid repository component for Docker: lowercase and stray separators removed. */
export function backupRepo(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+|[._-]+$/g, '') || 'contenedor';
  return `${BACKUP_REPO}/${slug}`;
}

/**
 * Removes the tag of a backup that is no longer needed (the image only goes away if it is left with no tags and unused).
 * Does not touch it if another backup row still uses it or some container was created with it.
 */
async function releaseBackupTag(deps: Deps, imageRef: string, owner: string): Promise<void> {
  if (!imageRef.startsWith(`${BACKUP_REPO}/`)) return;
  if (deps.db.select().from(updateBackups).all().some((r) => r.container !== owner && r.imageRef === imageRef)) return;
  const inUse = (await deps.docker.listContainers().catch(() => [])).some((c) => c.Image === imageRef);
  if (inUse) return;
  await deps.docker.removeImage(imageRef).catch(() => undefined);
}

/** Deletes backup rows older than 14 days and their tags. */
export async function pruneExpiredBackups(deps: Deps): Promise<number> {
  const now = (deps.clock ?? Date.now)();
  const expired = deps.db.select().from(updateBackups).where(lt(updateBackups.createdAt, now - BACKUP_DAYS * 24 * 3600_000)).all();
  for (const r of expired) {
    deps.db.delete(updateBackups).where(eq(updateBackups.container, r.container)).run();
    await releaseBackupTag(deps, r.imageRef, r.container);
  }
  return expired.length;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Creation options that reproduce the existing container with another image (like Watchtower):
 * removes what came from the old image so the new one applies its defaults,
 * keeps anonymous volumes and respects the network mode.
 */
export function cloneOptions(
  ins: ContainerInspect,
  name: string,
  image: string,
  oldImage: ImageDefaults | null,
  newImageId?: string,
): { create: Record<string, unknown>; extraNetworks: [string, Record<string, unknown>][] } {
  const config: Record<string, unknown> = { ...ins.Config, Image: image };
  const hc: Record<string, unknown> = { ...ins.HostConfig };
  const mode = String(hc.NetworkMode ?? '');

  if (config.Hostname === ins.Id.slice(0, 12)) delete config.Hostname;
  if (mode.startsWith('container:')) for (const k of ['Hostname', 'Domainname', 'ExposedPorts', 'MacAddress']) delete config[k];
  if (mode === 'host') delete config.MacAddress;

  if (oldImage) {
    const imgEnv = new Set(oldImage.Env ?? []);
    if (Array.isArray(config.Env)) config.Env = (config.Env as string[]).filter((e) => !imgEnv.has(e));
    for (const k of ['Cmd', 'Entrypoint', 'WorkingDir', 'User', 'Healthcheck'] as const) if (k in config && same(config[k], oldImage[k])) delete config[k];
    if (config.ExposedPorts && oldImage.ExposedPorts) {
      const left = Object.fromEntries(Object.entries(config.ExposedPorts as object).filter(([p]) => !(p in (oldImage.ExposedPorts as object))));
      if (Object.keys(left).length) config.ExposedPorts = left;
      else delete config.ExposedPorts;
    }
    if (config.Volumes && oldImage.Volumes) {
      const left = Object.fromEntries(Object.entries(config.Volumes as object).filter(([v]) => !(v in (oldImage.Volumes as object))));
      if (Object.keys(left).length) config.Volumes = left;
      else delete config.Volumes;
    }
    if (config.Labels && oldImage.Labels) {
      config.Labels = Object.fromEntries(Object.entries(config.Labels as Record<string, string>).filter(([k, v]) => oldImage.Labels![k] !== v));
    }
  }
  const labels = { ...((config.Labels as Record<string, string>) ?? {}) };
  if (newImageId && labels['com.docker.compose.image']) labels['com.docker.compose.image'] = newImageId;
  config.Labels = labels;

  // Anonymous volumes (VOLUME from the image or unnamed in compose): the same ones are mounted again.
  const binds = ((hc.Binds as string[] | null) ?? []).map((b) => b.split(':')[1]);
  const mounts = [...(((hc.Mounts as { Type: string; Source?: string; Target: string }[] | null) ?? []))];
  const declared = new Set([...binds, ...mounts.map((m) => m.Target)]);
  for (const m of ins.Mounts ?? []) {
    if (m.Type === 'volume' && m.Name && !declared.has(m.Destination)) mounts.push({ Type: 'volume', Source: m.Name, Target: m.Destination });
  }
  if (mounts.length) hc.Mounts = mounts;
  // Links in inspect format (/db:/web/db) → create format (db:db).
  if (Array.isArray(hc.Links)) hc.Links = (hc.Links as string[]).map((l) => {
    const [src, dst] = l.split(':');
    return `${src.replace(/^\//, '')}:${(dst ?? src).split('/').pop()}`;
  });

  const nets = Object.entries(ins.NetworkSettings.Networks ?? {}).map(([net, ep]) => {
    const aliases = (ep.Aliases ?? []).filter((a) => a !== ins.Id.slice(0, 12));
    const endpoint: Record<string, unknown> = { Aliases: aliases.length ? aliases : undefined };
    if (ep.IPAMConfig) endpoint.IPAMConfig = ep.IPAMConfig;
    if (ep.Links) endpoint.Links = ep.Links;
    if (ep.DriverOpts) endpoint.DriverOpts = ep.DriverOpts;
    return [net, endpoint] as [string, Record<string, unknown>];
  });
  const usesOwnNetwork = !mode.startsWith('container:') && mode !== 'host' && mode !== 'none';
  const primaryIdx = Math.max(0, nets.findIndex(([n]) => n === mode));
  const primary = usesOwnNetwork ? nets[primaryIdx] : undefined;
  const extraNetworks = usesOwnNetwork ? nets.filter((_, i) => i !== primaryIdx) : [];
  return {
    create: { name, ...config, HostConfig: hc, NetworkingConfig: primary ? { EndpointsConfig: { [primary[0]]: primary[1] } } : undefined },
    extraNetworks,
  };
}

/** Containers that share the network or volumes of this one (network_mode: container:/service:, volumes_from). */
async function dependentsOf(d: DockerPort, ins: ContainerInspect, name: string): Promise<string[]> {
  const out: string[] = [];
  for (const c of await d.listContainers()) {
    if (c.Id === ins.Id) continue;
    const o = await d.inspectContainer(c.Id).catch(() => null);
    if (!o) continue;
    const refs = [String(o.HostConfig.NetworkMode ?? ''), ...((o.HostConfig.VolumesFrom as string[] | null) ?? []).map((v) => `container:${v.split(':')[0]}`)];
    if (refs.some((r) => r === `container:${name}` || (r.startsWith('container:') && r.length > 22 && ins.Id.startsWith(r.slice(10))))) out.push(nameOf(c));
  }
  return out;
}

/** Replaces the container with an identical one using another image; if anything fails, leaves the original as it was. */
async function recreate(deps: Deps, ins: ContainerInspect, name: string, image: string, extraLabels: Record<string, string> = {}, run?: ActivityHandle, isRollback = false): Promise<{ leftover: boolean }> {
  const d = deps.docker;
  const wasRunning = ins.State.Running;
  
  // If the backup image lost its tag but is still reachable by imageId, recover it
  let imageToUse = image;
  let targetInfo = await d.inspectImage(imageToUse);
  if (!targetInfo && image.startsWith('vigiarr-backup/')) {
    const bRow = deps.db.select().from(updateBackups).where(eq(updateBackups.imageRef, image)).get();
    if (bRow?.imageId) {
      const idInfo = await d.inspectImage(bRow.imageId);
      if (idInfo) {
        const [repo, tag] = image.split(':');
        if (repo && tag) {
          await dockerCall(() => d.tagImage(bRow.imageId, repo, tag)).catch(() => null);
        }
        imageToUse = bRow.imageId;
        targetInfo = idInfo;
      }
    }
  }

  const oldImage = (await d.inspectImage(ins.Image))?.Config ?? null;
  const newImageId = targetInfo?.Id ?? (await d.inspectImage(imageToUse))?.Id;
  const { create, extraNetworks } = cloneOptions(ins, name, imageToUse, oldImage, newImageId);
  create.Labels = { ...(create.Labels as Record<string, string>), ...extraLabels };
  if (!extraLabels[ORIGINAL_IMAGE_LABEL]) delete (create.Labels as Record<string, string>)[ORIGINAL_IMAGE_LABEL];
  markPanelAction(deps, name, 'update');
  const restoreErrors: string[] = [];
  let renamed = false;
  let newId: string | undefined;
  try {
    run?.step(t('activity.step.stop', { name }));
    await dockerCall(() => d.stop(ins.Id));
    run?.step(t('activity.step.renameOld'));
    await dockerCall(() => d.renameContainer(ins.Id, `${name}${OLD_SUFFIX}`));
    renamed = true;
    run?.step(t('activity.step.createNew'));
    newId = await d.createContainer(create);
    if (extraNetworks.length) {
      run?.step(t('activity.step.connectNetworks'));
      for (const [net, cfg] of extraNetworks) await d.connectNetwork(net, newId, cfg);
    }
    if (wasRunning || isRollback) {
      run?.step(t('activity.step.start'));
      await d.start(newId);
    }
  } catch (e) {
    // If the new one cannot be removed, the original is not renamed: the name is taken.
    let newGone = true;
    if (newId) {
      await removeWithRetry(d, newId).catch((x: Error) => {
        newGone = false;
        restoreErrors.push(`borrar nuevo: ${x.message}`);
      });
    }
    if (renamed && newGone) await d.renameContainer(ins.Id, name).catch((x: Error) => restoreErrors.push(`renombrar original: ${x.message}`));
    if (wasRunning) await d.start(ins.Id).catch((x: Error) => restoreErrors.push(`arrancar original: ${x.message}`));
    deps.panelActions?.delete(name);
    if (restoreErrors.length) console.error(`Actualizar ${name}: no se pudo restaurar del todo:`, restoreErrors.join('; '));
    const err = renamed && !newGone ? Object.assign(new StuckNewError(name, `${name}${OLD_SUFFIX}`), { cause: e }) : (e as Error);
    throw Object.assign(err, { restoreErrors });
  }
  let leftover = false;
  run?.step(t('activity.step.deleteOldContainer'));
  // Without volumes:true or a general prune: the new one mounts the volumes. Only the anonymous ones the new one does not use are removed.
  await removeKeepingData(d, ins.Id, newId).catch((x: Error) => {
    leftover = true;
    console.error(`Actualizar ${name}: queda ${name}${OLD_SUFFIX}:`, x.message);
  });
  return { leftover };
}

/** Checks that the container can be acted on. Touches nothing: whatever needs cleaning is done with the lock held. */
async function prepare(deps: Deps, name: string) {
  const { raw, isSelf } = await findContainer(deps.docker, name);
  if (isSelf) throw new SelfProtectedError();
  if (isInternal(raw)) throw new ProtectedError();
  const stack = raw.Labels?.['com.docker.compose.project'];
  if (stack && deps.dockerLocks?.has(`project:${stack}`)) throw new DockerBusyError();
  return { raw, name: nameOf(raw) };
}

/** With the lock held: resolves a prior "-vigiarr-old" (remove or restore) and returns the current container. */
async function settleAndFind(deps: Deps, n: string) {
  if ((await settleOld(deps, n)) === 'unsure') throw new LeftoverOldError();
  return (await findContainer(deps.docker, n)).raw;
}

export async function updateContainer(deps: Deps, user: User, name: string): Promise<void> {
  const { name: n } = await prepare(deps, name);
  const clock = deps.clock ?? Date.now;
  await withLock(deps, n, async () => {
    const raw = await settleAndFind(deps, n);
    const stack = raw.Labels?.['com.docker.compose.project'];
    if (stack && deps.dockerLocks?.has(`project:${stack}`)) throw new DockerBusyError();
    const ins = await deps.docker.inspectContainer(raw.Id);
    const dependents = await dependentsOf(deps.docker, ins, n);
    if (dependents.length) throw new HasDependentsError(dependents);
    // After rolling back, the image is the backup one: it is updated to the original.
    const ref = ins.Config.Labels?.[ORIGINAL_IMAGE_LABEL] ?? ins.Config.Image;
    const run = startActivityRun(deps, { kind: 'update', target: `container:${n}`, userId: user.id, by: user.username });
    const details: Record<string, unknown> = { image: ref, oldImageId: ins.Image };
    try {
      const pullLabel = t('activity.step.pullNew');
      run.step(pullLabel);
      await dockerCall(() => deps.docker.pull(ref, (p) => run.updateStep(formatPullProgress(pullLabel, p))));
      run.step(t('activity.step.backupOld'));
      const ts = String(clock());
      const repo = backupRepo(n);
      await dockerCall(() => deps.docker.tagImage(ins.Image, repo, ts));
      const row = { container: n, imageRef: `${repo}:${ts}`, imageId: ins.Image, createdAt: clock() };
      const previous = deps.db.select().from(updateBackups).where(eq(updateBackups.container, n)).get();
      deps.db.insert(updateBackups).values(row).onConflictDoUpdate({ target: updateBackups.container, set: row }).run();

      const { leftover } = await recreate(deps, ins, n, ref, {}, run);
      // Only one previous version is kept per container: the previous backup's tag is redundant (now that the old container using it is gone).
      if (previous && previous.imageRef !== row.imageRef) await releaseBackupTag(deps, previous.imageRef, n);
      details.newImageId = (await deps.docker.inspectImage(ref))?.Id;
      run.step(t('activity.step.checkVersion'));
      // Refreshes the state (no network): if the local digest is already the published one, the notice disappears.
      await refreshImageAfterUpdate(deps, ref, clock()).catch(() => undefined);
      if (leftover) details.leftover = `${n}${OLD_SUFFIX}`;
      run.done();
      logAudit(deps.db, { userId: user.id, action: 'docker.update', target: `container:${n}`, details }, clock);
    } catch (e) {
      const explained = await explainPortConflict(deps.docker, (e as Error)?.message ?? '', n);
      run.fail(explained ?? activityError(e), details);
      logAudit(deps.db, { userId: user.id, action: 'docker.update', target: `container:${n}`, details: { ...details, error: explained ?? (e as Error).message, restoreErrors: (e as { restoreErrors?: string[] }).restoreErrors } }, clock);
      if (explained) throw new DockerConflictError(explained);
      throw e;
    }
  });
}

/** Error from an update or rollback, translated for the activity history. */
function activityError(e: unknown): string {
  if (e instanceof StuckNewError) return e.message;
  if (e instanceof LeftoverOldError) return t('activity.error.leftoverOld');
  if (e instanceof HasDependentsError) return t('activity.error.hasDependents');
  if (e instanceof DockerBusyError) return t('activity.error.busy');
  if (e instanceof SelfProtectedError) return t('activity.error.selfProtected');
  if (e instanceof ProtectedError) return t('activity.error.protected');
  if (e instanceof NoBackupError) return t('activity.error.noBackup');
  const m = (e as Error)?.message ?? '';
  if (/name (is )?already in use|Conflict/i.test(m)) return t('activity.error.nameInUse');
  if (/no such (image|container)/i.test(m)) return t('activity.error.dockerGone');
  return t('activity.error.docker');
}

export async function rollbackContainer(deps: Deps, user: User, name: string): Promise<void> {
  const { name: n } = await prepare(deps, name);
  const clock = deps.clock ?? Date.now;
  let backup = deps.db
    .select()
    .from(updateBackups)
    .where(
      or(
        eq(updateBackups.container, n),
        sql`lower(${updateBackups.container}) = lower(${n})`
      )
    )
    .get();

  if (!backup) {
    const baseSlug = n.replace(/[-_][0-9]+$/, '');
    if (baseSlug !== n) {
      backup = deps.db
        .select()
        .from(updateBackups)
        .where(
          or(
            eq(updateBackups.container, baseSlug),
            sql`lower(${updateBackups.container}) = lower(${baseSlug})`
          )
        )
        .get();
    }
  }

  if (!backup) {
    const repo = backupRepo(n);
    const allImages = await deps.docker.listImages().catch(() => []);
    const backupImg = allImages.find((img) =>
      (img.RepoTags ?? []).some((t) => t.startsWith(`${repo}:`) || t.includes(`vigiarr-backup/${n.toLowerCase()}`))
    );
    if (backupImg) {
      const tag = (backupImg.RepoTags ?? []).find((t) => t.startsWith(`${repo}:`) || t.includes(`vigiarr-backup/${n.toLowerCase()}`));
      if (tag) {
        backup = {
          container: n,
          imageRef: tag,
          imageId: backupImg.Id,
          createdAt: backupImg.Created ? backupImg.Created * 1000 : clock(),
        };
      }
    }
  }

  if (!backup || clock() - backup.createdAt > BACKUP_DAYS * 24 * 3600_000) throw new NoBackupError();
  await withLock(deps, n, async () => {
    const raw = await settleAndFind(deps, n);
    const stack = raw.Labels?.['com.docker.compose.project'];
    if (stack && deps.dockerLocks?.has(`project:${stack}`)) throw new DockerBusyError();
    const ins = await deps.docker.inspectContainer(raw.Id);
    const dependents = await dependentsOf(deps.docker, ins, n);
    if (dependents.length) throw new HasDependentsError(dependents);
    const original = ins.Config.Labels?.[ORIGINAL_IMAGE_LABEL] ?? ins.Config.Image;
    const run = startActivityRun(deps, { kind: 'rollback', target: `container:${n}`, userId: user.id, by: user.username });
    try {
      await recreate(deps, ins, n, backup.imageRef, { [ORIGINAL_IMAGE_LABEL]: original }, run, true);
      run.done();
      logAudit(deps.db, { userId: user.id, action: 'docker.rollback', target: `container:${n}`, details: { image: backup.imageRef } }, clock);
    } catch (e) {
      run.fail(activityError(e), { image: backup.imageRef });
      logAudit(deps.db, { userId: user.id, action: 'docker.rollback', target: `container:${n}`, details: { image: backup.imageRef, error: (e as Error).message } }, clock);
      throw e;
    }
  });
}
