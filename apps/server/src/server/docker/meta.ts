import { eq, sql } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { containerMeta } from '../../db/schema.js';
import type { ContainerMetaView } from './model.js';

/** First time the panel sees Docker: everything visible. Afterwards, anything unknown comes in as "new". */
export function syncMeta(db: Db, names: string[], now: number): void {
  const empty = db.select({ n: sql<number>`count(*)` }).from(containerMeta).get()!.n === 0;
  for (const name of names) {
    db.insert(containerMeta).values({ name, status: empty ? 'visible' : 'new', firstSeenAt: now }).onConflictDoNothing().run();
  }
}

export function getMeta(db: Db): Map<string, ContainerMetaView> {
  return new Map(db.select().from(containerMeta).all().map((m) => [m.name, { status: m.status, important: m.important, icon: m.icon, url: m.url, links: m.links ?? null }]));
}

export function setMeta(db: Db, name: string, patch: Partial<ContainerMetaView>, now: number): void {
  db.insert(containerMeta)
    .values({ name, status: patch.status ?? 'visible', important: patch.important ?? false, icon: patch.icon ?? null, url: patch.url ?? null, links: patch.links ?? null, firstSeenAt: now })
    .onConflictDoUpdate({ target: containerMeta.name, set: Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) })
    .run();
}

export function isKnown(db: Db, name: string): boolean {
  return !!db.select().from(containerMeta).where(eq(containerMeta.name, name)).get();
}
