import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { sessions } from '../db/schema.js';

export type Session = typeof sessions.$inferSelect;
export interface SessionInfo {
  id: string;
  current: boolean;
  userAgent: string | null;
  ip: string | null;
  createdAt: number;
  lastSeenAt: number;
}

export const SESSION_COOKIE = 'vigiarr_sid';
export const SESSION_MAX_AGE_S = 400 * 24 * 60 * 60;
/** An admin session that has not passed two-factor authentication is only valid for 10 minutes. */
export const PENDING_TTL_MS = 10 * 60 * 1000;
export const LAST_SEEN_THROTTLE_MS = 60 * 1000;
/** Days of inactivity after which the server invalidates a session (VIGIARR_SESSION_IDLE_DAYS, 30 by default). */
export const DEFAULT_SESSION_IDLE_DAYS = 30;

export function sessionIdleMs(env: NodeJS.ProcessEnv = process.env): number {
  const days = Number(env.VIGIARR_SESSION_IDLE_DAYS);
  return (Number.isFinite(days) && days > 0 ? days : DEFAULT_SESSION_IDLE_DAYS) * 24 * 60 * 60 * 1000;
}

/** Only the token hash is stored in the DB; the session id is that hash. */
export const sessionIdOf = (token: string) => createHash('sha256').update(token).digest('base64url');

export function createSession(
  db: Db,
  userId: number,
  meta: { totpPassed: boolean; ip?: string; userAgent?: string },
  clock: () => number = Date.now,
): string {
  const token = randomBytes(32).toString('base64url');
  const now = clock();
  db.insert(sessions)
    .values({ id: sessionIdOf(token), userId, totpPassed: meta.totpPassed, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null, createdAt: now, lastSeenAt: now })
    .run();
  return token;
}

/** Looks up by token. Returns the session with the lastSeenAt from before this visit. */
export function getSession(db: Db, token: string, clock: () => number = Date.now, idleMs: number = sessionIdleMs()): Session | undefined {
  const id = sessionIdOf(token);
  const s = db.select().from(sessions).where(eq(sessions.id, id)).get();
  if (!s) return undefined;
  const now = clock();
  if (!s.totpPassed && now - s.createdAt > PENDING_TTL_MS) {
    // Only admins have pending sessions (family members log in with totpPassed=true).
    revokeSession(db, id);
    return undefined;
  }
  // Idle expiry on the server (the cookie alone is not enough: it may have been copied).
  if (now - s.lastSeenAt > idleMs) {
    revokeSession(db, id);
    return undefined;
  }
  if (now - s.lastSeenAt > LAST_SEEN_THROTTLE_MS) db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, id)).run();
  return s;
}

export function revokeSession(db: Db, id: string): void {
  db.delete(sessions).where(eq(sessions.id, id)).run();
}

export function revokeSessionByToken(db: Db, token: string): void {
  revokeSession(db, sessionIdOf(token));
}

export function revokeUserSession(db: Db, userId: number, id: string): boolean {
  return db.delete(sessions).where(and(eq(sessions.id, id), eq(sessions.userId, userId))).run().changes > 0;
}

export function revokeAllSessions(db: Db, userId: number, exceptId?: string): void {
  const all = db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId)).all();
  for (const s of all) if (s.id !== exceptId) revokeSession(db, s.id);
}

export function listSessions(db: Db, userId: number, currentId?: string): SessionInfo[] {
  return db
    .select()
    .from(sessions)
    .where(eq(sessions.userId, userId))
    .orderBy(desc(sessions.lastSeenAt))
    .all()
    .map((s) => ({ id: s.id, current: s.id === currentId, userAgent: s.userAgent, ip: s.ip, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt }));
}
