import { t } from '../../i18n/index.js';
import type { AppDeps } from '../../app.js';
import { logAudit } from '../../audit/log.js';
import type { User } from '../../users/repo.js';
import { startActivityRun } from '../activity/store.js';
import { DockerBusyError, NotFoundError, OLD_SUFFIX, nameOf } from './actions.js';
import { isSelfContainer } from './model.js';
import type { ContainerInspect, DockerPort, RawContainer } from './port.js';
import { markPanelAction } from './watcher.js';

type Deps = AppDeps & { docker: DockerPort };

/** Timing settings; tests set them to 0 to avoid waiting. */
export const tuning = { retryDelayMs: 800 };

const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/** Per-container lock: only one panel operation at a time on each name. */
export async function withLock<T>(deps: Deps, name: string, fn: () => Promise<T>): Promise<T> {
  if (deps.dockerLocks!.has(name)) throw new DockerBusyError();
  deps.dockerLocks!.add(name);
  try {
    return await fn();
  } finally {
    deps.dockerLocks!.delete(name);
  }
}

/** Removes a container with retries (Docker may still be releasing the previous one). */
export async function removeWithRetry(d: DockerPort, id: string, tries = 3, opts: { volumes?: boolean } = {}): Promise<void> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      await d.removeContainer(id, { force: true, ...(opts.volumes ? { volumes: true } : {}) });
      return;
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode === 404) return;
      last = e;
      if (i < tries - 1) await sleep(tuning.retryDelayMs * (i + 1));
    }
  }
  throw last;
}

/** Anonymous Docker volumes are named with 64 hex chars; named volumes are never considered. */
const ANON_VOLUME = /^[0-9a-f]{64}$/;
const anonVolumes = (ins: ContainerInspect) => (ins.Mounts ?? []).filter((m) => m.Type === 'volume' && m.Name && ANON_VOLUME.test(m.Name)).map((m) => m.Name!);
const volumeNames = (ins: ContainerInspect) => new Set((ins.Mounts ?? []).filter((m) => m.Type === 'volume' && m.Name).map((m) => m.Name!));

/**
 * Removes a container without asking Docker to remove its volumes. Then removes only its anonymous
 * volumes that the container still standing (`survivorId`) does not mount. If it is unknown, removes none.
 */
export async function removeKeepingData(d: DockerPort, id: string, survivorId?: string): Promise<void> {
  const victim = survivorId ? await d.inspectContainer(id).catch(() => null) : null;
  const survivor = survivorId ? await d.inspectContainer(survivorId).catch(() => null) : null;
  await removeWithRetry(d, id);
  if (!victim || !survivor) return;
  const keep = volumeNames(survivor);
  for (const name of anonVolumes(victim)) if (!keep.has(name)) await d.removeVolume(name).catch(() => undefined);
}

/** Running and healthy (without a healthcheck, running is enough). */
export const isHealthy = (ins: ContainerInspect) => ins.State.Running && !ins.State.Restarting && (!ins.State.Health || ins.State.Health.Status === 'healthy');

export type SettleResult = 'none' | 'removed' | 'restored' | 'unsure';

/** A `-vigiarr-old` with its current container (if any). */
export interface OldPair {
  base: string;
  old: RawContainer;
  cur: RawContainer | undefined;
}

export function oldPairs(list: RawContainer[]): OldPair[] {
  const out: OldPair[] = [];
  for (const old of list) {
    const n = nameOf(old);
    if (!n.endsWith(OLD_SUFFIX) || n === OLD_SUFFIX) continue;
    const base = n.slice(0, -OLD_SUFFIX.length);
    out.push({ base, old, cur: list.find((c) => nameOf(c) === base) });
  }
  return out;
}

const RESTORABLE = new Set(['created', 'exited', 'dead']);

/** Docker sets "0001-01-01…" in StartedAt while a container has never started. */
const neverStarted = (ins: { State?: { StartedAt?: string } }) => !ins.State?.StartedAt || ins.State.StartedAt.startsWith('0001-01-01');

function record(deps: Deps, user: User | null, base: string, title: string, steps: string[], act: () => Promise<void>): Promise<void> {
  const run = startActivityRun(deps, { kind: 'recover', target: `container:${base}`, userId: user?.id ?? null, by: user?.username ?? 'Vigiarr', details: { title } });
  return (async () => {
    try {
      for (const s of steps) run.step(s);
      await act();
      run.done();
      logAudit(deps.db, { userId: user?.id ?? null, action: 'docker.recover', target: `container:${base}`, details: { title } }, deps.clock);
    } catch (e) {
      run.fail(t('activity.recover.failed'), { title });
      throw e;
    }
  })();
}

/** Restores the old one (renames and starts it), first removing the current one if any. */
async function restoreOld(deps: Deps, user: User | null, { base, old, cur }: OldPair): Promise<void> {
  const d = deps.docker;
  markPanelAction(deps, base, 'update');
  await record(deps, user, base, t('activity.recover.restored', { name: base }), [t('activity.step.removeHalfDone'), t('activity.step.restoreName'), t('activity.step.start')], async () => {
    // If the current one cannot be removed, no rename: the name would clash. The original stays as it is.
    if (cur) await removeKeepingData(d, cur.Id, old.Id);
    await d.renameContainer(old.Id, base);
    await d.start(old.Id);
  });
}

async function dropOld(deps: Deps, user: User | null, { base, old, cur }: OldPair): Promise<void> {
  await record(deps, user, base, t('activity.recover.oldDropped', { name: base }), [t('activity.step.deleteOldContainer')], async () => {
    await removeKeepingData(deps.docker, old.Id, cur?.Id);
  });
}

/**
 * Resolves the `-vigiarr-old` of `n`. The caller holds the lock on `n` (no operation in progress):
 *  - the current one is running and healthy → the old one is redundant and is removed;
 *  - the current one does not exist, or is created/stopped/dead without ever having started → the current one is removed (if any),
 *    the old one gets its name back and starts;
 *  - any other case (starting, unhealthy, paused…) → nothing is touched.
 */
export async function settleOld(deps: Deps, n: string, user: User | null = null): Promise<SettleResult> {
  const pair = oldPairs(await deps.docker.listContainers()).find((p) => p.base === n);
  if (!pair) return 'none';
  if (!pair.cur) {
    await restoreOld(deps, user, pair);
    return 'restored';
  }
  if (pair.cur.State === 'running') {
    const ins = await deps.docker.inspectContainer(pair.cur.Id).catch(() => null);
    if (ins && isHealthy(ins)) {
      await dropOld(deps, user, pair);
      return 'removed';
    }
    return 'unsure';
  }
  if (RESTORABLE.has(pair.cur.State)) {
    // Only if the current one never started (half-done update). If it did work and was later stopped
    // —by hand or by a failure— the old one is a previous version: it stays in "Leftovers" to be decided by hand.
    const ins = await deps.docker.inspectContainer(pair.cur.Id).catch(() => null);
    if (ins && neverStarted(ins)) {
      await restoreOld(deps, user, pair);
      return 'restored';
    }
  }
  return 'unsure';
}

/**
 * Goes through all `-vigiarr-old` with no operation in progress. Called at startup and periodically.
 * Vigiarr itself is left out: its swap is done by the helper and checked by the self-update.
 */
export async function reconcileOrphans(deps: Deps): Promise<{ restored: string[]; removed: string[]; pending: string[] }> {
  const out = { restored: [] as string[], removed: [] as string[], pending: [] as string[] };
  const list = await deps.docker.listContainers();
  const selfId = deps.docker.selfId();
  for (const p of oldPairs(list)) {
    if (isSelfContainer(p.old, selfId) || (p.cur && isSelfContainer(p.cur, selfId))) continue;
    try {
      const r = await withLock(deps, p.base, () => settleOld(deps, p.base));
      if (r === 'restored') out.restored.push(p.base);
      else if (r === 'removed') out.removed.push(p.base);
      else if (r === 'unsure') out.pending.push(p.base);
    } catch (e) {
      if (e instanceof DockerBusyError) continue;
      out.pending.push(p.base);
      console.error(`Restos de ${p.base}:`, (e as Error).message);
    }
  }
  return out;
}

/** A leftover Vigiarr found in Docker, to review in Docker › Space › Leftovers. */
export interface LeftoverItem {
  name: string;
  /** `old`: "-vigiarr-old" from an update; `task`: stopped task container; `compose`: leftover of `docker compose up --force-recreate`. */
  kind: 'old' | 'task' | 'compose';
  state: string;
  /** Milliseconds since the epoch. */
  createdAt: number;
  /** `old` and `compose`: the container it belongs to and its state (null = no longer exists). */
  base?: string;
  baseState?: string | null;
  actions: ('delete' | 'restore')[];
}

/** Stopped tasks more recent than this are not listed: they just finished and delete themselves. */
const TASK_MIN_AGE_MS = 2 * 60_000;
const COMPOSE_LEFTOVER = /^[0-9a-f]{12}_(.+)$/;

/** Is it this same container? By id: Vigiarr's "-vigiarr-old" keeps the vigiarr.self label but is no longer the one running. */
const isSelfById = (c: RawContainer, selfId: string | null) => !!selfId && (c.Id.startsWith(selfId) || selfId.startsWith(c.Id.slice(0, 12)));

export async function listLeftovers(deps: Deps): Promise<LeftoverItem[]> {
  const list = await deps.docker.listContainers();
  const now = (deps.clock ?? Date.now)();
  const selfId = deps.docker.selfId();
  const out: LeftoverItem[] = [];
  for (const { base, old, cur } of oldPairs(list)) {
    const curIns = cur?.State === 'running' ? await deps.docker.inspectContainer(cur.Id).catch(() => null) : null;
    const curHealthy = !!curIns && isHealthy(curIns);
    const isSelf = isSelfById(old, selfId) || (!!cur && isSelfById(cur, selfId));
    const actions: LeftoverItem['actions'] = [];
    if (cur && !isSelfById(old, selfId)) actions.push('delete');
    if (!isSelf && !curHealthy) actions.push('restore');
    out.push({ name: nameOf(old), kind: 'old', state: old.State, createdAt: old.Created * 1000, base, baseState: cur?.State ?? null, actions });
  }
  for (const c of list) {
    if (c.Labels?.['vigiarr.task'] === 'true' && STOPPED_STATES.has(c.State) && now - c.Created * 1000 >= TASK_MIN_AGE_MS && !isSelfById(c, selfId)) {
      out.push({ name: nameOf(c), kind: 'task', state: c.State, createdAt: c.Created * 1000, actions: ['delete'] });
    }
    const project = c.Labels?.['com.docker.compose.project'];
    const m = COMPOSE_LEFTOVER.exec(nameOf(c));
    if (project && m && STOPPED_STATES.has(c.State)) {
      const sibling = list.find((x) => nameOf(x) === m[1] && x.Labels?.['com.docker.compose.project'] === project && x.Labels?.['com.docker.compose.service'] === c.Labels?.['com.docker.compose.service']);
      if (sibling) out.push({ name: nameOf(c), kind: 'compose', state: c.State, createdAt: c.Created * 1000, base: m[1], baseState: sibling.State, actions: [] });
    }
  }
  return out;
}
const STOPPED_STATES = new Set(['created', 'exited', 'dead']);

export class LeftoverNotAllowedError extends Error {}

/** Manual admin action on a leftover from the list. Re-checked with the lock held. */
export async function actOnLeftover(deps: Deps, user: User, name: string, action: 'delete' | 'restore'): Promise<void> {
  const item = (await listLeftovers(deps)).find((i) => i.name === name);
  if (!item) throw new NotFoundError();
  if (!item.actions.includes(action)) throw new LeftoverNotAllowedError();
  if (item.kind === 'task') {
    await record(deps, user, name, t('activity.recover.taskDropped', { name }), [t('activity.step.removeTask')], () => removeWithRetry(deps.docker, name, 3, { volumes: true }));
    return;
  }
  const base = item.base!;
  await withLock(deps, base, async () => {
    // With the lock held the state may have changed (e.g. the current one already started): decide again.
    const list = await deps.docker.listContainers();
    const pair = oldPairs(list).find((p) => p.base === base);
    const now = (await listLeftovers(deps)).find((i) => i.name === name);
    if (!pair || !now?.actions.includes(action)) throw new LeftoverNotAllowedError();
    if (action === 'delete') await dropOld(deps, user, pair);
    else await restoreOld(deps, user, pair);
  });
}
