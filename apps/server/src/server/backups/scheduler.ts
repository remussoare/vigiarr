import { eq } from 'drizzle-orm';
import type { AppDeps } from '../../app.js';
import { backupRuns, backupTargets } from '../../db/schema.js';
import { startActivityRun } from '../activity/store.js';
import { t } from '../../i18n/index.js';
import { createBackupArchive } from './archive.js';
import { deliverBackup } from './destinations.js';
import { getBackupRun, getBackupTargetWithSecrets, listBackupTargetStates } from './store.js';
import type { BackupRunView } from './types.js';

export class BackupNotFoundError extends Error {}
export class BackupBusyError extends Error {}

const runningTargets = new Set<string>();

/**
 * Runs a configured backup target end-to-end (SQLite hot copy + stacks + volumes + optional AES-256-GCM + delivery),
 * recording live steps in `activity_runs` and updating `backup_runs` & `backup_targets`.
 */
export async function runBackupTarget(
  deps: AppDeps,
  targetId: string,
  user?: { id: number; username: string } | null,
): Promise<BackupRunView> {
  const target = getBackupTargetWithSecrets(deps.db, deps.config.secretKey, targetId);
  if (!target) throw new BackupNotFoundError('not_found');
  if (runningTargets.has(targetId)) throw new BackupBusyError('busy');

  runningTargets.add(targetId);
  const clock = deps.clock ?? Date.now;
  const startedAt = clock();

  const runId = deps.db
    .insert(backupRuns)
    .values({
      targetId: target.id,
      targetName: target.name,
      status: 'running',
      filename: null,
      sizeBytes: null,
      encrypted: target.encryptArchive,
      startedAt,
      finishedAt: null,
      error: null,
    })
    .returning({ id: backupRuns.id })
    .get().id;

  const activity = startActivityRun(deps, {
    kind: 'backup',
    target: `backup:${target.name}`,
    userId: user?.id ?? null,
    by: user?.username ?? null,
    details: { targetId: target.id, kind: target.kind },
  });

  try {
    const archive = await createBackupArchive(deps, {
      includeDb: target.includeDb,
      includeStacks: target.includeStacks,
      volumes: target.volumes,
      encryptArchive: target.encryptArchive,
      backupPassword: target.config.backupPassword,
      onStep(step) {
        if (step === 'db') activity.step(t('activity.step.backupDb'));
        else if (step === 'stacks') activity.step(t('activity.step.backupStacks'));
        else if (step === 'volumes') activity.step(t('activity.step.backupVolumes'));
        else if (step === 'encrypt') activity.step(t('activity.step.backupEncrypt'));
      },
    });

    activity.step(t('activity.step.backupUpload'));
    await deliverBackup(
      target.kind,
      target.config,
      archive.filename,
      archive.buffer,
      target.retentionCount,
      deps.backupFetch ?? fetch,
    );

    const finishedAt = clock();
    deps.db
      .update(backupRuns)
      .set({
        status: 'passed',
        filename: archive.filename,
        sizeBytes: archive.sizeBytes,
        encrypted: archive.encrypted,
        finishedAt,
        error: null,
      })
      .where(eq(backupRuns.id, runId))
      .run();

    deps.db
      .update(backupTargets)
      .set({
        lastRunAt: finishedAt,
        lastStatus: 'ok',
        lastError: null,
      })
      .where(eq(backupTargets.id, target.id))
      .run();

    activity.done({ filename: archive.filename, sizeBytes: archive.sizeBytes });
    deps.alertsRealtime?.trigger(true);
    return getBackupRun(deps.db, runId)!;
  } catch (err) {
    const finishedAt = clock();
    const message = (err as Error)?.message || 'backup_failed';
    deps.db
      .update(backupRuns)
      .set({
        status: 'failed',
        finishedAt,
        error: message,
      })
      .where(eq(backupRuns.id, runId))
      .run();

    deps.db
      .update(backupTargets)
      .set({
        lastRunAt: finishedAt,
        lastStatus: 'error',
        lastError: message,
      })
      .where(eq(backupTargets.id, target.id))
      .run();

    activity.fail(message);
    deps.alertsRealtime?.trigger(true);
    return getBackupRun(deps.db, runId)!;
  } finally {
    runningTargets.delete(targetId);
  }
}

/** Checks all enabled scheduled backup targets and executes any whose interval has elapsed. */
export async function tickScheduledBackups(deps: AppDeps): Promise<number> {
  const now = (deps.clock ?? Date.now)();
  const targets = listBackupTargetStates(deps.db);
  let ran = 0;

  for (const target of targets) {
    if (!target.enabled) continue;
    if (!target.scheduleHours || target.scheduleHours <= 0) continue;
    if (runningTargets.has(target.id)) continue;

    const intervalMs = target.scheduleHours * 3600_000;
    const due = target.lastRunAt == null || now - target.lastRunAt >= intervalMs;
    if (!due) continue;

    try {
      await runBackupTarget(deps, target.id, null);
      ran++;
    } catch {
      /* errors are persisted on backup_runs and backup_targets */
    }
  }

  return ran;
}
