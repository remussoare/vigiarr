import { describe, it, expect } from 'vitest';
import { buildCatalog, type Overrides } from '../src/casa/catalog.js';
import { createFakeHa } from '../src/casa/fake-ha.js';
import fixture from './fixtures/ha-2026-10-16.json' with { type: 'json' };

const snap = () => createFakeHa(fixture).snapshot();
const none = (): Overrides => ({ entities: {}, zones: {} });
const zoneNames = (cat: ReturnType<typeof buildCatalog>, floor: string) => cat.floors.find((f) => f.id === floor)!.zones.map((z) => z.name);

describe('catalog with today\'s real Home Assistant', () => {
  const cat = buildCatalog(snap(), none());

  it('without settings: floors and zones exactly as they come from Home Assistant, in its order', () => {
    expect(cat.floors.map((f) => f.name)).toEqual(['Planta Baja', 'Planta Alta', 'Exterior', 'Sin planta']);
    expect(zoneNames(cat, 'planta_baja')).toEqual(['Cocina', 'Entrada', 'Salón', 'Pasillo']);
    expect(zoneNames(cat, 'planta_alta')).toEqual(['Dormitorio', 'Habitación Infantil', 'Ático', 'Baño']);
    expect(zoneNames(cat, 'exterior')).toEqual(['Jardín', 'Calle']);
    // Without settings no floor is "outdoor" (it is set in Settings › Home).
    expect(cat.floors.every((f) => f.outdoor === false)).toBe(true);
  });

  it('with the user\'s settings: Bathroom inside Bedroom, Entrance in Outdoor, Services hidden, Outdoor marked as outdoor', () => {
    const c = buildCatalog(snap(), { entities: {}, zones: { bano: { zoneId: 'dormitorio' }, entrada_escalera_0: { floor: 'exterior' }, various: { hidden: 1 } }, outdoor: ['exterior'] });
    expect(c.floors.map((f) => f.name)).toEqual(['Planta Baja', 'Planta Alta', 'Exterior']);
    expect(zoneNames(c, 'exterior')).toEqual(['Entrada', 'Jardín', 'Calle']);
    expect(c.floors.find((f) => f.id === 'exterior')!.outdoor).toBe(true);
    const dorm = c.floors.flatMap((f) => f.zones).find((z) => z.id === 'dormitorio')!;
    expect(dorm.devices).toContain('cover.bano_dormitorio');
    const names = c.floors.flatMap((f) => f.zones.map((z) => z.name));
    expect(names).not.toContain('Baño');
    expect(names).not.toContain('Terraza');
    expect(names).not.toContain('Servicios');
  });

  it('11 lights and only the two bedroom lamps have brightness', () => {
    const lights = Object.values(cat.devices).filter((d) => d.kind === 'light');
    expect(lights).toHaveLength(11);
    expect(lights.filter((d) => d.caps.brightness).map((d) => d.id).sort()).toEqual(['light.lampara_derecha', 'light.lampara_izquierda_dormitorio']);
    expect(cat.devices['light.lampara_derecha'].caps.color).toBe(true);
    expect(cat.devices['switch.luz_centro_salon'].caps.brightness).toBeFalsy();
  });

  it('the living room has 4 lights and 2 blinds', () => {
    const salon = cat.floors.flatMap((f) => f.zones).find((z) => z.id === 'salon')!;
    const of = (k: string) => salon.devices.filter((i) => cat.devices[i].kind === k).map((i) => cat.devices[i].name);
    expect(of('light')).toHaveLength(4);
    expect(of('blind').sort()).toEqual(['Puerta', 'TV']);
  });

  it('heating only off and heat; the A/C switches and the SD camera are hidden', () => {
    expect(cat.devices['climate.netatmo_smart_thermostat'].caps.hvacModes).toEqual(['off', 'heat']);
    expect(Object.keys(cat.devices).filter((i) => i.startsWith('switch.dormitorio_aire_acondicionado_'))).toEqual([]);
    expect(cat.devices['camera.camara_jardin_2_sd']).toBeUndefined();
    expect(cat.devices['camera.camara_jardin_2']).toBeDefined();
  });

  it('the garage is the cover; the duplicate switch does not appear', () => {
    expect(cat.devices['switch.puerta_garaje']).toBeUndefined();
    expect(cat.devices['cover.puerta_garaje'].kind).toBe('garage');
  });

  it('cameras are linked to the motion sensor of their device', () => {
    expect(cat.devices['camera.calle'].attrs.motionSensor).toBe('binary_sensor.calle_motion_alarm');
    expect(cat.devices['camera.infantil'].attrs.motionSensor).toBe('binary_sensor.infantil_motion_alarm');
  });

  it('zone temperature: climate, otherwise sensor; people and weather', () => {
    const z = (id: string) => cat.floors.flatMap((f) => f.zones).find((x) => x.id === id)!;
    expect(z('salon').temp).toBe(22.9);
    expect(z('atico').temp).toBe(24);
    expect(cat.people.map((p) => [p.name, p.home])).toEqual([['Ana Ejemplo', true], ['Luis Ejemplo', null]]);
    expect(cat.weather).toMatchObject({ temp: 18.7, feels: 17.3, condition: 'clear-night', humidity: 57, wind: 7.2 });
  });

  it('default quick access: only turn off lights (no device chosen by the code)', () => {
    expect(cat.quick.map((q) => q.id)).toEqual(['lights-off']);
  });

  it('those marked in Settings come out with their name (from HA or the one set in Settings) and their shape by type', () => {
    const c = buildCatalog(snap(), { entities: { 'scene.activa_ver_pelicula': { name: 'Cine' } }, zones: {}, quick: ['cover.puerta_garaje', 'scene.activa_ver_pelicula', 'switch.termo'] });
    expect(c.quick.map((q) => [q.label, q.kind])).toEqual([[c.devices['cover.puerta_garaje'].name, 'garage'], ['Cine', 'scene'], [c.devices['switch.termo'].name, 'toggle']]);
    expect(c.quick[0].sub).toBe('closed');
  });

  it('old settings ("garage", "scene:…") do not choose devices on their own', () => {
    const c = buildCatalog(snap(), { entities: {}, zones: {}, quick: ['lights-off', 'garage', 'scene:scene.activa_ver_pelicula'] });
    expect(c.quick.map((q) => q.id)).toEqual(['lights-off', 'scene.activa_ver_pelicula']);
  });

  it('without a connection the catalog is empty', () => {
    expect(buildCatalog(snap(), none(), 'unset')).toMatchObject({ status: 'unset', floors: [], devices: {} });
  });
});

describe('admin settings', () => {
  it('a hidden override hides the appliance', () => {
    const cat = buildCatalog(snap(), { entities: { 'switch.luz_centro_salon': { hidden: 1 } }, zones: {} });
    expect(cat.devices['switch.luz_centro_salon']).toBeUndefined();
  });
  it('placing in a zone an appliance that was hidden (no area in HA) adds it to the house', () => {
    expect(buildCatalog(snap(), none()).devices['climate.haier_ac']).toBeUndefined();
    const cat = buildCatalog(snap(), { entities: { 'climate.haier_ac': { zone: 'salon' } }, zones: {} });
    expect(cat.devices['climate.haier_ac']).toBeDefined();
    expect(cat.floors.flatMap((f) => f.zones).find((z) => z.id === 'salon')!.devices).toContain('climate.haier_ac');
  });
  it('an appliance with no automatic type is added by choosing type and zone', () => {
    const cat = buildCatalog(snap(), { entities: { 'media_player.safari_iphone': { zone: 'salon', kind: 'media' } }, zones: {} });
    expect(cat.devices['media_player.safari_iphone']?.kind).toBe('media');
  });
  it('if it is also marked as hidden, it stays hidden', () => {
    const cat = buildCatalog(snap(), { entities: { 'climate.haier_ac': { zone: 'salon', hidden: 1 } }, zones: {} });
    expect(cat.devices['climate.haier_ac']).toBeUndefined();
  });
  it('a zone override moves it', () => {
    const cat = buildCatalog(snap(), { entities: { 'switch.luz_centro_salon': { zone: 'cocina', name: 'Lámpara' } }, zones: {} });
    expect(cat.devices['switch.luz_centro_salon'].name).toBe('Lámpara');
    const cocina = cat.floors.flatMap((f) => f.zones).find((z) => z.id === 'cocina')!;
    expect(cocina.devices).toContain('switch.luz_centro_salon');
  });
  it('a zone override changes name, floor and hides it', () => {
    const cat = buildCatalog(snap(), { entities: {}, zones: { calle: { floor: 'planta_baja', name: 'Acera' }, jardin: { hidden: 1 } } });
    expect(cat.floors.find((f) => f.id === 'planta_baja')!.zones.map((z) => z.name)).toContain('Acera');
    expect(cat.floors.find((f) => f.id === 'exterior')).toBeUndefined();
  });
  it('a new entity is new until it is marked as added', () => {
    const before = buildCatalog(snap(), none());
    expect(before.devices['switch.luz_centro_salon'].isNew).toBe(true);
    const after = buildCatalog(snap(), { entities: { 'switch.luz_centro_salon': { added: true } }, zones: {} });
    expect(after.devices['switch.luz_centro_salon'].isNew).toBe(false);
    expect(after.devices['switch.luz_cocina'].isNew).toBe(true);
  });
  it('an entity deleted from Home Assistant disappears even if it has settings', () => {
    const s = snap();
    delete (s.states as Record<string, unknown>)['switch.luz_cocina'];
    const cat = buildCatalog(s, { entities: { 'switch.luz_cocina': { name: 'X', added: true } }, zones: {} });
    expect(cat.devices['switch.luz_cocina']).toBeUndefined();
  });
});

import { openDb } from '../src/db/index.js';
import { addAll, loadOverrides, patchEntity, patchZone } from '../src/casa/overrides.js';

describe('settings saved in the database', () => {
  it('they are saved, applied and "Add all" removes the labels', () => {
    const db = openDb(':memory:');
    patchEntity(db, 'switch.luz_centro_salon', { name: 'Techo', hidden: null }, 1);
    patchZone(db, 'calle', { name: 'Acera' });
    patchZone(db, 'calle', { floor: 'planta_baja' });
    const cat = buildCatalog(snap(), loadOverrides(db));
    expect(cat.devices['switch.luz_centro_salon'].name).toBe('Techo');
    expect(cat.devices['switch.luz_centro_salon'].isNew).toBe(false);
    expect(cat.floors.find((f) => f.id === 'planta_baja')!.zones.map((z) => z.name)).toContain('Acera');
    const newIds = Object.values(cat.devices).filter((d) => d.isNew).map((d) => d.id);
    expect(newIds.length).toBeGreaterThan(10);
    addAll(db, newIds, 2);
    expect(Object.values(buildCatalog(snap(), loadOverrides(db)).devices).some((d) => d.isNew)).toBe(false);
  });
});
