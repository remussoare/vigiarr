import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { casaEntity, casaZone } from '../db/schema.js';
import { getSettings } from '../settings/store.js';
import type { EntityOv, FloorId, Kind, Overrides, ZoneOv } from './catalog.js';

/** The admin's settings (casa_entity and casa_zone tables) and the quick access items. */
export function loadOverrides(db: Db): Overrides {
  const entities: Overrides['entities'] = {};
  for (const r of db.select().from(casaEntity).all()) {
    entities[r.entityId] = { name: r.name, kind: r.kind as Kind | null, zone: r.zone, hidden: r.hidden, sort: r.sort, added: r.added === 1 };
  }
  const zones: Overrides['zones'] = {};
  for (const r of db.select().from(casaZone).all()) {
    zones[r.areaId] = { zoneId: r.zoneId, floor: r.floor as FloorId | null, name: r.name, icon: r.icon, hidden: r.hidden, sort: r.sort };
  }
  const st = getSettings(db);
  return { entities, zones, quick: st.casaQuick, outdoor: st.casaOutdoor };
}

export type EntityPatch = Partial<Pick<EntityOv, 'name' | 'kind' | 'zone' | 'hidden' | 'sort'>> & { added?: boolean };

export function patchEntity(db: Db, id: string, p: EntityPatch, now: number): void {
  const set: Record<string, unknown> = {};
  for (const k of ['name', 'kind', 'zone', 'hidden', 'sort'] as const) if (k in p) set[k] = p[k] ?? null;
  if (p.added !== undefined) set.added = p.added ? 1 : 0;
  const existing = db.select().from(casaEntity).where(eq(casaEntity.entityId, id)).get();
  if (existing) {
    if (Object.keys(set).length) db.update(casaEntity).set(set).where(eq(casaEntity.entityId, id)).run();
  } else {
    // Touching a device marks it as seen (it stops being "new").
    db.insert(casaEntity).values({ entityId: id, seenAt: now, added: 1, ...set }).run();
  }
}

/** Marks all these devices as added (those that were still "new"). */
export function addAll(db: Db, ids: string[], now: number): void {
  for (const id of ids) {
    db.insert(casaEntity).values({ entityId: id, seenAt: now, added: 1 }).onConflictDoUpdate({ target: casaEntity.entityId, set: { added: 1 } }).run();
  }
}

export type ZonePatch = Partial<Pick<ZoneOv, 'zoneId' | 'floor' | 'name' | 'icon' | 'hidden' | 'sort'>>;

export function patchZone(db: Db, areaId: string, p: ZonePatch): void {
  const set: Record<string, unknown> = {};
  for (const k of ['zoneId', 'floor', 'name', 'icon', 'hidden', 'sort'] as const) if (k in p) set[k] = p[k] ?? null;
  const existing = db.select().from(casaZone).where(eq(casaZone.areaId, areaId)).get();
  if (existing) {
    if (Object.keys(set).length) db.update(casaZone).set(set).where(eq(casaZone.areaId, areaId)).run();
  } else db.insert(casaZone).values({ areaId, ...set }).run();
}
