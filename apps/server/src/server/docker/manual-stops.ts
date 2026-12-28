import { eq } from 'drizzle-orm';
import type { AppDeps } from '../../app.js';
import { settings } from '../../db/schema.js';

const KEY = 'docker.manualStopped';

/** Containers stopped on purpose from the panel. Kept in the database so they are not lost when Vigiarr restarts. */
function load(deps: AppDeps): Set<string> {
  if (!deps.manualStoppedContainers) {
    const row = deps.db.select().from(settings).where(eq(settings.key, KEY)).get();
    deps.manualStoppedContainers = new Set(Array.isArray(row?.value) ? row.value.filter((x): x is string => typeof x === 'string') : []);
  }
  return deps.manualStoppedContainers;
}

function save(deps: AppDeps, set: Set<string>) {
  const value = [...set];
  deps.db.insert(settings).values({ key: KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

export function isManualStop(deps: AppDeps, name: string): boolean {
  return load(deps).has(name);
}

export function markManualStop(deps: AppDeps, name: string): void {
  const set = load(deps);
  if (set.has(name)) return;
  set.add(name);
  save(deps, set);
}

export function clearManualStop(deps: AppDeps, name: string): void {
  const set = load(deps);
  if (!set.delete(name)) return;
  save(deps, set);
}

interface ContainerLike {
  name: string;
  state: string;
  lastExit?: { code?: number | null; oom?: boolean } | null;
}

/**
 * Is it down because of a failure (and not stopped on purpose)? A container seen running loses
 * the manual-stop mark: if Docker or the terminal started it, its future crashes alert again.
 */
export function isCrashed(deps: AppDeps, c: ContainerLike, now: number): boolean {
  const panelStop = deps.panelActions?.get(c.name);
  if (c.state === 'running') {
    // While being stopped from the panel it still shows "running": that mark is not touched.
    if (!(panelStop?.action === 'stop' && now - panelStop.at < 300_000)) clearManualStop(deps, c.name);
    return false;
  }
  const manual =
    isManualStop(deps, c.name) ||
    (c.state === 'exited' && (c.lastExit?.code === 0 || c.lastExit?.code === 143) && !c.lastExit?.oom) ||
    (panelStop?.action === 'stop' && now - panelStop.at < 300_000);
  if (manual) return false;
  return c.state === 'dead' || (c.state === 'exited' && (c.lastExit?.code !== 0 || !!c.lastExit?.oom));
}
