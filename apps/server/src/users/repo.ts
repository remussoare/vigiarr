import { eq, sql } from 'drizzle-orm';
import type { PublicUser, Role } from '@vigiarr/shared';
import type { Db } from '../db/index.js';
import { users } from '../db/schema.js';
import { hashPassword } from '../auth/passwords.js';

export type User = typeof users.$inferSelect;

export function toPublicUser(u: User): PublicUser {
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    theme: u.theme,
    totpEnabled: u.totpEnabled,
    seerrUserId: u.seerrUserId,
    permissions: u.permissions ?? null,
  };
}

export function countUsers(db: Db): number {
  return db.select({ n: sql<number>`count(*)` }).from(users).get()!.n;
}

export async function createUser(db: Db, u: { username: string; password: string; role: Role }, clock: () => number = Date.now): Promise<User> {
  const passwordHash = await hashPassword(u.password);
  return db.insert(users).values({ username: u.username.toLowerCase(), passwordHash, role: u.role, createdAt: clock() }).returning().get();
}

export function findUserByUsername(db: Db, name: string): User | undefined {
  return db.select().from(users).where(eq(users.username, name.toLowerCase())).get();
}

export function getUser(db: Db, id: number): User | undefined {
  return db.select().from(users).where(eq(users.id, id)).get();
}
