import { beforeEach, describe, it, expect } from 'vitest';
import type { AutomationRule } from '@vigiarr/shared';
import { describeRule } from '../src/pages/settings/automations/rule-text';
import { setTestLanguage } from './i18n-helpers';

const r = (p: Partial<AutomationRule>): AutomationRule => ({ id: 'x', name: 'x', description: '', category: 'casa', enabled: true, cooldownMinutes: 5, conditions: [], actions: [], triggerCount: 0, createdAt: 0, updatedAt: 0, triggers: [{ domain: 'casa', event: 'everyone_left' }], ...p });
const names = new Map([['light.cocina', 'Cocina'], ['cover.garaje_x', 'Puerta garaje']]);

describe('describeRule (es)', () => {
  beforeEach(async () => {
    await setTestLanguage('es');
  });

  it('tells in one sentence when it fires and what it does', () => {
    expect(describeRule(r({ triggers: [{ domain: 'casa', event: 'everyone_left' }], actions: [{ type: 'casa_action', casa: { entityId: 'cover.garaje_x', action: 'close' } }] }), names)).toBe('Cuando se va el último de casa → cierra Puerta garaje');
    expect(describeRule(r({ triggers: [{ domain: 'casa', event: 'state_changed', entityId: 'light.cocina' }], actions: [{ type: 'telegram', telegram: { message: 'hola' } }, { type: 'alert', alert: { level: 'aviso', title: 'Luz', detail: 'd' } }] }), names)).toBe('Cuando Cocina se enciende o se abre → manda un Telegram, avisa «Luz»');
    expect(describeRule(r({ triggers: [{ domain: 'casa', event: 'state_changed', entityId: 'light.cocina', state: 'off' }], actions: [] }), names)).toBe('Cuando Cocina se apaga → no hace nada');
    expect(describeRule(r({ triggers: [{ domain: 'docker', event: 'container_down' }], actions: [{ type: 'docker_restart', docker: { containerName: '{{container}}', action: 'restart' } }] }))).toBe('Cuando un contenedor se cae por un error → reinicia el contenedor caído');
    expect(describeRule(r({ triggers: [{ domain: 'servidor', event: 'disk_threshold', threshold: 92 }], conditions: [{ type: 'presence', target: 'everyone_away', operator: 'is_true' }], actions: [{ type: 'media_pause_torrents' }, { type: 'cleanup_run' }] }))).toBe('Cuando un disco supera el 92 %, y si no hay nadie en casa → pausa las descargas, limpia con Cleanuparr (ya no funciona: quítalo)');
    // media and Cleanuparr triggers
    const t = (event: string, extra: object = {}) => describeRule(r({ triggers: [{ domain: 'media', event, ...extra }], actions: [{ type: 'alert', alert: { level: 'info', title: 'A', detail: 'd' } }] }));
    expect(t('download_failed')).toBe('Cuando Radarr o Sonarr descartan una descarga → avisa «A»');
    expect(t('download_failed', { mediaSource: 'sonarr' })).toBe('Cuando Sonarr descarta una descarga → avisa «A»');
    expect(t('cleanuparr_removed')).toBe('Cuando Cleanuparr elimina descargas → avisa «A»');
    expect(t('cleanuparr_cleaned')).toBe('Cuando Cleanuparr limpia descargas ya sembradas → avisa «A»');
    expect(t('cleanuparr_strikes')).toBe('Cuando Cleanuparr da strikes → avisa «A»');
    expect(t('cleanuparr_unhealthy')).toBe('Cuando un cliente de descargas o un Arr no responde → avisa «A»');
    expect(t('cleanuparr_job_failed')).toBe('Cuando un trabajo de Cleanuparr falla → avisa «A»');
    expect(describeRule(r({ triggers: [{ domain: 'media', event: 'jellyfin_item_added', mediaSource: 'jellyfin', mediaType: 'movie' }], actions: [{ type: 'alert', alert: { level: 'info', title: 'Estreno', detail: 'd' } }] }))).toBe('Cuando llega una película nueva a Jellyfin → avisa «Estreno»');
    expect(describeRule(r({ triggers: [{ domain: 'schedule', event: 'interval', intervalSeconds: 3600 }], actions: [{ type: 'telegram', telegram: { message: 'm' } }] }))).toBe('Cada 1 h → manda un Telegram');
    expect(describeRule(r({ triggers: [{ domain: 'casa', event: 'everyone_away' }], actions: [{ type: 'casa_action', casa: { entityId: '', action: 'lights_off' } }] }))).toBe('Cuando hay movimiento o se abre algo con la casa vacía → apaga todas las luces');
  });

  it('says what is missing if the rule is half-done', () => {
    expect(describeRule(r({ triggers: [{ domain: 'casa', event: 'everyone_left' }], actions: [{ type: 'casa_action', casa: { entityId: '', action: 'close' } }] }))).toBe('Cuando se va el último de casa → cierra (falta elegir el dispositivo)');
    expect(describeRule(r({ triggers: [], actions: [] }))).toBe('Falta el disparador → no hace nada');
    expect(describeRule(r({ triggers: [{ domain: 'schedule', event: 'time' }], actions: [] }))).toBe('A una hora (falta elegirla) → no hace nada');
  });

  it('several triggers are joined with “or” and the conditions with “and if”', () => {
    const rule = r({
      triggers: [{ domain: 'casa', event: 'state_changed', entityId: 'light.cocina', from: '*', to: '*' }, { domain: 'schedule', event: 'time', at: '23:00' }],
      conditions: [{ type: 'presence', target: 'everyone_away', operator: 'is_false' }],
      actions: [{ type: 'telegram', telegram: { message: 'm' } }],
    });
    expect(describeRule(rule, names)).toBe('Cuando Cocina cambia de estado o a las 23:00, y si hay alguien en casa → manda un Telegram');
    expect(describeRule(r({ triggers: [{ domain: 'schedule', event: 'time', at: '08:30' }, { domain: 'schedule', event: 'interval', intervalSeconds: 600 }], actions: [] }))).toBe('A las 08:30 o cada 10 min → no hace nada');
  });

  it('“at a time” states the days; “for” and the states carry the device type name', () => {
    const t = (x: object) => describeRule(r({ triggers: [{ domain: 'schedule', event: 'time', ...x }] as never, actions: [] }));
    expect(t({ at: '23:00', weekdays: [1, 2, 3, 4, 5] })).toBe('A las 23:00 de lunes a viernes → no hace nada');
    expect(t({ at: '23:00', weekdays: [6, 7] })).toBe('A las 23:00 los fines de semana → no hace nada');
    expect(t({ at: '23:00', weekdays: [1, 3] })).toBe('A las 23:00 los lunes y miércoles → no hace nada');
    expect(t({ at: '23:00', weekdays: [1, 2, 3, 4, 5, 6, 7] })).toBe('A las 23:00 → no hace nada');
    const aire = new Map([['climate.a', { kind: 'climate' as const, caps: { hvacModes: ['off', 'cool'] }, attrs: {} }]]);
    const rule = r({ triggers: [{ domain: 'casa', event: 'state_changed', entityId: 'climate.a', from: '*', to: 'cool', forMinutes: 10 }], actions: [] });
    expect(describeRule(rule, new Map([['climate.a', 'Aire']]), aire)).toBe('Cuando Aire pasa a «Frío» durante al menos 10 min → no hace nada');
  });

  it('the new conditions', () => {
    const c = (cond: object) => describeRule(r({ triggers: [{ domain: 'casa', event: 'someone_home' }], conditions: [cond as never], actions: [] }), names);
    expect(c({ type: 'device_state', target: 'light.cocina', operator: '==', value: 'on' })).toBe('Cuando llega alguien a casa, y si Cocina está «Encendida» → no hace nada');
    expect(c({ type: 'device_state', target: 'light.cocina', operator: '!=', value: 'off' })).toBe('Cuando llega alguien a casa, y si Cocina no está «Apagada» → no hace nada');
    expect(c({ type: 'time_range', after: '22:00', before: '06:00' })).toBe('Cuando llega alguien a casa, y si es entre las 22:00 y las 06:00 → no hace nada');
    expect(c({ type: 'time_range', after: '22:00', before: '06:00', weekdays: [5] })).toBe('Cuando llega alguien a casa, y si es entre las 22:00 y las 06:00 los viernes → no hace nada');
  });

  it('the new device actions', () => {
    const a = (casa: object) => describeRule(r({ actions: [{ type: 'casa_action', casa: casa as never }] }), names);
    expect(a({ entityId: 'light.cocina', action: 'brightness', value: 40 })).toBe('Cuando se va el último de casa → enciende Cocina al 40 %');
    expect(a({ entityId: 'light.cocina', action: 'position', value: 30 })).toBe('Cuando se va el último de casa → pone Cocina al 30 %');
    expect(a({ entityId: 'light.cocina', action: 'temperature', value: 24 })).toBe('Cuando se va el último de casa → pone Cocina a 24 °C');
    expect(a({ entityId: 'light.cocina', action: 'mode', value: 'cool', temperature: 24 })).toBe('Cuando se va el último de casa → pone Cocina en «Frío» a 24 °C');
    expect(a({ entityId: 'light.cocina', action: 'fan', value: 'high' })).toBe('Cuando se va el último de casa → pone el ventilador de Cocina en «Alta»');
    expect(a({ entityId: 'light.cocina', action: 'swing', value: 'vertical' })).toBe('Cuando se va el último de casa → pone la oscilación de Cocina en «Vertical»');
    expect(a({ entityId: 'light.cocina', action: 'preset', value: 'eco' })).toBe('Cuando se va el último de casa → pone el preajuste de Cocina en «Eco»');
    expect(a({ entityId: 'light.cocina', action: 'activate' })).toBe('Cuando se va el último de casa → activa Cocina');
    expect(a({ entityId: 'light.cocina', action: 'turn_off' })).toBe('Cuando se va el último de casa → apaga Cocina');
  });
});

describe('describeRule (en)', () => {
  it('tells the rule in English, with the same parts', () => {
    expect(describeRule(r({ triggers: [{ domain: 'casa', event: 'everyone_left' }], actions: [{ type: 'casa_action', casa: { entityId: 'cover.garaje_x', action: 'close' } }] }), names)).toBe('When the last person leaves home → closes Puerta garaje');
    expect(describeRule(r({ triggers: [{ domain: 'schedule', event: 'time', at: '23:00', weekdays: [1, 3] }], actions: [] }))).toBe('At 23:00 on Mondays and Wednesdays → does nothing');
    expect(describeRule(r({ triggers: [{ domain: 'schedule', event: 'time', at: '23:00', weekdays: [1, 2, 3, 4, 5] }], actions: [] }))).toBe('At 23:00 from Monday to Friday → does nothing');
    const rule = r({
      triggers: [{ domain: 'casa', event: 'state_changed', entityId: 'light.cocina', from: '*', to: '*' }, { domain: 'schedule', event: 'time', at: '23:00' }],
      conditions: [{ type: 'time_range', operator: '==', after: '22:00', before: '06:00' }],
      actions: [{ type: 'telegram', telegram: { message: 'm' } }, { type: 'alert', alert: { level: 'aviso', title: 'Luz', detail: 'd' } }],
    });
    expect(describeRule(rule, names)).toBe('When Cocina changes state or at 23:00, and if it is between 22:00 and 06:00 → sends a Telegram message, raises the alert “Luz”');
    expect(describeRule(r({ actions: [{ type: 'casa_action', casa: { entityId: 'light.cocina', action: 'mode', value: 'cool', temperature: 24 } }] }), names)).toBe('When the last person leaves home → sets Cocina to “Cool” at 24 °C');
  });
});
