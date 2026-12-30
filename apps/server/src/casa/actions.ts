import { t } from '../i18n/index.js';
import type { Device } from './catalog.js';

export interface ActionInput { action?: unknown; value?: unknown; confirm?: unknown }
export type Resolved =
  | { ok: true; domain: string; service: string; data: Record<string, unknown>; label: string }
  | { ok: false; status: 400 | 403; error: 'not_allowed' | 'bad_request' | 'confirm_required' };

const deny = (): Resolved => ({ ok: false, status: 403, error: 'not_allowed' });
const bad = (error: 'bad_request' | 'confirm_required' = 'bad_request'): Resolved => ({ ok: false, status: 400, error });
const ok = (domain: string, service: string, label: string, data: Record<string, unknown> = {}): Resolved => ({ ok: true, domain, service, data, label });
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Closed list of actions per device type. Any other combination is `not_allowed` (403);
 * an out-of-range value is `bad_request` (400); opening or closing the garage requires `confirm: true`.
 */
export function resolveAction(d: Device, input: ActionInput): Resolved {
  const a = input.action;
  const v = input.value;
  const isMqtt = d.id.startsWith('mqtt:');
  const domain = isMqtt
    ? d.kind === 'light'
      ? 'light'
      : d.kind === 'appliance'
        ? 'switch'
        : d.kind === 'blind' || d.kind === 'garage'
          ? 'cover'
          : 'mqtt'
    : d.id.split('.')[0];
  switch (d.kind) {
    case 'light': {
      if (domain !== 'light' && domain !== 'switch') return deny();
      if (a === 'on' || a === 'off' || a === 'toggle') return ok(domain, a === 'toggle' ? 'toggle' : `turn_${a}`, a === 'off' ? t('casa.action.off') : a === 'on' ? t('casa.action.on') : t('casa.action.toggle'));
      if (a === 'brightness') {
        if (domain !== 'light' || !d.caps.brightness) return deny();
        if (!isNum(v) || v < 0 || v > 100) return bad();
        return ok('light', 'turn_on', t('casa.action.brightness'), { brightness_pct: Math.round(v) });
      }
      if (a === 'color') {
        if (domain !== 'light' || !d.caps.color) return deny();
        const c = v as { h?: unknown; s?: unknown } | null;
        if (!c || !isNum(c.h) || !isNum(c.s) || c.h < 0 || c.h > 360 || c.s < 0 || c.s > 100) return bad();
        return ok('light', 'turn_on', t('casa.action.color'), { hs_color: [c.h, c.s] });
      }
      return deny();
    }
    case 'blind': {
      if (domain !== 'cover') return deny();
      if (a === 'open') return ok('cover', 'open_cover', t('casa.action.up'));
      if (a === 'close') return ok('cover', 'close_cover', t('casa.action.down'));
      if (a === 'stop') return ok('cover', 'stop_cover', t('casa.action.stop'));
      if (a === 'position') {
        if (!isNum(v) || v < 0 || v > 100) return bad();
        return ok('cover', 'set_cover_position', t('casa.action.position'), { position: Math.round(v) });
      }
      return deny();
    }
    case 'garage': {
      if (domain !== 'cover') return deny();
      if (a !== 'open' && a !== 'close') return deny();
      if (input.confirm !== true) return bad('confirm_required');
      return a === 'open' ? ok('cover', 'open_cover', t('casa.action.open')) : ok('cover', 'close_cover', t('casa.action.close'));
    }
    case 'climate': {
      if (domain !== 'climate') return deny();
      if (a === 'temperature') {
        const min = d.caps.minTemp ?? 7;
        const max = d.caps.maxTemp ?? 35;
        const step = d.caps.step ?? 0.5;
        if (!isNum(v) || v < min || v > max) return bad();
        const temp = Math.round(v / step) * step;
        return ok('climate', 'set_temperature', t('casa.action.temperature'), { temperature: Math.round(temp * 100) / 100 });
      }
      // Turning off a climate device: its "off" mode (any integration supports it); if it has none, climate.turn_off.
      if (a === 'off') return d.caps.hvacModes?.includes('off') ? ok('climate', 'set_hvac_mode', t('casa.action.off'), { hvac_mode: 'off' }) : ok('climate', 'turn_off', t('casa.action.off'));
      if (a === 'mode') return typeof v === 'string' && d.caps.hvacModes?.includes(v) ? ok('climate', 'set_hvac_mode', t('casa.action.mode'), { hvac_mode: v }) : bad();
      if (a === 'fan') return typeof v === 'string' && d.caps.fanModes?.includes(v) ? ok('climate', 'set_fan_mode', t('casa.action.fan'), { fan_mode: v }) : bad();
      if (a === 'preset') return typeof v === 'string' && d.caps.presetModes?.includes(v) ? ok('climate', 'set_preset_mode', t('casa.action.preset'), { preset_mode: v }) : bad();
      if (a === 'swing') return typeof v === 'string' && d.caps.swingModes?.includes(v) ? ok('climate', 'set_swing_mode', t('casa.action.swing'), { swing_mode: v }) : bad();
      return deny();
    }
    case 'media': {
      if (domain !== 'media_player') return deny();
      if (a === 'on') return ok('media_player', 'turn_on', t('casa.action.on'));
      if (a === 'off') return ok('media_player', 'turn_off', t('casa.action.off'));
      if (a === 'volume') {
        if (!isNum(v) || v < 0 || v > 100) return bad();
        return ok('media_player', 'volume_set', t('casa.action.volume'), { volume_level: Math.round(v) / 100 });
      }
      return deny();
    }
    case 'appliance': {
      if (domain !== 'switch') return deny();
      if (a === 'on') return ok('switch', 'turn_on', t('casa.action.on'));
      if (a === 'off') return ok('switch', 'turn_off', t('casa.action.off'));
      if (a === 'toggle') return ok('switch', 'toggle', t('casa.action.toggle'));
      return deny();
    }
    case 'scene': {
      if (domain !== 'scene' || a !== 'activate') return deny();
      return ok('scene', 'turn_on', t('casa.action.activate'));
    }
    default:
      return deny();
  }
}
