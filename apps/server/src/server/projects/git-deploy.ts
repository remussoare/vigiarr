import { createHmac, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { AppDeps } from '../../app.js';
import { getNotificationSettings } from '../../notifications/store.js';
import { sendTelegram } from '../../notifications/telegram.js';
import { sendNtfy } from '../../notifications/ntfy.js';
import { startActivityRun } from '../activity/store.js';
import { composeOp, effectiveConfig, sanitizeOutput, validateCompose, ComposeError } from './compose.js';
import { t } from '../../i18n/index.js';
import { refreshImageAfterUpdate, checkImageNow, resolveContainerImageRef } from '../docker/updates.js';
import { explainPortConflict } from '../docker/port-conflict.js';
import { resolveProjectDir, PROJECT_NAME } from './fs.js';
import { syncDiscoveredProject, findProjectByIdOrName } from './store.js';
import {
  finishDeployRun,
  getDeployConfig,
  listDeployConfigs,
  resetStaleRunningDeploys,
  startDeployRun,
  touchDeployChecked,
  upsertDeployConfig,
  type DeployTrigger,
  type ProjectDeployConfigWithSecrets,
} from './deploy-store.js';
import { getSettings } from '../../settings/store.js';

const execFileAsync = promisify(execFile);

export const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

export interface GitPort {
  lsRemoteHead(repoUrl: string, branch: string, token?: string | null, user?: string | null): Promise<string | null>;
  syncRepo(dir: string, repoUrl: string, branch: string, token?: string | null, user?: string | null): Promise<{ commitSha: string; commitMessage: string; log: string }>;
  checkoutCommit?(dir: string, commitSha: string, repoUrl?: string | null, token?: string | null, user?: string | null): Promise<{ commitSha: string; commitMessage: string; log: string }>;
  dockerLogin?(registryHost: string, user: string, token: string): Promise<void>;
}

export function buildAuthEnv(repoUrl: string, token?: string | null, user?: string | null): Record<string, string> {
  if (!token?.trim()) return {};
  let parsed: URL;
  try {
    parsed = new URL(repoUrl);
  } catch {
    return {};
  }
  const origin = parsed.origin;
  let inferredUser = '';
  if (!user?.trim()) {
    const segs = parsed.pathname.split('/').filter(Boolean);
    if (segs.length >= 2) {
      const candidate = decodeURIComponent(segs[0]).trim();
      if (candidate && /^[a-zA-Z0-9._@-]+$/.test(candidate)) {
        inferredUser = candidate;
      }
    }
  }
  const u = user?.trim() || inferredUser || 'git';
  const b64 = Buffer.from(`${u}:${token.trim()}`, 'utf8').toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${origin}/.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${b64}`,
  };
}

async function runGit(args: string[], opts: { cwd?: string; timeoutMs?: number; extraEnv?: Record<string, string> } = {}): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd: opts.cwd,
      timeout: opts.timeoutMs ?? 120_000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.extraEnv ?? {}) },
    });
    return sanitizeOutput([stdout, stderr].filter(Boolean).join('\n').trim());
  } catch (e) {
    const err = e as Error & { stdout?: string; stderr?: string };
    const raw = [err.stderr, err.stdout, err.message].filter(Boolean).join('\n').trim();
    throw new Error(sanitizeOutput(raw));
  }
}

export function createRealGitPort(): GitPort {
  return {
    async lsRemoteHead(repoUrl, branch, token, user) {
      const extraEnv = buildAuthEnv(repoUrl, token, user);
      const out = await runGit(['ls-remote', '--heads', '--', repoUrl, branch], { timeoutMs: 25_000, extraEnv });
      const first = out.split('\n').map((l) => l.trim()).find(Boolean);
      if (!first) return null;
      const sha = first.split(/\s+/)[0];
      return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : null;
    },

    async syncRepo(dir, repoUrl, branch, token, user) {
      mkdirSync(dir, { recursive: true });
      const envPath = join(dir, '.env');
      const savedEnv = existsSync(envPath) ? readFileSync(envPath) : null;
      const extraEnv = buildAuthEnv(repoUrl, token, user);
      const logs: string[] = [];

      try {
        if (!existsSync(join(dir, '.git'))) {
          logs.push(await runGit(['init'], { cwd: dir }));
        }
        logs.push(await runGit(['fetch', '--depth', '1', '--', repoUrl, branch], { cwd: dir, extraEnv }));
        logs.push(await runGit(['checkout', '-B', branch, 'FETCH_HEAD'], { cwd: dir }));
        logs.push(await runGit(['reset', '--hard', 'FETCH_HEAD'], { cwd: dir }));

        const commitSha = (await runGit(['rev-parse', 'HEAD'], { cwd: dir })).split('\n')[0]?.trim() ?? '';
        const commitMessage = (await runGit(['log', '-1', '--format=%s'], { cwd: dir })).split('\n')[0]?.trim() ?? '';
        return { commitSha, commitMessage, log: logs.filter(Boolean).join('\n') };
      } finally {
        // Never lose local .env secrets, and never follow a symlink .env introduced by the remote repo.
        if (savedEnv !== null) {
          rmSync(envPath, { force: true });
          writeFileSync(envPath, savedEnv, { mode: 0o600, flag: 'wx' });
        }
      }
    },

    async checkoutCommit(dir, commitSha, repoUrl, token, user) {
      if (!COMMIT_SHA_RE.test(commitSha)) throw new Error('invalid_commit_sha');
      const envPath = join(dir, '.env');
      const savedEnv = existsSync(envPath) ? readFileSync(envPath) : null;
      const extraEnv = repoUrl ? buildAuthEnv(repoUrl, token, user) : {};
      const logs: string[] = [];

      try {
        let hasCommit = true;
        try {
          await runGit(['cat-file', '-e', `${commitSha}^{commit}`], { cwd: dir });
        } catch {
          hasCommit = false;
        }
        if (!hasCommit && repoUrl) {
          try {
            logs.push(await runGit(['fetch', '--depth', '1', '--', repoUrl, commitSha], { cwd: dir, extraEnv }));
          } catch {
            logs.push(await runGit(['fetch', '--unshallow', '--', repoUrl], { cwd: dir, extraEnv }).catch(() => runGit(['fetch', '--', repoUrl], { cwd: dir, extraEnv })));
          }
        }
        logs.push(await runGit(['checkout', '--detach', commitSha], { cwd: dir }));
        logs.push(await runGit(['reset', '--hard', commitSha], { cwd: dir }));
        const resolvedSha = (await runGit(['rev-parse', 'HEAD'], { cwd: dir })).split('\n')[0]?.trim() || commitSha;
        const commitMessage = (await runGit(['log', '-1', '--format=%s'], { cwd: dir })).split('\n')[0]?.trim() ?? '';
        return { commitSha: resolvedSha, commitMessage, log: logs.filter(Boolean).join('\n') };
      } finally {
        // Preserve local .env safely without following symlinks
        if (savedEnv !== null) {
          rmSync(envPath, { force: true });
          writeFileSync(envPath, savedEnv, { mode: 0o600, flag: 'wx' });
        }
      }
    },

    async dockerLogin(registryHost, user, token) {
      await new Promise<void>((resolve, reject) => {
        const child = execFile(
          'docker',
          ['login', registryHost, '-u', user, '--password-stdin'],
          { timeout: 25_000 },
          (err, _stdout, stderr) => {
            if (err) reject(new Error(stderr?.trim() || err.message));
            else resolve();
          },
        );
        child.stdin?.end(`${token}\n`);
      });
    },
  };
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export interface WebhookVerifyResult {
  ok: boolean;
  provider?: 'forgejo' | 'github' | 'gitlab' | 'bearer';
  ignored?: boolean;
  reason?: string;
  commitSha?: string | null;
  commitMessage?: string | null;
}

/**
 * Universal webhook signature & branch verifier:
 * - Forgejo / Gitea: X-Forgejo-Signature / X-Gitea-Signature (hex HMAC-SHA256)
 * - GitHub: X-Hub-Signature-256 (sha256=<hex HMAC-SHA256>)
 * - GitLab: X-Gitlab-Token (constant-time match)
 * - Generic CI / curl: Authorization: Bearer <secret>
 */
export function verifyWebhookRequest(
  headers: Record<string, string | string[] | undefined>,
  rawBody: string,
  secret: string,
  expectedBranch: string,
): WebhookVerifyResult {
  if (!secret) return { ok: false, reason: 'no_secret' };

  const h = (name: string): string | undefined => {
    const v = headers[name.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  };

  const hmacHex = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  let provider: WebhookVerifyResult['provider'];

  const forgejoSig = h('x-forgejo-signature') ?? h('x-gitea-signature');
  const githubSig = h('x-hub-signature-256');
  const gitlabTok = h('x-gitlab-token');
  const authHeader = h('authorization');

  if (forgejoSig) {
    const clean = forgejoSig.trim().replace(/^sha256=/i, '');
    if (!safeEqual(clean.toLowerCase(), hmacHex)) return { ok: false, reason: 'invalid_signature' };
    provider = 'forgejo';
  } else if (githubSig) {
    const clean = githubSig.trim();
    if (!safeEqual(clean.toLowerCase(), `sha256=${hmacHex}`)) return { ok: false, reason: 'invalid_signature' };
    provider = 'github';
  } else if (gitlabTok) {
    if (!safeEqual(gitlabTok.trim(), secret)) return { ok: false, reason: 'invalid_token' };
    provider = 'gitlab';
  } else if (authHeader && /^bearer\s+/i.test(authHeader)) {
    const tok = authHeader.replace(/^bearer\s+/i, '').trim();
    if (!safeEqual(tok, secret)) return { ok: false, reason: 'invalid_bearer' };
    provider = 'bearer';
  } else {
    return { ok: false, reason: 'missing_signature' };
  }

  // Optional JSON body parsing for branch filtering & commit metadata
  let commitSha: string | null = null;
  let commitMessage: string | null = null;
  if (rawBody.trim()) {
    try {
      const payload = JSON.parse(rawBody) as Record<string, any>;
      // Filter GitHub workflow_run events: only deploy on completed + success
      if (payload.workflow_run && typeof payload.workflow_run === 'object') {
        const action = typeof payload.action === 'string' ? payload.action : '';
        const conclusion = typeof payload.workflow_run.conclusion === 'string' ? payload.workflow_run.conclusion : '';
        if ((action && action !== 'completed') || (conclusion && conclusion !== 'success')) {
          return { ok: true, provider, ignored: true, reason: `workflow_run:${action || 'unknown'}:${conclusion || 'pending'}` };
        }
      }
      // Filter Forgejo/Gitea action_run events: ignore non-success runs
      if (payload.run && typeof payload.run === 'object' && typeof payload.run.status === 'string') {
        const st = payload.run.status.toLowerCase();
        if (st && st !== 'success' && st !== 'succeeded' && st !== 'passed') {
          return { ok: true, provider, ignored: true, reason: `action_run:${st}` };
        }
      }
      const ref: string | undefined =
        typeof payload.ref === 'string'
          ? payload.ref
          : typeof payload.branch === 'string'
            ? payload.branch
            : typeof payload.run?.prettyref === 'string'
              ? payload.run.prettyref
              : typeof payload.run?.ref === 'string'
                ? payload.run.ref
                : typeof payload.workflow_run?.head_branch === 'string'
                  ? payload.workflow_run.head_branch
                  : undefined;
      if (ref) {
        const pushedBranch = ref.replace(/^refs\/heads\//, '');
        if (pushedBranch && expectedBranch && pushedBranch !== expectedBranch) {
          return { ok: true, provider, ignored: true, reason: `branch_mismatch:${pushedBranch}` };
        }
      }
      if (typeof payload.after === 'string' && /^[0-9a-f]{7,40}$/i.test(payload.after)) {
        commitSha = payload.after;
      } else if (typeof payload.head_commit?.id === 'string') {
        commitSha = payload.head_commit.id;
      } else if (typeof payload.checkout_sha === 'string') {
        commitSha = payload.checkout_sha;
      } else if (typeof payload.run?.commit_sha === 'string') {
        commitSha = payload.run.commit_sha;
      } else if (typeof payload.workflow_run?.head_sha === 'string') {
        commitSha = payload.workflow_run.head_sha;
      }
      if (typeof payload.head_commit?.message === 'string') {
        commitMessage = payload.head_commit.message.split('\n')[0].trim();
      } else if (Array.isArray(payload.commits) && payload.commits.length > 0 && typeof payload.commits[payload.commits.length - 1]?.message === 'string') {
        commitMessage = payload.commits[payload.commits.length - 1].message.split('\n')[0].trim();
      } else if (typeof payload.run?.title === 'string') {
        commitMessage = payload.run.title.split('\n')[0].trim();
      } else if (typeof payload.workflow_run?.display_title === 'string') {
        commitMessage = payload.workflow_run.display_title.split('\n')[0].trim();
      }
    } catch {
      /* non-JSON body with valid Bearer is fine */
    }
  }

  return { ok: true, provider, ignored: false, commitSha, commitMessage };
}

type DeployDeps = Pick<AppDeps, 'db' | 'hub' | 'clock' | 'dockerLocks' | 'compose' | 'docker' | 'notificationsFetch'> & {
  config: { stacksDir?: string; secretKey: Buffer; publicUrl?: string };
  git?: GitPort;
  registryFetch?: typeof fetch;
};

async function checkoutCommitSafe(
  git: GitPort,
  dir: string,
  commitSha: string,
  cfg: ProjectDeployConfigWithSecrets,
): Promise<{ commitSha: string; commitMessage: string; log: string }> {
  if (!COMMIT_SHA_RE.test(commitSha)) throw new Error('invalid_commit_sha');
  if (git.checkoutCommit) {
    const envPath = join(dir, '.env');
    const savedEnv = existsSync(envPath) ? readFileSync(envPath) : null;
    try {
      return await git.checkoutCommit(dir, commitSha, cfg.repoUrl, cfg.token, cfg.registryUser);
    } finally {
      if (savedEnv !== null) {
        rmSync(envPath, { force: true });
        writeFileSync(envPath, savedEnv, { mode: 0o600, flag: 'wx' });
      }
    }
  }
  return await createRealGitPort().checkoutCommit!(dir, commitSha, cfg.repoUrl, cfg.token, cfg.registryUser);
}

async function checkProjectStartupFailure(
  docker: NonNullable<DeployDeps['docker']>,
  projectName: string,
): Promise<{ name: string; reason: string } | null> {
  const containers = await docker.listContainers().catch(() => []);
  const normProj = projectName.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const members = containers.filter((c) => {
    const p = (c.Labels?.['com.docker.compose.project'] ?? '').toLowerCase();
    return p === projectName.toLowerCase() || p === normProj;
  });
  for (const c of members) {
    const cname = (c.Names[0] ?? c.Id).replace(/^\//, '');
    const ins = await docker.inspectContainer(c.Id).catch(() => null);
    const state = (ins?.State?.Status ?? c.State ?? '').toLowerCase();
    const exitCode = ins?.State?.ExitCode ?? 0;
    const health = ins?.State?.Health?.Status?.toLowerCase();
    if ((state === 'exited' || state === 'dead') && exitCode !== 0) {
      return { name: cname, reason: `${state} (exit ${exitCode})` };
    }
    if (health === 'unhealthy') {
      return { name: cname, reason: 'unhealthy' };
    }
  }
  return null;
}

async function notifyDeployResult(
  deps: DeployDeps,
  info: { projectName: string; status: 'passed' | 'failed'; commitSha?: string | null; commitMessage?: string | null; error?: string },
): Promise<void> {
  try {
    const settings = getNotificationSettings(deps.db, deps.config.secretKey);
    const shortSha = info.commitSha ? info.commitSha.slice(0, 7) : null;
    const isOk = info.status === 'passed';
    const detailParts = [
      shortSha ? `Commit ${shortSha}` : null,
      info.commitMessage || null,
      !isOk && info.error ? info.error : null,
    ].filter(Boolean);
    const alert = {
      id: `docker:deploy:${info.projectName}:${Date.now()}`,
      level: isOk ? ('info' as const) : ('grave' as const),
      source: 'docker' as const,
      title: isOk ? `Despliegue completado: ${info.projectName}` : `Error al desplegar: ${info.projectName}`,
      detail: detailParts.join(' · ') || (isOk ? 'Contenedores actualizados correctamente.' : 'Revisa el log del proyecto.'),
      timestamp: (deps.clock ?? Date.now)(),
      icon: isOk ? 'rocket_launch' : 'error',
      href: `/docker/proyectos/${encodeURIComponent(info.projectName)}`,
      actionLabel: info.projectName,
    };
    const jobs: Promise<unknown>[] = [];
    if (settings.telegram?.enabled && settings.telegram.botToken && settings.telegram.chatId) {
      jobs.push(
        sendTelegram(settings.telegram, alert, {
          publicUrl: deps.config.publicUrl,
          fetchImpl: deps.notificationsFetch,
        }).catch(() => undefined),
      );
    }
    if (settings.ntfy?.enabled && settings.ntfy.topic) {
      jobs.push(
        sendNtfy(settings.ntfy, alert, {
          publicUrl: deps.config.publicUrl,
          fetchImpl: deps.notificationsFetch,
        }).catch(() => undefined),
      );
    }
    await Promise.all(jobs);
  } catch {
    /* never fail a deploy due to notifications */
  }
}

export interface QueuedDeployItem {
  projectId: string;
  projectName: string;
  trigger: DeployTrigger;
  by: string | null;
  commitSha?: string | null;
  commitMessage?: string | null;
  queuedAt: number;
}

// Track at most 1 queued follow-up deploy per project if a webhook/poll arrives mid-deploy
const pendingFollowUp = new Map<string, QueuedDeployItem>();

/** Lists pending follow-up deploys currently waiting in queue (optionally filtered by projectId). */
export function listQueuedDeploys(projectId?: string): QueuedDeployItem[] {
  if (projectId) {
    const item = pendingFollowUp.get(projectId);
    return item ? [item] : [];
  }
  return [...pendingFollowUp.values()].sort((a, b) => a.queuedAt - b.queuedAt);
}

/** Cancels a pending queued follow-up deploy for a project. Returns true if one was removed. */
export function cancelQueuedDeploy(projectId: string): boolean {
  return pendingFollowUp.delete(projectId);
}

export async function runProjectAutoDeploy(
  deps: DeployDeps,
  projectIdOrName: string,
  opts: {
    trigger: DeployTrigger;
    by: string | null;
    userId?: number | null;
    commitSha?: string | null;
    commitMessage?: string | null;
  },
): Promise<{ status: 'passed' | 'failed' | 'queued'; runId?: number; commitSha?: string | null; error?: string }> {
  const cfg = getDeployConfig(deps.db, deps.config.secretKey, projectIdOrName);
  if (!cfg) throw new Error('deploy_not_configured');
  const stacksDir = deps.config.stacksDir;
  if (!stacksDir) throw new Error('stacks_dir_unset');
  const composeRunner = deps.compose;
  if (!composeRunner) throw new Error('compose_runner_unset');
  const git = deps.git ?? createRealGitPort();
  const now = () => (deps.clock ?? Date.now)();

  const locks = deps.dockerLocks ?? new Set<string>();
  const lockKey = `project:${cfg.projectName}`;
  if (locks.has(lockKey)) {
    pendingFollowUp.set(cfg.projectId, {
      projectId: cfg.projectId,
      projectName: cfg.projectName,
      trigger: opts.trigger,
      by: opts.by,
      commitSha: opts.commitSha,
      commitMessage: opts.commitMessage,
      queuedAt: now(),
    });
    return { status: 'queued' };
  }

  locks.add(lockKey);
  if (deps.docker) {
    const containers = await deps.docker.listContainers().catch(() => []);
    const memberBusy = containers.some(
      (c) =>
        c.Labels?.['com.docker.compose.project'] === cfg.projectName &&
        locks.has((c.Names[0] ?? c.Id).replace(/^\//, '')),
    );
    if (memberBusy) {
      locks.delete(lockKey);
      pendingFollowUp.set(cfg.projectId, {
        projectId: cfg.projectId,
        projectName: cfg.projectName,
        trigger: opts.trigger,
        by: opts.by,
        commitSha: opts.commitSha,
        commitMessage: opts.commitMessage,
        queuedAt: now(),
      });
      return { status: 'queued' };
    }
  }
  const runId = startDeployRun(
    deps.db,
    {
      projectId: cfg.projectId,
      projectName: cfg.projectName,
      trigger: opts.trigger,
      by: opts.by,
      commitSha: opts.commitSha,
      commitMessage: opts.commitMessage,
    },
    now(),
  );

  const act = startActivityRun(deps, {
    kind: 'project_deploy',
    target: `project:${cfg.projectName}`,
    userId: opts.userId ?? null,
    by: opts.by,
    details: { trigger: opts.trigger, branch: cfg.branch, strategy: cfg.strategy },
  });

  const logs: string[] = [];
  const previousCommit = cfg.lastCommit ?? null;
  let finalCommitSha = opts.commitSha ?? cfg.lastCommit ?? null;
  let finalCommitMsg = opts.commitMessage ?? cfg.lastCommitMessage ?? null;

  try {
    const dir = resolveProjectDir(stacksDir, cfg.projectName);

    if (cfg.strategy === 'git_compose') {
      act.step(`Sincronizando Git (${cfg.branch})`);
      const synced = await git.syncRepo(dir, cfg.repoUrl, cfg.branch, cfg.token, cfg.registryUser);
      if (synced.log) logs.push(synced.log);
      if (synced.commitSha) finalCommitSha = synced.commitSha;
      if (synced.commitMessage) finalCommitMsg = synced.commitMessage;
    } else if (cfg.strategy === 'registry_image') {
      if (cfg.token && cfg.registryUser && git.dockerLogin) {
        try {
          const host = new URL(cfg.repoUrl).host;
          if (host) {
            act.step(`Autenticando en ${host}`);
            await git.dockerLogin(host, cfg.registryUser, cfg.token);
          }
        } catch (e) {
          logs.push(`docker login: ${(e as Error).message}`);
        }
      }
    }

    const composeFile =
      ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'].find((f) =>
        existsSync(join(dir, f)),
      ) ?? 'compose.yaml';
    syncDiscoveredProject(deps.db, stacksDir, cfg.projectName, composeFile, null, now());

    act.step('Validando compose');
    const check = await validateCompose(composeRunner, dir, composeFile);
    if (!check.ok) {
      throw new Error(check.errors.join('; ') || 'compose inválido');
    }

    if (cfg.strategy === 'registry_image') {
      const pullLabel = 'Descargando imágenes nuevas';
      act.step(pullLabel);
      const pullOut = await composeOp(composeRunner, dir, composeFile, 'pull', [], [], { baseLabel: pullLabel, onUpdate: (l) => act.updateStep(l) });
      if (pullOut) logs.push(pullOut);
    }

    const useBuild = cfg.strategy === 'git_compose' && cfg.buildOnDeploy;
    const upLabel = useBuild ? 'Compilando y desplegando contenedores' : 'Desplegando contenedores';
    act.step(upLabel);
    const upOut = await composeOp(composeRunner, dir, composeFile, 'up', [], useBuild ? ['--build'] : [], { baseLabel: upLabel, onUpdate: (l) => act.updateStep(l) });
    if (upOut) logs.push(upOut);

    // Healthcheck Gate: if any project container immediately crashed or turned unhealthy after git_compose deploy,
    // automatically revert to previousCommit and bring the stack back up.
    if (
      deps.docker &&
      cfg.strategy === 'git_compose' &&
      previousCommit &&
      finalCommitSha &&
      previousCommit !== finalCommitSha &&
      COMMIT_SHA_RE.test(previousCommit)
    ) {
      const waitMs = deps.clock ? 0 : 2500;
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      const failedContainer = await checkProjectStartupFailure(deps.docker, cfg.projectName);
      if (failedContainer) {
        const shortPrev = previousCommit.slice(0, 7);
        act.step(`Fallo de arranque en ${failedContainer.name}; revirtiendo a ${shortPrev}`);
        logs.push(`[healthcheck-gate] ${failedContainer.name}: ${failedContainer.reason} -> reverting to ${shortPrev}`);
        try {
          const rev = await checkoutCommitSafe(git, dir, previousCommit, cfg);
          if (rev.log) logs.push(rev.log);
          const revUp = await composeOp(composeRunner, dir, composeFile, 'up', [], useBuild ? ['--build'] : []);
          if (revUp) logs.push(revUp);
        } catch (revErr) {
          logs.push(`[healthcheck-gate] rollback error: ${(revErr as Error).message}`);
        }
        throw new Error(
          `Contenedor «${failedContainer.name}» falló tras desplegar (${failedContainer.reason}); revertido automáticamente a ${shortPrev}`,
        );
      }
    }

    // Refresh cached update status for containers in this project so "update available" clears immediately.
    if (deps.docker) {
      try {
        const containers = await deps.docker.listContainers();
        const normProj = cfg.projectName.toLowerCase().replace(/[^a-z0-9_-]/g, '');
        const images = new Set<string>();
        for (const c of containers) {
          const p = (c.Labels?.['com.docker.compose.project'] ?? '').toLowerCase();
          if (p === cfg.projectName.toLowerCase() || p === normProj) {
            if (c.Image && !c.Image.startsWith('sha256:') && !c.Image.startsWith('vigiarr-backup/')) {
              images.add(c.Image);
            }
          }
        }
        const dockerDeps = { ...deps, docker: deps.docker } as AppDeps & { docker: NonNullable<typeof deps.docker> };
        for (const img of images) {
          await refreshImageAfterUpdate(dockerDeps, img, now());
          void checkImageNow(dockerDeps, img, now()).catch(() => undefined);
        }
      } catch {
        /* non-fatal */
      }
    }

    const logText = logs.filter(Boolean).join('\n');
    finishDeployRun(
      deps.db,
      runId,
      cfg.projectId,
      { status: 'passed', commitSha: finalCommitSha, commitMessage: finalCommitMsg, log: logText },
      now(),
    );
    act.done();
    void notifyDeployResult(deps, { projectName: cfg.projectName, status: 'passed', commitSha: finalCommitSha, commitMessage: finalCommitMsg });
    return { status: 'passed', runId, commitSha: finalCommitSha };
  } catch (e) {
    const rawErrMsg = e instanceof ComposeError ? (e.output.trim().split('\n').pop() || e.message) : (e as Error).message;
    if (e instanceof ComposeError && e.output) logs.push(e.output);
    const logText = sanitizeOutput(logs.filter(Boolean).join('\n'));
    const explained = await explainPortConflict(deps.docker, logText || rawErrMsg);
    const errMsg = sanitizeOutput(explained ?? rawErrMsg);
    finishDeployRun(
      deps.db,
      runId,
      cfg.projectId,
      { status: 'failed', commitSha: finalCommitSha, commitMessage: finalCommitMsg, error: errMsg, log: logText },
      now(),
    );
    // Keep raw technical Git/Compose errors in details (admin-only); family sees only the safe summary.
    act.fail(explained ?? t('activity.project.deployFailed'), { error: errMsg, logTail: logText.slice(-4000) });
    void notifyDeployResult(deps, { projectName: cfg.projectName, status: 'failed', commitSha: finalCommitSha, commitMessage: finalCommitMsg, error: errMsg });
    return { status: 'failed', runId, commitSha: finalCommitSha, error: errMsg };
  } finally {
    locks.delete(lockKey);
    const queued = pendingFollowUp.get(cfg.projectId);
    if (queued) {
      pendingFollowUp.delete(cfg.projectId);
      void runProjectAutoDeploy(deps, cfg.projectId, queued).catch(() => undefined);
    }
  }
}

/** Clones a Git repo into a brand-new project directory, saves deploy config, and deploys it. */
export async function createProjectFromGit(
  deps: DeployDeps,
  input: {
    name: string;
    repoUrl: string;
    branch?: string;
    strategy?: 'git_compose' | 'registry_image';
    token?: string | null;
    registryUser?: string | null;
    webhookEnabled?: boolean;
    pollMode?: 'off' | 'watch' | 'scheduled';
    pollMinutes?: number | null;
    pollHours?: number | null;
    buildOnDeploy?: boolean;
    envContent?: string;
  },
  user: { id: number; username: string },
): Promise<{ projectId: string; projectName: string; deployStatus: 'passed' | 'failed' | 'queued'; error?: string }> {
  const name = input.name.trim();
  if (!PROJECT_NAME.test(name)) throw new Error('invalid_project_name');
  const stacksDir = deps.config.stacksDir;
  if (!stacksDir) throw new Error('stacks_dir_unset');
  const root = realpathSync(stacksDir);
  const dir = join(root, name);
  if (existsSync(dir)) throw new Error('project_exists');

  mkdirSync(dir, { recursive: true });
  if (input.envContent?.trim()) {
    writeFileSync(join(dir, '.env'), input.envContent, { mode: 0o600 });
  }

  const now = (deps.clock ?? Date.now)();
  const rec = syncDiscoveredProject(deps.db, stacksDir, name, null, null, now);
  upsertDeployConfig(
    deps.db,
    deps.config.secretKey,
    {
      projectId: rec.id,
      projectName: rec.name,
      repoUrl: input.repoUrl,
      branch: input.branch ?? 'main',
      strategy: input.strategy ?? 'git_compose',
      token: input.token,
      registryUser: input.registryUser,
      webhookEnabled: input.webhookEnabled ?? false,
      pollMode: input.pollMode ?? 'off',
      pollMinutes: input.pollMinutes ?? null,
      pollHours: input.pollHours ?? null,
      buildOnDeploy: input.buildOnDeploy ?? true,
    },
    now,
  );

  const res = await runProjectAutoDeploy(deps, rec.id, {
    trigger: 'manual',
    by: user.username,
    userId: user.id,
  });

  return {
    projectId: rec.id,
    projectName: rec.name,
    deployStatus: res.status,
    error: res.error,
  };
}

/**
 * Rolls back a `git_compose` project to a previous commit SHA:
 * checks out the validated commit while preserving `.env`, validates and runs `compose up -d`,
 * records a `project_deploy_runs` entry and updates `lastCommit`.
 */
export async function rollbackProjectDeploy(
  deps: DeployDeps,
  projectIdOrName: string,
  targetCommitSha: string,
  user: { id?: number | null; username: string },
): Promise<{ status: 'passed' | 'failed'; runId: number; commitSha: string; error?: string }> {
  const cleanSha = targetCommitSha.trim();
  if (!COMMIT_SHA_RE.test(cleanSha)) throw new Error('invalid_commit_sha');

  const cfg = getDeployConfig(deps.db, deps.config.secretKey, projectIdOrName);
  if (!cfg) throw new Error('deploy_not_configured');
  const stacksDir = deps.config.stacksDir;
  if (!stacksDir) throw new Error('stacks_dir_unset');
  const composeRunner = deps.compose;
  if (!composeRunner) throw new Error('compose_runner_unset');
  const git = deps.git ?? createRealGitPort();
  const now = () => (deps.clock ?? Date.now)();

  const locks = deps.dockerLocks ?? new Set<string>();
  const lockKey = `project:${cfg.projectName}`;
  if (locks.has(lockKey)) throw new Error('busy');
  locks.add(lockKey);

  const runId = startDeployRun(
    deps.db,
    {
      projectId: cfg.projectId,
      projectName: cfg.projectName,
      trigger: 'manual',
      by: user.username,
      commitSha: cleanSha,
      commitMessage: `Rollback → ${cleanSha.slice(0, 7)}`,
    },
    now(),
  );

  const act = startActivityRun(deps, {
    kind: 'rollback',
    target: `project:${cfg.projectName}`,
    userId: user.id ?? null,
    by: user.username,
    details: { commitSha: cleanSha },
  });

  const logs: string[] = [];
  let resolvedSha = cleanSha;
  let commitMsg = `Rollback → ${cleanSha.slice(0, 7)}`;

  try {
    const dir = resolveProjectDir(stacksDir, cfg.projectName);
    act.step(`Revirtiendo Git a ${cleanSha.slice(0, 7)}`);
    const checkedOut = await checkoutCommitSafe(git, dir, cleanSha, cfg);
    if (checkedOut.log) logs.push(checkedOut.log);
    if (checkedOut.commitSha) resolvedSha = checkedOut.commitSha;
    if (checkedOut.commitMessage) commitMsg = `Rollback: ${checkedOut.commitMessage}`;

    const composeFile =
      ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'].find((f) =>
        existsSync(join(dir, f)),
      ) ?? 'compose.yaml';
    syncDiscoveredProject(deps.db, stacksDir, cfg.projectName, composeFile, null, now());

    act.step('Validando compose');
    const check = await validateCompose(composeRunner, dir, composeFile);
    if (!check.ok) {
      throw new Error(check.errors.join('; ') || 'compose inválido');
    }

    const useBuild = cfg.buildOnDeploy;
    const upLabel = useBuild ? 'Compilando y desplegando versión anterior' : 'Desplegando versión anterior';
    act.step(upLabel);
    const upOut = await composeOp(composeRunner, dir, composeFile, 'up', [], useBuild ? ['--build'] : [], {
      baseLabel: upLabel,
      onUpdate: (l) => act.updateStep(l),
    });
    if (upOut) logs.push(upOut);

    const logText = logs.filter(Boolean).join('\n');
    finishDeployRun(
      deps.db,
      runId,
      cfg.projectId,
      { status: 'passed', commitSha: resolvedSha, commitMessage: commitMsg, log: logText },
      now(),
    );
    act.done();
    void notifyDeployResult(deps, {
      projectName: cfg.projectName,
      status: 'passed',
      commitSha: resolvedSha,
      commitMessage: commitMsg,
    });
    return { status: 'passed', runId, commitSha: resolvedSha };
  } catch (e) {
    const rawErrMsg = e instanceof ComposeError ? (e.output.trim().split('\n').pop() || e.message) : (e as Error).message;
    if (e instanceof ComposeError && e.output) logs.push(e.output);
    const logText = sanitizeOutput(logs.filter(Boolean).join('\n'));
    const explained = await explainPortConflict(deps.docker, logText || rawErrMsg);
    const errMsg = sanitizeOutput(explained ?? rawErrMsg);
    finishDeployRun(
      deps.db,
      runId,
      cfg.projectId,
      { status: 'failed', commitSha: resolvedSha, commitMessage: commitMsg, error: errMsg, log: logText },
      now(),
    );
    act.fail(explained ?? t('activity.project.deployFailed'), { error: errMsg, logTail: logText.slice(-4000) });
    return { status: 'failed', runId, commitSha: resolvedSha, error: errMsg };
  } finally {
    locks.delete(lockKey);
  }
}

/**
 * Checks all projects with polling enabled (`watch` = fast minutes, `scheduled` = calm hours)
 * and deploys any project whose remote HEAD commit changed (git_compose) or whose OCI image
 * has a newer digest in the registry (registry_image).
 */
export async function pollProjectDeploysOnce(deps: DeployDeps): Promise<number> {
  if (!deps.config.stacksDir || !deps.compose) return 0;
  const git = deps.git ?? createRealGitPort();
  const settings = getSettings(deps.db);
  const defaultWatchMin = Math.max(1, settings.deployWatchMinutes ?? 2);
  const defaultAutoHours = Math.max(1, settings.deployAutoHours ?? 6);
  const now = (deps.clock ?? Date.now)();
  const configs = listDeployConfigs(deps.db, deps.config.secretKey);
  let triggered = 0;

  for (const cfg of configs) {
    if (cfg.pollMode === 'off') continue;
    if (cfg.lastStatus === 'running') continue;

    const intervalMs =
      cfg.pollMode === 'watch'
        ? Math.max(1, cfg.pollMinutes ?? defaultWatchMin) * 60_000
        : Math.max(1, cfg.pollHours ?? defaultAutoHours) * 3600_000;

    if (cfg.lastCheckedAt && now - cfg.lastCheckedAt < intervalMs) continue;

    touchDeployChecked(deps.db, cfg.projectId, now);

    if (cfg.strategy === 'registry_image') {
      if (!deps.docker) continue;
      try {
        const proj = findProjectByIdOrName(deps.db, cfg.projectId);
        if (!proj) continue;
        const containers = await deps.docker.listContainers().catch(() => []);
        const normProj = cfg.projectName.toLowerCase().replace(/[^a-z0-9_-]/g, '');
        const imageRefs = new Map<string, string | undefined>();
        for (const c of containers) {
          const p = (c.Labels?.['com.docker.compose.project'] ?? '').toLowerCase();
          if (p === cfg.projectName.toLowerCase() || p === normProj) {
            const ref = await resolveContainerImageRef(deps.docker, c);
            if (ref && !ref.startsWith('sha256:') && !ref.startsWith('vigiarr-backup/')) {
              if (!imageRefs.has(ref)) imageRefs.set(ref, c.ImageID);
            }
          }
        }
        if (imageRefs.size === 0 && deps.compose) {
          try {
            const dir = resolveProjectDir(deps.config.stacksDir, cfg.projectName);
            const composeFile = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'].find((f) =>
              existsSync(join(dir, f)),
            );
            if (composeFile) {
              const eff = await effectiveConfig(deps.compose, dir, composeFile);
              for (const svc of eff.services) {
                if (svc.image && !svc.build && !imageRefs.has(svc.image)) {
                  imageRefs.set(svc.image, undefined);
                }
              }
            }
          } catch {
            /* ignore compose parse errors during poll */
          }
        }
        const dockerDeps = { ...deps, docker: deps.docker } as AppDeps & { docker: NonNullable<typeof deps.docker> };
        let hasUpdate = false;
        for (const [img, localImageId] of imageRefs.entries()) {
          const row = await checkImageNow(dockerDeps, img, now, deps.registryFetch ?? fetch, {
            localImageId,
            projectName: cfg.projectName,
          });
          if (row?.status === 'available') {
            hasUpdate = true;
            break;
          }
        }
        if (hasUpdate) {
          triggered++;
          await runProjectAutoDeploy(deps, cfg.projectId, {
            trigger: cfg.pollMode === 'watch' ? 'watch' : 'scheduled',
            by: cfg.pollMode === 'watch' ? 'polling:watch' : 'polling:auto',
          });
        }
      } catch {
        /* registry unreachable; will retry on next interval */
      }
      continue;
    }

    try {
      const remoteSha = await git.lsRemoteHead(cfg.repoUrl, cfg.branch, cfg.token, cfg.registryUser);
      if (!remoteSha) continue;
      if (!cfg.lastCommit || remoteSha !== cfg.lastCommit) {
        const proj = findProjectByIdOrName(deps.db, cfg.projectId);
        if (!proj) continue;
        triggered++;
        await runProjectAutoDeploy(deps, cfg.projectId, {
          trigger: cfg.pollMode === 'watch' ? 'watch' : 'scheduled',
          by: cfg.pollMode === 'watch' ? 'polling:watch' : 'polling:auto',
          commitSha: remoteSha,
        });
      }
    } catch {
      /* remote unreachable; will retry on next interval */
    }
  }

  return triggered;
}

/** Background polling loop checking every 30 s whether any project's watch/auto interval is due. */
export function startProjectDeployPoller(deps: DeployDeps, tickMs = 30_000): () => void {
  try {
    resetStaleRunningDeploys(deps.db, (deps.clock ?? Date.now)());
  } catch {
    /* ignore if DB is closed */
  }
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    pollProjectDeploysOnce(deps)
      .catch(() => undefined)
      .finally(() => { busy = false; });
  }, tickMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
