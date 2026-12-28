const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Most common Home Assistant icons (mdi:…) → Material Symbols. */
const MDI: Record<string, string> = {
  lightbulb: 'lightbulb', 'lightbulb-outline': 'lightbulb', 'ceiling-light': 'light', 'floor-lamp': 'floor_lamp', 'desk-lamp': 'table_lamp', lamp: 'table_lamp',
  'wall-sconce': 'wall_lamp', 'outdoor-lamp': 'deck', 'led-strip': 'light', 'string-lights': 'light',
  speaker: 'speaker', 'speaker-wireless': 'speaker', 'audio-video': 'speaker', television: 'tv', 'television-classic': 'tv', 'apple-tv': 'tv', cast: 'cast', 'play-circle': 'play_circle',
  'water-boiler': 'water_heater', 'water-pump': 'water_pump', pool: 'pool', sprinkler: 'sprinkler', 'sprinkler-variant': 'sprinkler', 'water': 'water_drop', fan: 'mode_fan',
  'power-socket-eu': 'power', 'power-plug': 'power', 'coffee-maker': 'coffee_maker', 'washing-machine': 'local_laundry_service', fountain: 'water_drop',
};
const fromHa = (haIcon?: string | null) => (haIcon?.startsWith('mdi:') ? MDI[haIcon.slice(4)] : undefined);

/** Icon for a light: the Home Assistant one; otherwise, by generic words in the name. */
export function lightIcon(name: string, haIcon?: string | null): string {
  const ha = fromHa(haIcon);
  if (ha) return ha;
  const n = norm(name);
  if (/sofa/.test(n)) return 'weekend';
  if (/\btv\b|tele/.test(n)) return 'tv';
  if (/terraza|porche/.test(n)) return 'deck';
  if (/lampara|lamp/.test(n)) return 'floor_lamp';
  if (/valla/.test(n)) return 'fence';
  if (/comedor/.test(n)) return 'dining';
  if (/cocina/.test(n)) return 'kitchen';
  if (/pasillo/.test(n)) return 'door_sliding';
  return 'light';
}
/** Icon for a player: the Home Assistant one, then its type (device_class), then generic words. */
export function mediaIcon(name: string, haIcon?: string | null, deviceClass?: string | null): string {
  const ha = fromHa(haIcon);
  if (ha) return ha;
  if (deviceClass === 'speaker' || deviceClass === 'receiver') return 'speaker';
  if (deviceClass === 'tv') return 'tv';
  const n = norm(name);
  if (/amplificador|altavoz|receptor|speaker/.test(n)) return 'speaker';
  if (/\btv\b|tele/.test(n)) return 'tv';
  return 'play_circle';
}
/** Icon for a plugged-in appliance: the Home Assistant one; otherwise, by generic words. */
export function applianceIcon(name: string, haIcon?: string | null): string {
  const ha = fromHa(haIcon);
  if (ha) return ha;
  const n = norm(name);
  if (/termo|calentador/.test(n)) return 'water_heater';
  if (/depuradora|piscina/.test(n)) return 'pool';
  if (/riego|cesped|plantas/.test(n)) return 'water_drop';
  if (/nebuliz/.test(n)) return 'mist';
  return 'power';
}
