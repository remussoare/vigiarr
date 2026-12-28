import { beforeEach, describe, it, expect } from 'vitest';
import type { Device } from '../src/pages/casa/types';
import { deviceActionChips, groupDevices, matchesQuery, stateOptions, stateWord } from '../src/pages/settings/automations/catalog';
import casa from './fixtures/casa-state.json';
import { setTestLanguage } from './i18n-helpers';

const dev = (p: Partial<Device>): Device => ({ id: 'x.y', name: 'X', kind: 'light', zone: null, available: true, state: 'on', caps: {}, attrs: {}, isNew: false, ...p });
const labels = (d: Partial<Device>) => stateOptions(dev(d)).map((o) => o.label);

describe('States offered according to the device', () => {
  beforeEach(async () => {
    await setTestLanguage('es');
  });
  it('light and plug: On / Off', () => {
    expect(labels({ kind: 'light' })).toEqual(['Encendida', 'Apagada']);
    expect(labels({ kind: 'appliance' })).toEqual(['Encendida', 'Apagada']);
  });
  it('blind and garage: Open, Closed, Opening, Closing', () => {
    expect(labels({ kind: 'blind' })).toEqual(['Abierta', 'Cerrada', 'Abriéndose', 'Cerrándose']);
    expect(labels({ kind: 'garage' })).toEqual(['Abierta', 'Cerrada', 'Abriéndose', 'Cerrándose']);
  });
  it('climate: its real Home Assistant modes, in Spanish', () => {
    const d = dev({ kind: 'climate', caps: { hvacModes: ['off', 'heat', 'dry', 'cool', 'fan_only', 'heat_cool'] } });
    expect(stateOptions(d).map((o) => [o.value, o.label])).toEqual([['off', 'Apagado'], ['heat', 'Calor'], ['dry', 'Seco'], ['cool', 'Frío'], ['fan_only', 'Ventilador'], ['heat_cool', 'Calor y frío']]);
    expect(labels({ kind: 'climate', caps: { hvacModes: ['off', 'cool'] } })).toEqual(['Apagado', 'Frío']);
  });
  it('binary sensors according to their class', () => {
    expect(labels({ kind: 'sensor', attrs: { deviceClass: 'motion' } })).toEqual(['Movimiento', 'Sin movimiento']);
    expect(labels({ kind: 'sensor', attrs: { deviceClass: 'door' } })).toEqual(['Abierta', 'Cerrada']);
    expect(labels({ kind: 'sensor', attrs: { deviceClass: 'moisture' } })).toEqual(['Fuga', 'Seco']);
    expect(labels({ kind: 'sensor', attrs: { deviceClass: 'raro' } })).toEqual(['Activado', 'Desactivado']);
  });
  it('people and media', () => {
    expect(labels({ kind: 'person' })).toEqual(['En casa', 'Fuera']);
    expect(labels({ kind: 'media' })).toEqual(['Encendida', 'Apagada', 'Reproduciendo', 'En pausa']);
  });
  it('the lowercase state in the list respects the grammatical gender of the device', () => {
    expect(stateWord(dev({ kind: 'light' }), 'on')).toBe('encendida');
    expect(stateWord(dev({ kind: 'appliance' }), 'off')).toBe('apagado');
    expect(stateWord(dev({ kind: 'sensor', attrs: { deviceClass: 'motion' } }), 'off')).toBe('sin movimiento');
  });
});

describe('Actions offered according to the device', () => {
  beforeEach(async () => {
    await setTestLanguage('es');
  });
  it('each type has its own', () => {
    const l = (k: Device['kind']) => deviceActionChips(k).map((c) => c.label);
    expect(l('light')).toEqual(['Encender', 'Apagar', 'Alternar']);
    expect(l('blind')).toEqual(['Abrir', 'Cerrar', 'Parar', 'Posición']);
    expect(l('climate')).toEqual(['Apagar', 'Cambiar modo', 'Cambiar temperatura']);
    expect(deviceActionChips('climate', { fanModes: ['auto'], swingModes: ['off'], presetModes: ['eco'] }).map((c) => c.label)).toEqual(['Apagar', 'Cambiar modo', 'Cambiar temperatura', 'Cambiar preajuste', 'Cambiar ventilador', 'Cambiar oscilación']);
    expect(deviceActionChips('climate', { fanModes: [], swingModes: ['off'] }).map((c) => c.label)).toEqual(['Apagar', 'Cambiar modo', 'Cambiar temperatura', 'Cambiar oscilación']);
    expect(l('scene')).toEqual(['Activar']);
    expect(l('garage')).toEqual(['Abrir', 'Cerrar']);
  });
});

describe('Device picker', () => {
  beforeEach(async () => {
    await setTestLanguage('es');
  });
  const all = ['light', 'appliance', 'blind', 'sensor', 'scene', 'person', 'climate', 'garage', 'media'] as const;
  it('groups by “Floor · Room” in the house order, with people last', () => {
    const g = groupDevices(casa as never, [...all]);
    expect(g[0]).toMatchObject({ floor: 'Planta Baja', zone: 'Salón' });
    expect(g.map((x) => `${x.floor} · ${x.zone}`)).toContain('Planta Baja · Cocina');
    const firstExtra = g.findIndex((x) => x.floor === '');
    expect(g.slice(0, firstExtra).every((x) => x.floor !== '')).toBe(true);
    expect(g.slice(firstExtra).map((x) => x.zone)[0]).toBe('Personas');
  });
  it('filters by type', () => {
    const g = groupDevices(casa as never, ['climate']);
    expect(g.flatMap((x) => x.devices).every((d) => d.kind === 'climate')).toBe(true);
  });
  it('searches without accents or case in name, id, type and room', () => {
    const g = groupDevices(casa as never, [...all]);
    const found = (q: string) => g.flatMap((grp) => grp.devices.filter((d) => matchesQuery(d, grp, q)).map((d) => d.id));
    expect(found('SALON luz').length).toBeGreaterThan(0);
    expect(found('switch.luz_cocina')).toContain('switch.luz_cocina');
    expect(found('zzzz')).toEqual([]);
  });
});

describe('Catalog texts in English', () => {
  it('states, actions and gender of the state', () => {
    expect(labels({ kind: 'light' })).toEqual(['On', 'Off']);
    expect(labels({ kind: 'blind' })).toEqual(['Open', 'Closed', 'Opening', 'Closing']);
    expect(labels({ kind: 'sensor', attrs: { deviceClass: 'motion' } })).toEqual(['Motion', 'No motion']);
    expect(labels({ kind: 'climate', caps: { hvacModes: ['off', 'cool', 'heat_cool'] } })).toEqual(['Off', 'Cool', 'Heat/cool']);
    expect(stateWord(dev({ kind: 'light' }), 'on')).toBe('on');
    expect(stateWord(dev({ kind: 'appliance' }), 'off')).toBe('off');
    expect(deviceActionChips('light').map((c) => c.label)).toEqual(['Turn on', 'Turn off', 'Toggle']);
    expect(groupDevices(casa as never, ['person']).at(-1)?.zone).toBe('People');
  });
});
