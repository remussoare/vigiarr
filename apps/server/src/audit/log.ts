import { desc, lt } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { auditLog } from '../db/schema.js';

export interface AuditEntry {
  id: number;
  userId: number | null;
  action: string;
  target: string;
  details: unknown;
  at: number;
}

export function logAudit(
  db: Db,
  e: { userId: number | null; action: string; target: string; details?: unknown },
  clock: () => number = Date.now,
): void {
  db.insert(auditLog).values({ userId: e.userId, action: e.action, target: e.target, details: e.details ?? null, at: clock() }).run();
}

export function listAudit(db: Db, opts: { limit: number; before?: number }): AuditEntry[] {
  const q = db.select().from(auditLog);
  const rows = (opts.before ? q.where(lt(auditLog.at, opts.before)) : q).orderBy(desc(auditLog.at), desc(auditLog.id)).limit(opts.limit).all();
  return rows as AuditEntry[];
}
