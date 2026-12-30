import { clearManualStop, markManualStop } from './manual-stops.js';
import type { AppDeps } from '../../app.js';
import { logAudit } from '../../audit/log.js';
import type { User } from '../../users/repo.js';
import type { DockerPort, RawContainer } from './port.js';
import { markPanelAction } from './watcher.js';
import { isSelfContainer } from './model.js';
import { explainPortConflict } from './port-conflict.js';

export class SelfProtectedError extends Error {}
export class NotFoundError extends Error {}
export class DockerUnavailableError extends Error {}
/** Containers used only by the panel itself (tasks, the old one during an update). */
export class ProtectedError extends Error {}
/** A panel operation is in progress on that container (e.g. updating). */
export class DockerBusyError extends Error {}
/** Docker cannot do it because of a conflict (e.g. image in use). */
export class DockerConflictError extends Error {}
/** Docker answered with an unexpected error. */
export class DockerCallError extends Error {}

export { isSelfContainer };

export const OLD_SUFFIX = '-vigiarr-old';
import { isInternal } from './model.js';
export { isInternal };

/** Runs a Docker call translating its codes: 304 (already that way) is success, 404 → does not exist. */
export async function dockerCall(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    const code = (e as { statusCode?: number }).statusCode;
    if (code === 304) return;
    if (code === 404) throw new NotFoundError();
    if (code === 409) throw new DockerConflictError((e as Error).message);
    throw new DockerCallError((e as Error).message);
  }
}

export const nameOf = (c: RawContainer) => (c.Names[0] ?? c.Id).replace(/^\//, '');

/** Looks up by name (or id). Throws DockerUnavailableError / NotFoundError. */
export async function findContainer(docker: DockerPort, name: string): Promise<{ raw: RawContainer; isSelf: boolean }> {
  let list: RawContainer[];
  try {
    if (!(await docker.ping())) throw new Error('ping');
    list = await docker.listContainers();
  } catch {
    throw new DockerUnavailableError();
  }
  const raw = list.find((c) => nameOf(c) === name) ?? list.find((c) => c.Id === name);
  if (!raw) throw new NotFoundError();
  return { raw, isSelf: isSelfContainer(raw, docker.selfId()) };
}

export type ContainerAction = 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'kill';

/** `user` null = done by an automation (recorded in the audit log without a user). */
export async function runAction(deps: AppDeps & { docker: DockerPort }, user: Pick<User, 'id'> | null, name: string, action: ContainerAction): Promise<void> {
  const { raw, isSelf } = await findContainer(deps.docker, name);
  if (isSelf && action !== 'start') throw new SelfProtectedError();
  if (isInternal(raw)) throw new ProtectedError();
  const n = nameOf(raw);
  const stack = raw.Labels?.['com.docker.compose.project'];
  if (deps.dockerLocks?.has(n) || (stack && deps.dockerLocks?.has(`project:${stack}`))) throw new DockerBusyError();
  // Marked beforehand (the "die" event arrives before Docker answers) and unmarked if it fails.
  if (action === 'stop' || action === 'restart' || action === 'kill') markPanelAction(deps, n, action === 'kill' ? 'stop' : action);
  if (action === 'stop' || action === 'kill') markManualStop(deps, n);
  else if (action === 'start' || action === 'restart') clearManualStop(deps, n);
  try {
    await dockerCall(() => deps.docker[action](raw.Id));
  } catch (e) {
    deps.panelActions?.delete(n);
    if (action === 'stop' || action === 'kill') clearManualStop(deps, n);
    if (e instanceof DockerCallError || e instanceof DockerConflictError) {
      const explained = await explainPortConflict(deps.docker, e.message, n);
      if (explained) throw new DockerConflictError(explained);
    }
    throw e;
  }
  logAudit(deps.db, { userId: user?.id ?? null, action: `docker.${action}`, target: `container:${n}` }, deps.clock);
}

/** Restarts all containers of a stack (never Vigiarr itself), first those that do not depend on others. */
export async function restartStack(deps: AppDeps & { docker: DockerPort }, user: User, stack: string): Promise<number> {
  let list: RawContainer[];
  try {
    list = await deps.docker.listContainers();
  } catch {
    throw new DockerUnavailableError();
  }
  const selfId = deps.docker.selfId();
  const projectLockKey = `project:${stack}`;
  const members = list.filter((c) => c.Labels?.['com.docker.compose.project'] === stack && !isSelfContainer(c, selfId) && !isInternal(c));
  if (deps.dockerLocks?.has(projectLockKey) || members.some((c) => deps.dockerLocks?.has(nameOf(c)))) throw new DockerBusyError();
  if (!members.length && !list.some((c) => c.Labels?.['com.docker.compose.project'] === stack)) throw new NotFoundError();
  const services = new Set(members.map((c) => c.Labels['com.docker.compose.service']));
  const deps_ = (c: RawContainer) =>
    (c.Labels['com.docker.compose.depends_on'] ?? '')
      .split(',')
      .map((d) => d.split(':')[0])
      .filter((d) => d && services.has(d)).length;
  members.sort((a, b) => deps_(a) - deps_(b) || nameOf(a).localeCompare(nameOf(b)));
  const done: string[] = [];
  let failed: string | null = null;
  deps.dockerLocks?.add(projectLockKey);
  try {
    for (const c of members) {
      markPanelAction(deps, nameOf(c), 'restart');
      try {
        await dockerCall(() => deps.docker.restart(c.Id));
      } catch (e) {
        deps.panelActions?.delete(nameOf(c));
        failed = nameOf(c);
        if (e instanceof DockerCallError || e instanceof DockerConflictError) {
          const explained = await explainPortConflict(deps.docker, e.message, nameOf(c));
          if (explained) throw new DockerConflictError(explained);
        }
        throw e;
      }
      done.push(nameOf(c));
    }
  } finally {
    deps.dockerLocks?.delete(projectLockKey);
    logAudit(deps.db, { userId: user.id, action: 'docker.stack_restart', target: `stack:${stack}`, details: { containers: done, failed } }, deps.clock);
  }
  return done.length;
}
