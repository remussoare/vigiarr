import { t } from '../../i18n/index.js';
import { execFile } from 'node:child_process';
import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import type { AppDeps } from '../../app.js';
import type { User } from '../../users/repo.js';
import { projects, projectDeploys, projectDeployRuns } from '../../db/schema.js';
import { logAudit } from '../../audit/log.js';
import { DockerBusyError, isInternal, isSelfContainer } from '../docker/actions.js';
import { formatPullProgress } from '../docker/port.js';
import { explainPortConflict } from '../docker/port-conflict.js';
import { startActivityRun } from '../activity/store.js';
import { FsConflictError, FsInvalidError, FsNotFoundError, PROJECT_NAME, readTextFile, renameProjectDir, resolveProjectDir, writeTextFile } from './fs.js';
import { composeBuild, composeOp, effectiveConfig, validateCompose, ComposeError, type ComposeOp, type ComposeRunner } from './compose.js';
import { findUndefinedRefs, parseEnvVars } from './env.js';
import { stacksOf, summarizeProject } from './scanner.js';
import { linkage } from './linkage.js';
import { findProjectByIdOrName, setProjectDisplayName, syncDiscoveredProject } from './store.js';
import { syncManualDeployStatus } from './deploy-store.js';

const execFileAsync = promisify(execFile);

async function readLocalGitHead(dir: string): Promise<{ commitSha: string | null; commitMessage: string | null }> {
  if (!existsSync(join(dir, '.git'))) return { commitSha: null, commitMessage: null };
  try {
    const { stdout } = await execFileAsync('git', ['log', '-1', '--format=%H%n%s'], {
      cwd: dir,
      timeout: 3000,
      windowsHide: true,
    });
    const [sha, msg] = stdout.trim().split('\n');
    return { commitSha: sha?.trim() || null, commitMessage: msg?.trim() || null };
  } catch {
    return { commitSha: null, commitMessage: null };
  }
}


type Deps = Pick<AppDeps, 'db' | 'hub' | 'clock' | 'dockerLocks' | 'compose' | 'docker'> & { config: { stacksDir?: string } };

const lockKey = (name: string) => `project:${name}`;

function runnerOf(deps: Deps): ComposeRunner {
  if (!deps.compose) throw new Error('sin runner de compose');
  return deps.compose;
}

async function withLock<T>(deps: Deps, name: string, fn: () => Promise<T>): Promise<T> {
  const locks = deps.dockerLocks ?? new Set<string>();
  const key = lockKey(name);
  if (locks.has(key)) throw new DockerBusyError();
  locks.add(key);
  try {
    if (deps.docker) {
      const containers = await deps.docker.listContainers().catch(() => []);
      const busyMember = containers.some(
        (c) => c.Labels?.['com.docker.compose.project'] === name && locks.has((c.Names[0] ?? c.Id).replace(/^\//, '')),
      );
      if (busyMember) throw new DockerBusyError();
    }
    return await fn();
  } finally {
    locks.delete(key);
  }
}

export interface SaveItem {
  path: string;
  content: string;
  baseMtime?: number;
}

async function saveDirty(stacksDir: string, name: string, save: SaveItem[]): Promise<void> {
  for (const s of save) {
    try {
      writeTextFile(stacksDir, name, s.path, s.content, { baseMtime: s.baseMtime, mode: s.path === '.env' || s.path.endsWith('/.env') ? 0o600 : 0o644 });
    } catch (e) {
      if (e instanceof FsConflictError) throw new Error(t('server.project.fileConflict', { path: s.path }));
      throw e;
    }
  }
}

async function checkUndefinedEnv(stacksDir: string, name: string, composeFile: string): Promise<string[]> {
  try {
    const compose = readTextFile(stacksDir, name, composeFile);
    let envKeys = new Set<string>();
    try {
      const env = readTextFile(stacksDir, name, '.env');
      envKeys = new Set(parseEnvVars(env.content).map((v) => v.key));
    } catch {
      /* no .env: everything referenced is undefined */
    }
    return findUndefinedRefs(compose.content, envKeys);
  } catch {
    return [];
  }
}

export interface DeployOptions {
  save?: SaveItem[];
  pull?: boolean;
  recreate?: boolean;
}

function extractErrorDetails(e: unknown): { msg: string; logTail?: string } {
  if (e instanceof ComposeError) {
    const raw = e.output.trim();
    return {
      msg: e.message || raw.split('\n').filter(Boolean).pop() || t('server.project.composeFailed'),
      logTail: e.output,
    };
  }
  if (e instanceof Error) {
    const output = (e as any).output;
    return { msg: e.message, logTail: typeof output === 'string' ? output : undefined };
  }
  return { msg: t('server.project.unknownError') };
}

/**
 * Deploy runs everything: save → validate → pull (if requested) → build (if applicable) → up -d (--force-recreate if requested).
 * Stops at the first failure. Progress on `activity.now` (does not block the request).
 */
export async function deployProject(
  deps: Deps,
  user: { id: number; username: string },
  name: string,
  opts: DeployOptions = {},
): Promise<number> {
  const runner = runnerOf(deps);
  const handle = startActivityRun(deps, { kind: 'project_deploy', target: `project:${name}`, userId: user.id, by: user.username });
  const stacksDir = stacksOf(deps.config);
  void (async () => {
    try {
      await withLock(deps, name, async () => {
        const dir = resolveProjectDir(stacksDir, name);
        const composeFile = summarizeProject(stacksDir, name)?.composeFile ?? null;
        if (!composeFile) throw new Error(t('server.project.noComposeFile'));
        handle.step(t('activity.step.projectSaving'));
        if (opts.save?.length) await saveDirty(stacksDir, name, opts.save);
        handle.step(t('activity.step.projectValidating'));
        const v = await validateCompose(runner, dir, composeFile);
        if (!v.ok) {
          const firstErr = v.errors[0] ?? t('server.compose.invalidConfig');
          throw new ComposeError(firstErr, v.errors.join('\n'));
        }
        const undef = await checkUndefinedEnv(stacksDir, name, composeFile);
        const pullWithProgress = async (pullLabel: string, services: { name: string; image: string | null; build: boolean }[]) => {
          const pullable = services.filter((s) => s.image && !s.build);
          if (deps.docker && pullable.length > 0) {
            for (const svc of pullable) {
              const svcBase = `${pullLabel} · ${svc.name}`;
              let sawBytes = false;
              try {
                await deps.docker.pull(svc.image!, (p) => {
                  if (p.downloadedBytes > 0 || p.totalBytes > 0) sawBytes = true;
                  handle.updateStep(formatPullProgress(svcBase, p));
                });
                if (!sawBytes) handle.updateStep(`${svcBase} (0 MB · ya descargada)`);
              } catch {
                // Fallback to CLI compose pull (e.g. private registry credentials in ~/.docker/config.json)
                await composeOp(runner, dir, composeFile, 'pull', [svc.name], [], { baseLabel: svcBase, onUpdate: (l) => handle.updateStep(l) });
              }
            }
            return;
          }
          await composeOp(runner, dir, composeFile, 'pull', [], [], { baseLabel: pullLabel, onUpdate: (l) => handle.updateStep(l) });
        };

        let eff: Awaited<ReturnType<typeof effectiveConfig>> | null = null;
        if (opts.pull) {
          const pullLabel = t('activity.step.projectPull');
          handle.step(pullLabel);
          if (deps.docker) {
            eff = await effectiveConfig(runner, dir, composeFile);
            await pullWithProgress(pullLabel, eff.services);
          } else {
            await composeOp(runner, dir, composeFile, 'pull', [], [], { baseLabel: pullLabel, onUpdate: (l) => handle.updateStep(l) });
          }
        }
        const buildLabel = t('activity.step.projectBuilding');
        handle.step(buildLabel);
        eff ??= await effectiveConfig(runner, dir, composeFile);
        let built = false;
        if (eff.services.some((s) => s.build)) {
          const out = await composeBuild(runner, dir, composeFile, [], { baseLabel: buildLabel, onUpdate: (l) => handle.updateStep(l) });
          built = true;
          void out;
        }
        const upLabel = t(opts.recreate ? 'activity.step.projectRecreate' : 'activity.step.projectUp');
        handle.step(upLabel);
        const upExtra = opts.recreate ? ['--force-recreate'] : [];
        const out = await composeOp(runner, dir, composeFile, 'up', [], upExtra, { baseLabel: upLabel, onUpdate: (l) => handle.updateStep(l) });
        const gitHead = await readLocalGitHead(dir);
        syncManualDeployStatus(
          deps.db,
          name,
          {
            status: 'passed',
            by: user.username,
            commitSha: gitHead.commitSha,
            commitMessage: gitHead.commitMessage,
            log: out.slice(-2000),
          },
          (deps.clock ?? Date.now)(),
        );
        handle.done({ built, undefinedEnv: undef, pulled: Boolean(opts.pull), recreated: Boolean(opts.recreate), logTail: out.slice(-2000) });
        logAudit(deps.db, { userId: user.id, action: 'project.deploy', target: `project:${name}`, details: { built, undefinedEnv: undef, pull: Boolean(opts.pull), recreate: Boolean(opts.recreate) } });
      });
    } catch (e) {
      const { msg, logTail } = extractErrorDetails(e);
      const explained = await explainPortConflict(deps.docker, logTail || msg);
      // The technical message (and the output) stay only in `details`, which only the admin sees.
      handle.fail(explained ?? t('activity.project.deployFailed'), { error: explained ?? msg, ...(logTail ? { logTail } : {}) });
      logAudit(deps.db, { userId: user.id, action: 'project.deploy_failed', target: `project:${name}`, details: { error: explained ?? msg, logTail: logTail?.slice(-2000) } });
    }
  })();
  return handle.id;
}

/** Standalone build (only if the compose needs it; a notice is given otherwise). */
export async function buildProject(deps: Deps, user: { id: number; username: string }, name: string): Promise<number> {
  const runner = runnerOf(deps);
  const handle = startActivityRun(deps, { kind: 'project_build', target: `project:${name}`, userId: user.id, by: user.username });
  const stacksDir = stacksOf(deps.config);
  void (async () => {
    try {
      await withLock(deps, name, async () => {
        const dir = resolveProjectDir(stacksDir, name);
        const composeFile = summarizeProject(stacksDir, name)?.composeFile;
        if (!composeFile) throw new Error(t('server.project.noComposeFile'));
        handle.step(t('activity.step.projectValidating'));
        const v = await validateCompose(runner, dir, composeFile);
        if (!v.ok) {
          const firstErr = v.errors[0] ?? t('server.compose.invalidConfig');
          throw new ComposeError(firstErr, v.errors.join('\n'));
        }
        const buildLabel = t('activity.step.projectBuilding');
        handle.step(buildLabel);
        const eff = await effectiveConfig(runner, dir, composeFile);
        if (!eff.services.some((s) => s.build)) {
          handle.done({ built: false, note: t('activity.project.noBuildNeeded') });
        } else {
          const out = await composeBuild(runner, dir, composeFile, [], { baseLabel: buildLabel, onUpdate: (l) => handle.updateStep(l) });
          handle.done({ built: true, logTail: out.slice(-2000) });
        }
        logAudit(deps.db, { userId: user.id, action: 'project.build', target: `project:${name}` });
      });
    } catch (e) {
      const { msg, logTail } = extractErrorDetails(e);
      // The technical message (and the output) stay only in `details`, which only the admin sees.
      handle.fail(t('activity.project.buildFailed'), { error: msg, ...(logTail ? { logTail } : {}) });
      logAudit(deps.db, { userId: user.id, action: 'project.build_failed', target: `project:${name}`, details: { error: msg, logTail: logTail?.slice(-2000) } });
    }
  })();
  return handle.id;
}

/** Individual operation (up/stop/start/restart/pull). No `down`: volumes are never touched. */
export async function runProjectOperation(deps: Deps, user: { id: number; username: string }, name: string, op: ComposeOp): Promise<number> {
  const runner = runnerOf(deps);
  const handle = startActivityRun(deps, { kind: 'project_operation', target: `project:${name}`, userId: user.id, by: user.username });
  const stacksDir = stacksOf(deps.config);
  void (async () => {
    try {
      await withLock(deps, name, async () => {
        const dir = resolveProjectDir(stacksDir, name);
        const composeFile = summarizeProject(stacksDir, name)?.composeFile;
        if (!composeFile) throw new Error(t('server.project.noComposeFile'));
        const opLabel = t('activity.step.projectRun', { op });
        handle.step(opLabel);
        const out = await composeOp(runner, dir, composeFile, op, [], [], { baseLabel: opLabel, onUpdate: (l) => handle.updateStep(l) });
        if (op === 'up') {
          const gitHead = await readLocalGitHead(dir);
          syncManualDeployStatus(
            deps.db,
            name,
            {
              status: 'passed',
              by: user.username,
              commitSha: gitHead.commitSha,
              commitMessage: gitHead.commitMessage,
              log: out.slice(-2000),
            },
            (deps.clock ?? Date.now)(),
          );
        }
        handle.done({ op, logTail: out.slice(-2000) });
        logAudit(deps.db, { userId: user.id, action: `project.${op}`, target: `project:${name}` });
      });
    } catch (e) {
      const { msg, logTail } = extractErrorDetails(e);
      const explained = await explainPortConflict(deps.docker, logTail || msg);
      // The technical message (and the output) stay only in `details`, which only the admin sees.
      handle.fail(explained ?? t('activity.project.operationFailed'), { error: explained ?? msg, ...(logTail ? { logTail } : {}) });
      logAudit(deps.db, { userId: user.id, action: `project.${op}_failed`, target: `project:${name}`, details: { error: explained ?? msg, logTail: logTail?.slice(-2000) } });
    }
  })();
  return handle.id;
}

export interface DeleteProjectOptions {
  volumes?: boolean;
}

/**
 * Delete / Destroy project:
 * 1. Runs docker compose down (with --volumes if opts.volumes is true) to stop and remove the associated containers/networks/volumes.
 * 2. Recursively deletes the project folder in /opt/stacks/<name>.
 * 3. Records the project.delete audit entry.
 */
export async function deleteProject(
  deps: Deps,
  user: { id: number; username: string },
  name: string,
  opts: DeleteProjectOptions = {},
): Promise<{ ok: true; deleted: string; downOut?: string }> {
  const runner = runnerOf(deps);
  const stacksDir = stacksOf(deps.config);
  return await withLock(deps, name, async () => {
    const dir = resolveProjectDir(stacksDir, name);
    let downOut: string | undefined;
    try {
      const composeFile = summarizeProject(stacksDir, name)?.composeFile;
      if (composeFile) {
        const extraArgs = ['--remove-orphans', ...(opts.volumes ? ['--volumes'] : [])];
        downOut = await composeOp(runner, dir, composeFile, 'down', [], extraArgs);
      }
    } catch {
      // If compose down fails (e.g. corrupt compose.yaml), we still clean up containers and delete the folder
    }
    if (deps.docker) {
      try {
        const selfId = deps.docker.selfId();
        const remaining = (await deps.docker.listContainers()).filter(
          (c) => c.Labels?.['com.docker.compose.project'] === name && !isSelfContainer(c, selfId) && !isInternal(c),
        );
        for (const c of remaining) {
          await deps.docker.removeContainer(c.Id, { force: true, volumes: Boolean(opts.volumes) }).catch(() => undefined);
        }
      } catch {
        /* non-fatal */
      }
    }
    rmSync(dir, { recursive: true, force: true });
    logAudit(deps.db, {
      userId: user.id,
      action: 'project.delete',
      target: `project:${name}`,
      details: { volumes: Boolean(opts.volumes) },
    });
    return { ok: true, deleted: name, downOut };
  });
}

export class ProjectRunningError extends Error {
  constructor(message = 'project_running') {
    super(message);
    this.name = 'ProjectRunningError';
  }
}

export interface RenameProjectVisualResult {
  ok: true;
  id: string;
  name: string;
  displayName: string;
}

/**
 * Visual rename: only modifies metadata in Vigiarr (database).
 * Runs no Docker or Compose commands, stops no containers and does not alter the file system.
 */
export async function renameProjectVisual(
  deps: Deps,
  user: User,
  idOrName: string,
  newDisplayName: string,
): Promise<RenameProjectVisualResult> {
  const stacksDir = stacksOf(deps.config);
  const now = deps.clock ? deps.clock() : Date.now();

  let record = findProjectByIdOrName(deps.db, idOrName);
  if (!record) {
    const s = summarizeProject(stacksDir, idOrName);
    if (!s) {
      throw new FsNotFoundError('not_found');
    }
    record = syncDiscoveredProject(deps.db, stacksDir, s.name, s.composeFile, null, now);
  }

  const trimmed = typeof newDisplayName === 'string' ? newDisplayName.trim() : '';
  if (!trimmed || trimmed.length > 128) {
    throw new FsInvalidError('invalid_body');
  }

  const oldDisplayName = record.displayName;
  const updated = setProjectDisplayName(deps.db, record.id, trimmed, now);

  logAudit(
    deps.db,
    {
      userId: user.id,
      action: 'project.rename_visual',
      target: `project:${record.id}`,
      details: { id: record.id, name: record.name, from: oldDisplayName, to: trimmed },
    },
    deps.clock,
  );

  return { ok: true, id: record.id, name: record.name, displayName: updated.displayName };
}

export async function previewTechnicalRename(
  deps: Deps,
  idOrName: string,
  newDirectoryName: string,
): Promise<{ ok: boolean; warnings: string[]; error?: string }> {
  const stacksDir = stacksOf(deps.config);
  if (!PROJECT_NAME.test(newDirectoryName)) {
    throw new FsInvalidError('invalid_name');
  }
  const record = findProjectByIdOrName(deps.db, idOrName);
  const folder = record ? record.name : idOrName;
  const sourceDir = `${stacksDir}/${folder}`;
  if (!existsSync(sourceDir)) {
    throw new FsNotFoundError('not_found');
  }
  const targetDir = `${stacksDir}/${newDirectoryName}`;
  if (existsSync(targetDir)) {
    throw new FsConflictError('already_exists');
  }
  return { ok: true, warnings: [] };
}

export interface TechnicalRenameResult {
  ok: true;
  id: string;
  oldName: string;
  name: string;
  path: string;
  restarted: boolean;
}

/**
 * Full technical rename of a stack folder:
 * 1. Validates target name and absence of collisions (`previewTechnicalRename`).
 * 2. Stops the stack (`compose down`) if it was running.
 * 3. Atomically renames the folder on disk (`renameProjectDir`).
 * 4. Updates `projects` (`name`, `path`) and `project_deploys`/`project_deploy_runs` (`projectName`).
 * 5. Brings the stack back up (`compose up -d`) if it was running before.
 */
export async function executeTechnicalRename(
  deps: Deps,
  user: { id: number; username: string },
  idOrName: string,
  newFolderName: string,
): Promise<TechnicalRenameResult> {
  const cleanTarget = newFolderName.trim();
  await previewTechnicalRename(deps, idOrName, cleanTarget);
  const stacksDir = stacksOf(deps.config);
  const now = deps.clock ? deps.clock() : Date.now();

  let record = findProjectByIdOrName(deps.db, idOrName);
  const oldFolder = record ? record.name : idOrName;
  const summary = summarizeProject(stacksDir, oldFolder);
  if (!summary) throw new FsNotFoundError('not_found');
  if (!record) {
    record = syncDiscoveredProject(deps.db, stacksDir, summary.name, summary.composeFile, summary.composeProjectName ?? null, now);
  }

  return await withLock(deps, oldFolder, async () => {
    const oldDir = resolveProjectDir(stacksDir, oldFolder);
    const composeFile = summary.composeFile;
    const link = await linkage(deps, stacksDir, oldFolder, summary.mtime, {
      composeProjectName: record!.composeProjectName,
    });
    const wasRunning = link.running > 0;

    if (wasRunning && composeFile && deps.compose) {
      await composeOp(deps.compose, oldDir, composeFile, 'down');
    }

    const newDir = renameProjectDir(stacksDir, oldFolder, cleanTarget);

    deps.db.$client.transaction(() => {
      deps.db
        .update(projects)
        .set({
          name: cleanTarget,
          path: newDir,
          ...(record!.composeProjectName === oldFolder ? { composeProjectName: cleanTarget } : {}),
          updatedAt: now,
        })
        .where(eq(projects.id, record!.id))
        .run();

      deps.db
        .update(projectDeploys)
        .set({ projectName: cleanTarget, updatedAt: now })
        .where(eq(projectDeploys.projectId, record!.id))
        .run();

      deps.db
        .update(projectDeployRuns)
        .set({ projectName: cleanTarget })
        .where(eq(projectDeployRuns.projectId, record!.id))
        .run();
    })();

    if (wasRunning && composeFile && deps.compose) {
      await composeOp(deps.compose, newDir, composeFile, 'up');
    }

    logAudit(
      deps.db,
      {
        userId: user.id,
        action: 'project.rename_folder',
        target: `project:${record!.id}`,
        details: { from: oldFolder, to: cleanTarget, restarted: wasRunning },
      },
      deps.clock,
    );

    return {
      ok: true,
      id: record!.id,
      oldName: oldFolder,
      name: cleanTarget,
      path: newDir,
      restarted: wasRunning,
    };
  });
}


