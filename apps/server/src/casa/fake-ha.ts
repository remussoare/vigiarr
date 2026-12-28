import { PassThrough } from 'node:stream';
import type { HaEnergyPrefs, HaPort, HaSnapshot, HaState } from './ha-types.js';

export interface FakeHa extends HaPort {
  /** Nudges the energy sensors a little and toggles some states (to see real time in the demo). */
  tick(): void;
  /** Changes a state as if Home Assistant had done it (for tests). */
  setState(entityId: string, state: string, attributes?: Record<string, unknown>): void;
}

interface Fixture {
  states: HaState[];
  areas: HaSnapshot['areas'];
  floors: HaSnapshot['floors'];
  devices: HaSnapshot['devices'];
  entities: HaSnapshot['entities'];
  energyPrefs?: HaEnergyPrefs;
  config?: { version?: string; location_name?: string };
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
  return Number.isFinite(n) && v !== '' ? n : null;
};
const hash = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);

const CAM_COLORS: Record<string, [string, string]> = {
  calle: ['#5b636d', '#262a30'],
  jardin: ['#4c6150', '#1d251f'],
  infantil: ['#5f5466', '#221d26'],
  pasillo: ['#5f5750', '#24201d'],
  entrada: ['#545963', '#202328'],
};

/** Simulated Home Assistant built from a real snapshot (demo mode and tests). */
export function createFakeHa(fixtureIn: unknown, opts: { clock?: () => number } = {}): FakeHa {
  const fx = fixtureIn as Fixture;
  const clock = opts.clock ?? Date.now;
  const states: Record<string, HaState> = {};
  for (const s of fx.states) states[s.entity_id] = JSON.parse(JSON.stringify(s));
  if (!states['camera.entrada']) {
    states['camera.entrada'] = {
      entity_id: 'camera.entrada',
      state: 'idle',
      attributes: { friendly_name: 'Cámara Entrada' },
      last_changed: new Date(clock()).toISOString(),
      last_updated: new Date(clock()).toISOString(),
    };
    if (fx.entities && !fx.entities.some((e) => e.entity_id === 'camera.entrada')) {
      fx.entities.push({
        area_id: 'entrada_escalera_0',
        device_id: 'demo_camera_entrada_dev',
        disabled_by: null,
        entity_category: null,
        entity_id: 'camera.entrada',
        hidden_by: null,
        name: 'Entrada',
        original_name: 'Entrada',
        platform: 'demo',
      });
    }
  }
  const snap = (): HaSnapshot => ({
    states,
    areas: fx.areas,
    floors: fx.floors,
    devices: fx.devices,
    entities: fx.entities,
    config: { version: fx.config?.version ?? '', locationName: fx.config?.location_name ?? '' },
  });
  let current = snap();
  const cbs = new Set<(s: HaState) => void>();
  const stCbs = new Set<() => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  function set(entityId: string, state: string, attrs: Record<string, unknown> = {}) {
    const prev = states[entityId] ?? { entity_id: entityId, state, attributes: {} };
    const next: HaState = { ...prev, state, attributes: { ...prev.attributes, ...attrs }, last_changed: new Date(clock()).toISOString(), last_updated: new Date(clock()).toISOString() };
    states[entityId] = next;
    current = { ...current, states };
    for (const cb of cbs) cb(next);
  }

  function coverTo(id: string, pos: number) {
    set(id, pos <= 0 ? 'closed' : 'open', { current_position: pos, is_closed: pos <= 0 });
  }
  function later(ms: number, fn: () => void) {
    const t = setTimeout(() => { timers.delete(t); fn(); }, ms);
    t.unref?.();
    timers.add(t);
  }

  function call(domain: string, service: string, data: Record<string, any>, id: string) {
    const cur = states[id];
    if (!cur) throw new Error('entity_not_found');
    switch (`${domain}.${service}`) {
      case 'light.turn_on': {
        const a: Record<string, unknown> = {};
        if (data.brightness_pct != null) a.brightness = Math.round((data.brightness_pct / 100) * 255);
        if (data.hs_color) a.hs_color = data.hs_color;
        return set(id, 'on', a);
      }
      case 'light.turn_off':
      case 'switch.turn_off':
      case 'media_player.turn_off':
        return set(id, 'off');
      case 'switch.turn_on':
      case 'media_player.turn_on':
        return set(id, 'on');
      case 'light.toggle':
      case 'switch.toggle':
        return set(id, cur.state === 'on' ? 'off' : 'on');
      case 'cover.open_cover':
        if (/garage|gate/.test(String(cur.attributes.device_class))) {
          set(id, 'opening');
          return later(8000, () => set(id, 'open', { is_closed: false }));
        }
        return coverTo(id, 100);
      case 'cover.close_cover':
        if (/garage|gate/.test(String(cur.attributes.device_class))) {
          set(id, 'closing');
          return later(8000, () => set(id, 'closed', { is_closed: true }));
        }
        return coverTo(id, 0);
      case 'cover.stop_cover':
        return set(id, cur.state);
      case 'cover.set_cover_position':
        return coverTo(id, Number(data.position));
      case 'climate.set_temperature':
        return set(id, cur.state, { temperature: data.temperature });
      case 'climate.set_hvac_mode':
        return set(id, String(data.hvac_mode), {});
      case 'climate.set_fan_mode':
        return set(id, cur.state, { fan_mode: data.fan_mode });
      case 'climate.set_swing_mode':
        return set(id, cur.state, { swing_mode: data.swing_mode });
      case 'media_player.volume_set':
        return set(id, cur.state === 'off' ? 'on' : cur.state, { volume_level: data.volume_level });
      case 'scene.turn_on': {
        for (const e of (cur.attributes.entity_id as string[] | undefined) ?? []) {
          const d = e.split('.')[0];
          if (d === 'light' || d === 'switch') set(e, 'off');
          else if (d === 'media_player') set(e, 'on');
        }
        return;
      }
      default:
        throw new Error('service_not_found');
    }
  }

  const daySeries = (id: string, startMs: number, endMs: number): [number, number | null][] => {
    const base = num(states[id]?.state) ?? 0;
    const h = hash(id);
    const out: [number, number | null][] = [];
    const step = 10 * 60_000;
    const isSoc = /soc/.test(id);
    for (let t = startMs; t <= endMs; t += step) {
      const day = ((t - startMs) / 86_400_000) * 2 * Math.PI;
      let v: number;
      if (isSoc) v = Math.max(8, Math.min(100, 55 + 40 * Math.sin(day * 1 - 1.2)));
      else if (/pv/.test(id)) v = Math.max(0, base + 2400 * Math.max(0, Math.sin(day - 1.6)) * (1 - ((h % 3) * 0.08)));
      else v = Math.max(0, base * (0.92 + 0.16 * Math.sin(day * 1 + (h % 7))));
      out.push([t, Math.round(v * 10) / 10]);
    }
    return out;
  };

  return {
    status: () => 'connected',
    snapshot: () => current,
    onChange(cb) {
      cbs.add(cb);
      return () => cbs.delete(cb);
    },
    onStatus(cb) {
      stCbs.add(cb);
      return () => stCbs.delete(cb);
    },
    async callService(domain, service, data, entityId) {
      call(domain, service, data, entityId);
    },
    async history(ids, startMs, endMs) {
      const out: Record<string, [number, number | null][]> = {};
      for (const id of ids) out[id] = daySeries(id, startMs, endMs);
      return out;
    },
    async statistics(ids, startMs, endMs) {
      const out: Record<string, { start: number; change: number | null }[]> = {};
      const days = Math.max(1, Math.round((endMs - startMs) / 86_400_000));
      for (const id of ids) {
        const base = num(states[id]?.state) ?? 6;
        const h = hash(id);
        out[id] = Array.from({ length: days }, (_, i) => ({ start: startMs + i * 86_400_000, change: Math.round(base * (0.55 + 0.1 * ((i * 3 + h) % 6)) * 10) / 10 }));
      }
      return out;
    },
    async cameraSnapshot(entityId) {
      const key = Object.keys(CAM_COLORS).find((k) => entityId.includes(k)) ?? 'jardin';
      const [a, b] = CAM_COLORS[key];
      // Test image that clearly looks like a camera: sky, ground, a silhouette and the time (changes on every refresh).
      const hora = new Date(clock()).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const nombre = (states[entityId]?.attributes?.friendly_name as string | undefined) ?? entityId;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><path d="M0 128 L80 104 L150 118 L230 96 L320 112 L320 180 L0 180Z" fill="#00000055"/><rect x="40" y="78" width="70" height="50" fill="#ffffff22"/><path d="M36 80 L75 54 L114 80Z" fill="#ffffff2e"/><circle cx="246" cy="44" r="14" fill="#ffffff26"/><text x="10" y="18" font-family="monospace" font-size="11" fill="#ffffffcc">${nombre.replace(/[<&>]/g, '')}</text><text x="310" y="18" text-anchor="end" font-family="monospace" font-size="11" fill="#ffffffcc">${hora}</text><text x="160" y="170" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#ffffff80">imagen de prueba (demo)</text></svg>`;
      return { contentType: 'image/svg+xml', body: Buffer.from(svg) };
    },
    async cameraStream(entityId, signal) {
      const boundary = 'vigiarrframe';
      const stream = new PassThrough();
      const pushFrame = async () => {
        if (signal.aborted || stream.destroyed) return;
        const snap = await this.cameraSnapshot(entityId);
        if (signal.aborted || stream.destroyed) return;
        stream.write(`--${boundary}\r\nContent-Type: ${snap.contentType}\r\nContent-Length: ${snap.body.length}\r\n\r\n`);
        stream.write(snap.body);
        stream.write('\r\n');
      };
      void pushFrame();
      const iv = setInterval(() => void pushFrame(), 1000);
      const cleanup = () => {
        clearInterval(iv);
        if (!stream.destroyed) stream.end();
      };
      if (signal.aborted) cleanup();
      else signal.addEventListener('abort', cleanup, { once: true });
      stream.once('close', cleanup);
      return { contentType: `multipart/x-mixed-replace; boundary=${boundary}`, stream };
    },
    async energyPrefs() {
      return fx.energyPrefs ?? {};
    },
    start() {},
    restart() {},
    stop() {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    },
    setState: (id, state, attrs) => set(id, state, attrs ?? {}),
    tick() {
      // The street motion sensor turns on every other cycle.
      const motion = states['binary_sensor.calle_motion_alarm'];
      if (motion && motion.state !== 'unavailable') set(motion.entity_id, motion.state === 'on' ? 'off' : 'on');
      for (const id of Object.keys(states)) {
        if (!/^sensor\.solarman_(pv\d_power|total_load_power|battery_power|total_grid_power)$/.test(id)) continue;
        const n = num(states[id].state);
        if (n == null || n === 0) continue;
        set(id, String(Math.round(n * (0.96 + Math.random() * 0.08))));
      }
    },
  };
}
