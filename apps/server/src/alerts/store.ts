import { eq } from 'drizzle-orm';
import { settings } from '../db/schema.js';
import type { Db } from '../db/index.js';

const DISMISSED_KEY = 'alerts.dismissed';

/**
 * Gets the set of alert IDs muted by the user from SQLite.
 */
export function getDismissedAlerts(db: Db): Set<string> {
  try {
    const row = db.select().from(settings).where(eq(settings.key, DISMISSED_KEY)).get();
    if (row && Array.isArray(row.value)) {
      return new Set(row.value.filter((x): x is string => typeof x === 'string'));
    }
  } catch {
    /* fallback if the table were not yet initialized */
  }
  return new Set();
}

/**
 * Saves a muted alert in SQLite, persistent across restarts.
 */
export function saveDismissedAlert(db: Db, id: string): Set<string> {
  const set = getDismissedAlerts(db);
  set.add(id);
  const arr = Array.from(set);
  db.insert(settings)
    .values({ key: DISMISSED_KEY, value: arr })
    .onConflictDoUpdate({ target: settings.key, set: { value: arr } })
    .run();
  return set;
}

/**
 * Restores all muted alerts in SQLite.
 */
export function clearDismissedAlerts(db: Db): Set<string> {
  db.insert(settings)
    .values({ key: DISMISSED_KEY, value: [] })
    .onConflictDoUpdate({ target: settings.key, set: { value: [] } })
    .run();
  return new Set();
}

/** Removes from the dismissed ones those no longer active: if the problem returns, it is seen again. */
export function forgetDismissedAlerts(db: Db, ids: string[]): void {
  if (!ids.length) return;
  const set = getDismissedAlerts(db);
  for (const id of ids) set.delete(id);
  const arr = Array.from(set);
  db.insert(settings)
    .values({ key: DISMISSED_KEY, value: arr })
    .onConflictDoUpdate({ target: settings.key, set: { value: arr } })
    .run();
}
