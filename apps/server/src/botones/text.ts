import type { ButtonDo, CasaAction } from '@vigiarr/shared';
import type { Device } from '../casa/catalog.js';
import { hhmmOf, stateLabelEs } from '../rules/labels.js';
import { t, type MessageKey } from '../i18n/index.js';

/** Devices that are grammatically feminine in Spanish ("la puerta", "la luz", "la persiana", "la escena"): "Abierta", not "Abierto". */
const FEMININE = new Set(['light', 'blind', 'garage', 'scene']);

/** Device actions whose result is a participle (with a feminine variant in the catalog). */
const PARTICIPLE = new Set<CasaAction['action']>(['turn_on', 'turn_off', 'toggle', 'open', 'close', 'stop', 'activate']);

/** What was done, in the past tense ("Abierta", "Brillo ajustado al 50 %"). */
export function doneWhat(casa: CasaAction, dev?: Pick<Device, 'kind'>): string {
  if (PARTICIPLE.has(casa.action)) return t(`buttons.done.${casa.action}${dev && FEMININE.has(dev.kind) ? '.f' : ''}` as MessageKey);
  const v = casa.value;
  switch (casa.action) {
    case 'lights_off': return t('buttons.done.lights_off');
    case 'brightness': return t('buttons.done.brightness', { value: String(v) });
    case 'position': return t('buttons.done.position', { value: String(v) });
    case 'temperature': return t('buttons.done.temperature', { value: String(v) });
    case 'mode': {
      const mode = stateLabelEs(dev as Device | undefined, String(v));
      return casa.temperature !== undefined ? t('buttons.done.modeTemp', { mode, temp: casa.temperature }) : t('buttons.done.mode', { mode });
    }
    case 'preset': return t('buttons.done.preset', { value: String(v) });
    case 'fan': return t('buttons.done.fan', { value: String(v) });
    case 'swing': return t('buttons.done.swing', { value: String(v) });
    default: return t('buttons.done.generic');
  }
}

/** "✅ Abierta por Carlos a las 18:03". */
export function doneLine(what: ButtonDo, by: string, at: number, dev?: Pick<Device, 'kind'>): string {
  const time = hhmmOf(at);
  if (what.kind === 'casa') return `✅ ${t('buttons.done.line', { what: doneWhat(what, dev), by, time })}`;
  if (what.kind === 'docker') {
    const key = what.op === 'start' ? 'buttons.done.dockerStart' : what.op === 'stop' ? 'buttons.done.dockerStop' : 'buttons.done.dockerRestart';
    return `✅ ${t('buttons.done.line', { what: t(key, { container: what.container }), by, time })}`;
  }
  if (what.kind === 'camera_motion') {
    return `✅ ${t('buttons.done.line', { what: t(what.enabled ? 'buttons.done.cameraMotionOn' : 'buttons.done.cameraMotionOff'), by, time })}`;
  }
  if (what.kind === 'media_torrents') {
    return `✅ ${t('buttons.done.line', { what: t(what.pause ? 'buttons.done.mediaPause' : 'buttons.done.mediaResume'), by, time })}`;
  }
  return `🚫 ${t('buttons.done.dismissed', { by, time })}`;
}

/** "No se pudo abrir: Home Assistant no ha respondido". */
export function failLine(what: ButtonDo, reason: string): string {
  const verb =
    what.kind === 'casa' ? t(`buttons.verb.${what.action}` as MessageKey)
    : what.kind === 'docker' ? t('buttons.fail.docker')
    : what.kind === 'camera_motion' ? t('buttons.fail.cameraMotion')
    : what.kind === 'media_torrents' ? t('buttons.fail.media')
    : t('buttons.fail.dismiss');
  return `❌ ${t('buttons.fail.line', { verb, reason })}`;
}
