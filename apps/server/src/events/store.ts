import { desc, gte } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { systemEvents } from '../db/schema.js';

export type Severity = 'info' | 'warning' | 'critical';
export type SystemEvent = typeof systemEvents.$inferSelect;

/** Log of server and Docker events. The alerts center (Plan 4) turns them into alerts. */
export function recordEvent(db: Db, e: { type: string; target: string; severity: Severity; details?: unknown }, now: number): void {
  db.insert(systemEvents).values({ type: e.type, target: e.target, severity: e.severity, details: e.details ?? null, at: now }).run();
}

export function listEvents(db: Db, opts: { since?: number; limit: number }): SystemEvent[] {
  const q = db.select().from(systemEvents);
  return (opts.since ? q.where(gte(systemEvents.at, opts.since)) : q).orderBy(desc(systemEvents.at), desc(systemEvents.id)).limit(opts.limit).all();
}
