import type { Db } from '../db/index.js';
import { getSettings, saveSettings } from '../settings/store.js';
import { patchZone } from './overrides.js';
import { casaZone } from '../db/schema.js';

/**
 * Demo Home settings: the same ones the user would set in Settings › Home for the snapshot of their
 * Home Assistant (they are not part of the logic: in production everything comes from Home Assistant or Settings).
 * They are only applied if there are no zone settings yet, so as not to overwrite what is changed in the demo.
 */
export function applyDemoCasaSettings(db: Db): void {
  if (db.select().from(casaZone).all().length === 0) {
    patchZone(db, 'bano', { zoneId: 'dormitorio' });
    patchZone(db, 'entrada_escalera_0', { floor: 'exterior' });
    patchZone(db, 'various', { hidden: 1 });
  }
  const s = getSettings(db);
  const patch: Parameters<typeof saveSettings>[1] = {};
  if (!s.casaOutdoor) patch.casaOutdoor = ['exterior'];
  // Marked quick access items (also fixes those of an old demo, with "garage" / "scene:…").
  if (!s.casaQuick || s.casaQuick.some((q) => q === 'garage' || q.startsWith('scene:'))) patch.casaQuick = ['lights-off', 'cover.puerta_garaje', 'scene.activa_ver_pelicula'];
  if (Object.keys(patch).length) saveSettings(db, patch);
}
