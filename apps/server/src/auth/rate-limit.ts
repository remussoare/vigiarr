import { and, eq, gt, lte, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { loginAttempts } from '../db/schema.js';

export const MAX_FAILURES = 5;
export const IP_MAX_FAILURES = 30;
export const WINDOW_MS = 15 * 60 * 1000;
/** Per-user limit for attempts from outside the home network, whatever the IP. */
export const USER_MAX_FAILURES = 20;
export const USER_WINDOW_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Checks and reserves an attempt in a single synchronous step (no races between simultaneous requests).
 * Returns the reservation id, or null if the limit has been reached.
 */
export function reserveAttempt(db: Db, key: string, now: number, max = MAX_FAILURES, windowMs = WINDOW_MS): number | null {
  return db.$client.transaction(() => {
    // Global cleanup: nothing is kept beyond the longest window (24 h).
    db.delete(loginAttempts).where(lte(loginAttempts.at, now - DAY_MS)).run();
    db.delete(loginAttempts).where(and(eq(loginAttempts.key, key), lte(loginAttempts.at, now - windowMs))).run();
    const n = db.select({ n: sql<number>`count(*)` }).from(loginAttempts).where(and(eq(loginAttempts.key, key), gt(loginAttempts.at, now - windowMs))).get()!.n;
    if (n >= max) return null;
    return db.insert(loginAttempts).values({ key, at: now }).returning({ id: loginAttempts.id }).get().id;
  })();
}

/** Cancels a reservation (the attempt succeeded). */
export function releaseAttempt(db: Db, id: number): void {
  db.delete(loginAttempts).where(eq(loginAttempts.id, id)).run();
}

export function clearFailedLogins(db: Db, key: string): void {
  db.delete(loginAttempts).where(eq(loginAttempts.key, key)).run();
}
