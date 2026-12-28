import type { AppDeps } from '../../app.js';
import { getSettings } from '../../settings/store.js';
import { nameOf } from './actions.js';
import { reconcileOrphans, removeWithRetry } from './leftovers.js';
import type { DockerPort, RawContainer } from './port.js';
import { pruneExpiredBackups } from './update-run.js';

type Deps = AppDeps & { docker: DockerPort };

/** Self-update helper: keeps watching the new panel while it is recent. */
const isUpdateHelper = (c: RawContainer) => /^vigiarr-update-\d+$/.test(nameOf(c));
const HELPER_RECENT_MS = 15 * 60_000;
/** A maintenance task lasts seconds: stopped and older than this, it is a leftover. */
const STOPPED_TASK_MS = 10 * 60_000;
const STOPPED = new Set(['created', 'exited', 'dead']);

/**
 * Removes surplus task containers (`vigiarr.task`).
 *  - `boot`: when the panel starts nobody is waiting for them, except the helper of a self-update
 *    that is running and recent (under 15 min), which still watches the new panel's health to be able to roll back.
 *  - `periodic`: only those stopped for more than 10 minutes.
 */
export async function sweepTasks(deps: Deps, mode: 'boot' | 'periodic'): Promise<string[]> {
  const now = (deps.clock ?? Date.now)();
  const removed: string[] = [];
  for (const c of await deps.docker.listContainers()) {
    if (c.Labels?.['vigiarr.task'] !== 'true') continue;
    const ageMs = now - c.Created * 1000;
    if (mode === 'boot') {
      if (isUpdateHelper(c) && c.State === 'running' && ageMs < HELPER_RECENT_MS) continue;
    } else if (!STOPPED.has(c.State) || ageMs < STOPPED_TASK_MS) {
      continue;
    }
    await removeWithRetry(deps.docker, c.Id, 1, { volumes: true }).then(
      () => removed.push(nameOf(c)),
      () => undefined,
    );
  }
  return removed;
}

/** Periodic check: update leftovers, forgotten tasks and expired image copies. */
export async function dockerHousekeeping(deps: Deps): Promise<void> {
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      console.error(`${name}:`, (e as Error).message);
    }
  };
  await step('Restos de actualizaciones', () => reconcileOrphans(deps));
  await step('Tareas olvidadas', () => sweepTasks(deps, 'periodic'));
  await step('Copias de imagen caducadas', () => pruneExpiredBackups(deps));
}

/** Auto-prune unused anonymous volumes and Docker build cache safely. */
export async function dockerAutoPrune(deps: Deps): Promise<void> {
  try {
    await deps.docker.pruneVolumes();
  } catch (e) {
    console.error('Limpieza automática de volúmenes:', (e as Error).message);
  }
  try {
    await deps.docker.pruneBuildCache();
  } catch (e) {
    console.error('Limpieza automática de caché de build:', (e as Error).message);
  }
}

/**
 * Dynamic scheduler for Docker leftovers sweep & automatic orphan volume/cache cleanup.
 * Reads `dockerSweepMinutes` (default 60 min, 0 = off) and `dockerPruneHours` (default 0 = off) from Settings.
 */
export function startDockerHousekeepingScheduler(deps: Deps): ReturnType<typeof setInterval> {
  const now = () => (deps.clock ?? Date.now)();
  let lastSweep = now();
  let lastPrune = now();
  let running = false;

  return setInterval(() => {
    if (running) return;
    running = true;
    void (async () => {
      try {
        const s = getSettings(deps.db);
        const sweepMin = s.dockerSweepMinutes ?? 60;
        const pruneHr = s.dockerPruneHours ?? 0;
        const t = now();
        if (sweepMin > 0 && t - lastSweep >= sweepMin * 60_000) {
          lastSweep = t;
          await dockerHousekeeping(deps);
        }
        if (pruneHr > 0 && t - lastPrune >= pruneHr * 3_600_000) {
          lastPrune = t;
          await dockerAutoPrune(deps);
        }
      } finally {
        running = false;
      }
    })();
  }, 60_000);
}
