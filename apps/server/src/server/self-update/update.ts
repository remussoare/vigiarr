import { t } from '../../i18n/index.js';
import type { AppDeps } from '../../app.js';
import type { User } from '../../users/repo.js';
import { logAudit } from '../../audit/log.js';
import { updateBackups } from '../../db/schema.js';
import { and, eq, gte } from 'drizzle-orm';
import { DockerBusyError, dockerCall, nameOf, NotFoundError, OLD_SUFFIX } from '../docker/actions.js';
import { isSelfContainer } from '../docker/model.js';
import { BACKUP_DAYS, cloneOptions, NoBackupError } from '../docker/update-run.js';
import { getUpdateFor } from '../docker/updates.js';
import { activityRuns } from '../../db/schema.js';
import { startActivityRun } from '../activity/store.js';
import { formatPullProgress, type DockerPort } from '../docker/port.js';
import type { SwapSpec } from './swap.js';

type Deps = Pick<AppDeps, 'db' | 'hub' | 'clock'> & { docker: DockerPort };

/** An update in progress for under 10 min blocks another (the panel dies midway through the swap). */
const BUSY_MS = 10 * 60_000;
const HELPER_HEALTH_TIMEOUT_MS = 120_000;

function busySince(deps: Pick<AppDeps, 'db'>, target: string, now: number): boolean {
  return !!deps.db
    .select()
    .from(activityRuns)
    .where(and(eq(activityRuns.target, target), eq(activityRuns.status, 'running'), gte(activityRuns.startedAt, now - BUSY_MS)))
    .get();
}

function activityError(e: unknown): string {
  if (e instanceof NoBackupError) return t('activity.error.noBackup');
  if (e instanceof NotFoundError) return t('activity.error.imageOrContainerNotFound');
  return t('activity.error.docker');
}

/**
 * Updates or reverts Vigiarr by launching an ephemeral helper container that does the
 * swap (the panel dies when it stops itself). Returns quickly: the result is
 * confirmed by polling /api/health and recorded in the activity at startup.
 * The old one is kept stopped; the next update deletes it at start.
 */
export async function launchSelfUpdate(deps: Deps, user: User, kind: 'update' | 'rollback'): Promise<void> {
  const clock = deps.clock ?? Date.now;
  const now = clock();
  const list = await deps.docker.listContainers().catch(() => []);
  const raw = list.find((c) => isSelfContainer(c, deps.docker.selfId()));
  if (!raw) throw new NotFoundError();
  const n = nameOf(raw);
  if (busySince(deps, `container:${n}`, now)) throw new DockerBusyError();
  const ins = await deps.docker.inspectContainer(raw.Id).catch(() => null);
  if (!ins) throw new NotFoundError();

  // Image to deploy and expected digest (to verify at startup).
  // Rollback uses the updateBackups row (previous digest); the update writes it now:
  // a single row per container that serves both to roll back and to protect the image from cleanup.
  let image: string;
  let newImageId: string;
  let expectedDigest: string | null;
  if (kind === 'update') {
    image = ins.Config.Image;
    expectedDigest = getUpdateFor(deps.db, image)?.remoteDigest ?? null;
    const row = { container: n, imageRef: ins.Image, imageId: ins.Image, createdAt: now };
    deps.db.insert(updateBackups).values(row).onConflictDoUpdate({ target: updateBackups.container, set: row }).run();
    newImageId = '';
  } else {
    const backup = deps.db.select().from(updateBackups).where(eq(updateBackups.container, n)).get();
    if (!backup || now - backup.createdAt > BACKUP_DAYS * 24 * 3600_000) throw new NoBackupError();
    const info = await deps.docker.inspectImage(backup.imageRef).catch(() => null);
    if (!info) throw new NoBackupError();
    image = backup.imageRef;
    newImageId = info.Id;
    expectedDigest = backup.imageId;
  }

  const run = startActivityRun(deps, {
    kind,
    target: `container:${n}`,
    userId: user.id,
    by: user.username,
    details: { expectedDigest, fromDigest: ins.Image },
  });
  try {
    // Leftover from a previous successful update: deleted now (the old one stays stopped until then).
    const leftover = list.find((c) => nameOf(c) === `${n}${OLD_SUFFIX}`);
    if (leftover) {
      run.step(t('activity.step.removePreviousLeftover'));
      await dockerCall(() => deps.docker.removeContainer(leftover.Id, { force: true }));
    }
    if (kind === 'update') {
      const pullLabel = t('activity.step.pullNew');
      run.step(pullLabel);
      await dockerCall(() => deps.docker.pull(image, (p) => run.updateStep(formatPullProgress(pullLabel, p))));
      const pulled = await deps.docker.inspectImage(image).catch(() => null);
      if (!pulled) throw new NotFoundError();
      newImageId = pulled.Id;
    }
    const oldImage = (await deps.docker.inspectImage(ins.Image))?.Config ?? null;
    const { create, extraNetworks } = cloneOptions(ins, n, image, oldImage, newImageId);
    const helperName = `vigiarr-update-${now}`;
    const spec: SwapSpec = { oldId: ins.Id, oldName: n, oldSuffix: OLD_SUFFIX, image, create, extraNetworks, helperName, healthTimeoutMs: HELPER_HEALTH_TIMEOUT_MS };
    run.step(t('activity.step.launchHelper'));
    const helperId = await deps.docker.createContainer({
      Image: newImageId,
      Entrypoint: ['node', 'apps/server/dist/server/self-update/swap-run.js'],
      Env: [`VIGIARR_SWAP_SPEC=${JSON.stringify(spec)}`],
      HostConfig: { Binds: ['/var/run/docker.sock:/var/run/docker.sock'], NetworkMode: 'none', RestartPolicy: { Name: 'no' } },
      Labels: { 'vigiarr.task': 'true' },
      name: helperName,
    });
    await deps.docker.start(helperId).catch(async () => {
      await deps.docker.removeContainer(helperId, { force: true, volumes: true }).catch(() => undefined);
      throw new Error('no arranca el ayudante');
    });
    run.step(t('activity.step.waitNewPanel'));
    logAudit(deps.db, { userId: user.id, action: kind === 'update' ? 'docker.self_update' : 'docker.self_rollback', target: `container:${n}`, details: { via: 'helper' } }, clock);
  } catch (e) {
    run.fail(activityError(e), { expectedDigest, fromDigest: ins.Image });
    throw e;
  }
}
