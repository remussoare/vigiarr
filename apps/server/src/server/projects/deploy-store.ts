import { randomBytes } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { projectDeploys, projectDeployRuns } from '../../db/schema.js';
import { decryptSecret, encryptSecret } from '../../crypto/secrets.js';

export type DeployStrategy = 'git_compose' | 'registry_image';
export type DeployPollMode = 'off' | 'watch' | 'scheduled';
export type DeployTrigger = 'manual' | 'webhook' | 'watch' | 'scheduled';
export type DeployRunStatus = 'running' | 'passed' | 'failed';

export interface ProjectDeployConfig {
  projectId: string;
  projectName: string;
  repoUrl: string;
  branch: string;
  strategy: DeployStrategy;
  hasToken: boolean;
  registryUser: string | null;
  webhookEnabled: boolean;
  webhookSecret: string;
  pollMode: DeployPollMode;
  pollMinutes: number | null;
  pollHours: number | null;
  buildOnDeploy: boolean;
  lastCommit: string | null;
  lastCommitMessage: string | null;
  lastCheckedAt: number | null;
  lastDeployedAt: number | null;
  lastStatus: DeployRunStatus | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectDeployConfigWithSecrets extends ProjectDeployConfig {
  token: string | null;
}

export interface ProjectDeployRun {
  id: number;
  projectId: string;
  projectName: string;
  trigger: DeployTrigger;
  by: string | null;
  commitSha: string | null;
  commitMessage: string | null;
  status: DeployRunStatus;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  log: string | null;
}

export interface UpsertDeployConfigInput {
  projectId: string;
  projectName: string;
  repoUrl: string;
  branch?: string;
  strategy?: DeployStrategy;
  /** undefined = keep existing token; null or '' = clear token; string = replace token. */
  token?: string | null;
  registryUser?: string | null;
  webhookEnabled?: boolean;
  pollMode?: DeployPollMode;
  pollMinutes?: number | null;
  pollHours?: number | null;
  buildOnDeploy?: boolean;
}

const MAX_RUNS_PER_PROJECT = 30;
const MAX_LOG_CHARS = 16_000;

function newWebhookSecret(): string {
  return randomBytes(32).toString('hex');
}

function toConfig(
  row: typeof projectDeploys.$inferSelect,
  key: Buffer,
): ProjectDeployConfigWithSecrets {
  let webhookSecret = '';
  try {
    webhookSecret = decryptSecret(row.webhookSecretEnc, key);
  } catch {
    webhookSecret = '';
  }
  let token: string | null = null;
  if (row.tokenEnc) {
    try {
      token = decryptSecret(row.tokenEnc, key);
    } catch {
      token = null;
    }
  }
  return {
    projectId: row.projectId,
    projectName: row.projectName,
    repoUrl: row.repoUrl,
    branch: row.branch,
    strategy: row.strategy,
    hasToken: !!row.tokenEnc,
    token,
    registryUser: row.registryUser ?? null,
    webhookEnabled: row.webhookEnabled,
    webhookSecret,
    pollMode: row.pollMode,
    pollMinutes: row.pollMinutes ?? null,
    pollHours: row.pollHours ?? null,
    buildOnDeploy: row.buildOnDeploy,
    lastCommit: row.lastCommit ?? null,
    lastCommitMessage: row.lastCommitMessage ?? null,
    lastCheckedAt: row.lastCheckedAt ?? null,
    lastDeployedAt: row.lastDeployedAt ?? null,
    lastStatus: row.lastStatus ?? null,
    lastError: row.lastError ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toPublicDeployConfig(c: ProjectDeployConfigWithSecrets): ProjectDeployConfig {
  const { token: _t, ...pub } = c;
  return pub;
}

export function getDeployConfig(
  db: Db,
  key: Buffer,
  projectIdOrName: string,
): ProjectDeployConfigWithSecrets | null {
  const byId = db.select().from(projectDeploys).where(eq(projectDeploys.projectId, projectIdOrName)).get();
  if (byId) return toConfig(byId, key);
  const byName = db.select().from(projectDeploys).where(eq(projectDeploys.projectName, projectIdOrName)).get();
  return byName ? toConfig(byName, key) : null;
}

export function listDeployConfigs(db: Db, key: Buffer): ProjectDeployConfigWithSecrets[] {
  return db.select().from(projectDeploys).all().map((r) => toConfig(r, key));
}

export function upsertDeployConfig(
  db: Db,
  key: Buffer,
  input: UpsertDeployConfigInput,
  now: number = Date.now(),
): ProjectDeployConfigWithSecrets {
  const existing = db.select().from(projectDeploys).where(eq(projectDeploys.projectId, input.projectId)).get();
  const branch = (input.branch ?? existing?.branch ?? 'main').trim() || 'main';
  const strategy = input.strategy ?? existing?.strategy ?? 'git_compose';
  const webhookEnabled = input.webhookEnabled ?? existing?.webhookEnabled ?? false;
  const pollMode = input.pollMode ?? existing?.pollMode ?? 'off';
  const pollMinutes = input.pollMinutes !== undefined ? input.pollMinutes : (existing?.pollMinutes ?? null);
  const pollHours = input.pollHours !== undefined ? input.pollHours : (existing?.pollHours ?? null);
  const buildOnDeploy = input.buildOnDeploy ?? existing?.buildOnDeploy ?? true;
  const registryUser = input.registryUser !== undefined ? (input.registryUser?.trim() || null) : (existing?.registryUser ?? null);

  let tokenEnc = existing?.tokenEnc ?? null;
  if (input.token !== undefined) {
    tokenEnc = input.token && input.token.trim() ? encryptSecret(input.token.trim(), key) : null;
  } else if (existing?.repoUrl && input.repoUrl.trim() !== existing.repoUrl) {
    // Prevent stored PAT exfiltration when changing the remote repository host/origin.
    try {
      if (new URL(input.repoUrl.trim()).origin !== new URL(existing.repoUrl).origin) {
        tokenEnc = null;
      }
    } catch {
      tokenEnc = null;
    }
  }

  if (existing) {
    db.update(projectDeploys)
      .set({
        projectName: input.projectName,
        repoUrl: input.repoUrl.trim(),
        branch,
        strategy,
        tokenEnc,
        registryUser,
        webhookEnabled,
        pollMode,
        pollMinutes,
        pollHours,
        buildOnDeploy,
        updatedAt: now,
      })
      .where(eq(projectDeploys.projectId, existing.projectId))
      .run();
  } else {
    db.insert(projectDeploys)
      .values({
        projectId: input.projectId,
        projectName: input.projectName,
        repoUrl: input.repoUrl.trim(),
        branch,
        strategy,
        tokenEnc,
        registryUser,
        webhookEnabled,
        webhookSecretEnc: encryptSecret(newWebhookSecret(), key),
        pollMode,
        pollMinutes,
        pollHours,
        buildOnDeploy,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
  return getDeployConfig(db, key, input.projectId)!;
}

export function regenerateWebhookSecret(
  db: Db,
  key: Buffer,
  projectId: string,
  now: number = Date.now(),
): ProjectDeployConfigWithSecrets | null {
  const existing = db.select().from(projectDeploys).where(eq(projectDeploys.projectId, projectId)).get();
  if (!existing) return null;
  db.update(projectDeploys)
    .set({ webhookSecretEnc: encryptSecret(newWebhookSecret(), key), updatedAt: now })
    .where(eq(projectDeploys.projectId, projectId))
    .run();
  return getDeployConfig(db, key, projectId);
}

export function deleteDeployConfig(db: Db, projectId: string): void {
  db.delete(projectDeploys).where(eq(projectDeploys.projectId, projectId)).run();
  db.delete(projectDeployRuns).where(eq(projectDeployRuns.projectId, projectId)).run();
}

export function touchDeployChecked(db: Db, projectId: string, now: number = Date.now()): void {
  db.update(projectDeploys)
    .set({ lastCheckedAt: now })
    .where(eq(projectDeploys.projectId, projectId))
    .run();
}

export function startDeployRun(
  db: Db,
  input: {
    projectId: string;
    projectName: string;
    trigger: DeployTrigger;
    by: string | null;
    commitSha?: string | null;
    commitMessage?: string | null;
  },
  now: number = Date.now(),
): number {
  const res = db
    .insert(projectDeployRuns)
    .values({
      projectId: input.projectId,
      projectName: input.projectName,
      trigger: input.trigger,
      by: input.by,
      commitSha: input.commitSha ?? null,
      commitMessage: input.commitMessage ?? null,
      status: 'running',
      startedAt: now,
    })
    .returning({ id: projectDeployRuns.id })
    .get();

  db.update(projectDeploys)
    .set({ lastStatus: 'running', lastError: null, updatedAt: now })
    .where(eq(projectDeploys.projectId, input.projectId))
    .run();

  return res.id;
}

/** Recovers any deploy/run left stuck in `running` after an unexpected server restart or crash. */
export function resetStaleRunningDeploys(db: Db, now: number = Date.now()): void {
  db.update(projectDeployRuns)
    .set({ status: 'failed', finishedAt: now, error: 'server_restarted' })
    .where(eq(projectDeployRuns.status, 'running'))
    .run();
  db.update(projectDeploys)
    .set({ lastStatus: 'failed', lastError: 'server_restarted', updatedAt: now })
    .where(eq(projectDeploys.lastStatus, 'running'))
    .run();
}

export function finishDeployRun(
  db: Db,
  runId: number,
  projectId: string,
  result: {
    status: 'passed' | 'failed';
    commitSha?: string | null;
    commitMessage?: string | null;
    error?: string | null;
    log?: string | null;
  },
  now: number = Date.now(),
): void {
  const trimmedLog = result.log
    ? result.log.length > MAX_LOG_CHARS
      ? result.log.slice(-MAX_LOG_CHARS)
      : result.log
    : null;

  db.update(projectDeployRuns)
    .set({
      status: result.status,
      finishedAt: now,
      commitSha: result.commitSha ?? undefined,
      commitMessage: result.commitMessage ?? undefined,
      error: result.error ?? null,
      log: trimmedLog,
    })
    .where(eq(projectDeployRuns.id, runId))
    .run();

  const patch: Partial<typeof projectDeploys.$inferInsert> = {
    lastStatus: result.status,
    lastError: result.error ?? null,
    lastCheckedAt: now,
    updatedAt: now,
  };
  if (result.status === 'passed') {
    patch.lastDeployedAt = now;
    if (result.commitSha) patch.lastCommit = result.commitSha;
    if (result.commitMessage !== undefined) patch.lastCommitMessage = result.commitMessage;
  }
  db.update(projectDeploys).set(patch).where(eq(projectDeploys.projectId, projectId)).run();

  // Keep only the latest MAX_RUNS_PER_PROJECT runs
  const runs = db
    .select({ id: projectDeployRuns.id })
    .from(projectDeployRuns)
    .where(eq(projectDeployRuns.projectId, projectId))
    .orderBy(desc(projectDeployRuns.startedAt), desc(projectDeployRuns.id))
    .all();
  for (const old of runs.slice(MAX_RUNS_PER_PROJECT)) {
    db.delete(projectDeployRuns).where(eq(projectDeployRuns.id, old.id)).run();
  }
}

export function listDeployRuns(db: Db, projectId: string, limit = 20): ProjectDeployRun[] {
  return db
    .select()
    .from(projectDeployRuns)
    .where(eq(projectDeployRuns.projectId, projectId))
    .orderBy(desc(projectDeployRuns.startedAt), desc(projectDeployRuns.id))
    .limit(limit)
    .all() as ProjectDeployRun[];
}

export function listRecentDeployRuns(db: Db, limit = 40): ProjectDeployRun[] {
  return db
    .select()
    .from(projectDeployRuns)
    .orderBy(desc(projectDeployRuns.startedAt), desc(projectDeployRuns.id))
    .limit(limit)
    .all() as ProjectDeployRun[];
}

/**
 * Synchronizes a project's CI/CD deploy status when the admin deploys or brings up the project
 * directly from Projects (so a previous failed auto-deploy error clears immediately and the
 * current local Git commit is recorded without having to re-run from Deploys).
 */
export function syncManualDeployStatus(
  db: Db,
  projectName: string,
  result: {
    status: 'passed' | 'failed';
    by: string | null;
    commitSha?: string | null;
    commitMessage?: string | null;
    error?: string | null;
    log?: string | null;
  },
  now: number = Date.now(),
): boolean {
  const cfg = db.select().from(projectDeploys).where(eq(projectDeploys.projectName, projectName)).get();
  if (!cfg) return false;
  const runId = startDeployRun(
    db,
    {
      projectId: cfg.projectId,
      projectName: cfg.projectName,
      trigger: 'manual',
      by: result.by,
      commitSha: result.commitSha ?? cfg.lastCommit ?? null,
      commitMessage: result.commitMessage ?? cfg.lastCommitMessage ?? null,
    },
    now,
  );
  finishDeployRun(
    db,
    runId,
    cfg.projectId,
    {
      status: result.status,
      commitSha: result.commitSha ?? cfg.lastCommit ?? null,
      commitMessage: result.commitMessage ?? cfg.lastCommitMessage ?? null,
      error: result.error ?? null,
      log: result.log ?? null,
    },
    now,
  );
  return true;
}
