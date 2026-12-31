import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { getNotificationSettings, saveNotificationSettings } from '../src/notifications/store.js';
import { saveSettings } from '../src/settings/store.js';
import { ensureBotCommandsRegistered, handleMenuCallback, handleMenuMessage, isCameraAlertMuted } from '../src/botones/menu.js';
import { createUptimeMonitor } from '../src/server/uptime/monitor.js';
import { getDismissedAlerts } from '../src/alerts/store.js';
import { listOnvifCameras, upsertOnvifCamera } from '../src/casa/onvif-store.js';

describe('Telegram interactive menu & alert callbacks', () => {
  it('ignores commands from unauthorized chats and responds to /menu from authorized chat', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 10 } }), { status: 200 });
    };
    const { deps } = await makeApp({ notificationsFetch: fakeFetch });
    const cur = getNotificationSettings(deps.db, deps.config.secretKey);
    saveNotificationSettings(
      deps.db,
      { ...cur, telegram: { ...cur.telegram, enabled: true, botToken: '123:tok', chatId: '4242' } },
      deps.config.secretKey,
    );

    // Unauthorized chat -> ignored
    await handleMenuMessage(deps, '123:tok', { message_id: 1, chat: { id: 9999 }, text: '/menu' });
    expect(calls).toHaveLength(0);

    // Authorized chat -> sends main menu with Media + Home + Cameras + Energy + Docker + Server + Summary
    await handleMenuMessage(deps, '123:tok', { message_id: 2, chat: { id: 4242 }, text: '/menu' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/sendMessage');
    const kb = calls[0].body.reply_markup.inline_keyboard;
    expect(kb.flat().map((b: any) => b.callback_data)).toEqual([
      'vg:casa',
      'vg:cams',
      'vg:media',
      'vg:energy',
      'vg:docker',
      'vg:server',
      'vg:network',
      'vg:summary',
    ]);
  });

  it('handles vg:server, vg:dismiss, vg:mute_cam, vg:mute_cam2, vg:arm_indoor and setMyCommands', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const { deps } = await makeApp({ notificationsFetch: fakeFetch });
    const cur = getNotificationSettings(deps.db, deps.config.secretKey);
    saveNotificationSettings(
      deps.db,
      { ...cur, telegram: { ...cur.telegram, enabled: true, botToken: '123:tok-new', chatId: '4242' } },
      deps.config.secretKey,
    );
    const mon = createUptimeMonitor(deps.db, { name: 'Web', url: 'http://127.0.0.1:1/health', intervalSec: 60 });
    const camIn = upsertOnvifCamera(deps.db, deps.config.secretKey, {
      name: 'Salón',
      host: '192.168.1.70',
      outdoor: false,
      motionAlerts: false,
      enabled: true,
    });

    // Server view edits the message
    await handleMenuCallback(deps, '123:tok-new', {
      id: 'cb1',
      data: 'vg:server',
      message: { message_id: 10, chat: { id: 4242 } },
    });
    expect(calls.some((c) => c.url.includes('/editMessageText') && c.body.text.includes('Web'))).toBe(true);

    // Dismiss alert persists dismissal
    await handleMenuCallback(deps, '123:tok-new', {
      id: 'cb2',
      data: `vg:dismiss:uptime:down:${mon.id}`,
      message: { message_id: 11, chat: { id: 4242 } },
    });
    expect(getDismissedAlerts(deps.db).has(`uptime:down:${mon.id}`)).toBe(true);

    // Mute camera 30m & 2h
    await handleMenuCallback(deps, '123:tok-new', {
      id: 'cb3',
      data: 'vg:mute_cam:onvif:cam1',
      message: { message_id: 12, chat: { id: 4242 } },
    });
    expect(isCameraAlertMuted('onvif:cam1')).toBe(true);

    await handleMenuCallback(deps, '123:tok-new', {
      id: 'cb4',
      data: 'vg:mute_cam2:onvif:cam2',
      message: { message_id: 13, chat: { id: 4242 } },
    });
    expect(isCameraAlertMuted('onvif:cam2')).toBe(true);

    // Arm & disarm indoor cameras from Telegram
    await handleMenuCallback(deps, '123:tok-new', {
      id: 'cb5',
      data: 'vg:arm_indoor',
      message: { message_id: 14, chat: { id: 4242 } },
    });
    expect(listOnvifCameras(deps.db).find((c) => c.id === camIn.id)?.motionAlerts).toBe(true);

    await handleMenuCallback(deps, '123:tok-new', {
      id: 'cb6',
      data: 'vg:disarm_indoor',
      message: { message_id: 14, chat: { id: 4242 } },
    });
    expect(listOnvifCameras(deps.db).find((c) => c.id === camIn.id)?.motionAlerts).toBe(false);

    // Register native Telegram slash commands once per token, and re-sync on language toggle en -> es -> en
    await ensureBotCommandsRegistered(deps, '123:tok-new');
    await ensureBotCommandsRegistered(deps, '123:tok-new'); // deduped
    saveSettings(deps.db, { language: 'es' });
    await ensureBotCommandsRegistered(deps, '123:tok-new');
    saveSettings(deps.db, { language: 'en' });
    await ensureBotCommandsRegistered(deps, '123:tok-new');
    const cmdCalls = calls.filter((c) => c.url.includes('/setMyCommands'));
    expect(cmdCalls).toHaveLength(3);
    expect(cmdCalls[0].body.commands.map((x: any) => x.command)).toContain('rooms');
    expect(cmdCalls[1].body.commands.map((x: any) => x.command)).toContain('habitaciones');
    expect(cmdCalls[2].body.commands.map((x: any) => x.command)).toContain('rooms');
  });

  it('controls Casa rooms, individual lights, blinds, climate temperature/modes, plugs and security via Telegram', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const haCalls: Array<{ domain: string; service: string; data: any; entityId?: string }> = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 20 } }), { status: 200 });
    };

    const longLightId = 'light.luz_techo_habitacion_principal_con_nombre_muy_largo_de_mas_de_sesenta_bytes';
    const snapshot = {
      floors: [{ floor_id: 'f1', name: 'Planta 1', level: 1 }],
      areas: [{ area_id: 'salon', name: 'Salón', floor_id: 'f1', icon: 'mdi:sofa' }],
      devices: [],
      entities: [
        { entity_id: longLightId, area_id: 'salon', device_id: null, name: 'Luz Salón', original_name: 'Luz Salón' },
        { entity_id: 'cover.persiana_salon', area_id: 'salon', device_id: null, name: 'Persiana Salón', original_name: 'Persiana Salón' },
        { entity_id: 'climate.ac_salon', area_id: 'salon', device_id: null, name: 'AC Salón', original_name: 'AC Salón' },
        { entity_id: 'switch.tv_plug', area_id: 'salon', device_id: null, name: 'Enchufe TV', original_name: 'Enchufe TV' },
        { entity_id: 'binary_sensor.puerta_entrada', area_id: 'salon', device_id: null, name: 'Puerta Entrada', original_name: 'Puerta Entrada' },
      ],
      states: {
        [longLightId]: { entity_id: longLightId, state: 'on', attributes: { friendly_name: 'Luz Salón', brightness: 204 } },
        'cover.persiana_salon': { entity_id: 'cover.persiana_salon', state: 'open', attributes: { friendly_name: 'Persiana Salón', current_position: 80, device_class: 'shutter' } },
        'climate.ac_salon': { entity_id: 'climate.ac_salon', state: 'cool', attributes: { friendly_name: 'AC Salón', current_temperature: 24, temperature: 22, hvac_modes: ['cool', 'heat', 'off'], min_temp: 16, max_temp: 30, target_temp_step: 1 } },
        'switch.tv_plug': { entity_id: 'switch.tv_plug', state: 'off', attributes: { friendly_name: 'Enchufe TV', device_class: 'outlet' } },
        'binary_sensor.puerta_entrada': { entity_id: 'binary_sensor.puerta_entrada', state: 'on', attributes: { friendly_name: 'Puerta Entrada', device_class: 'door' } },
      },
    };
    const fakeHa: any = {
      status: () => 'connected',
      snapshot: () => snapshot,
      onChange: () => () => {},
      onStatus: () => () => {},
      callService: async (domain: string, service: string, data: any, entityId?: string) => {
        haCalls.push({ domain, service, data, entityId });
      },
      start: () => {},
      stop: () => {},
      restart: () => {},
    };

    const { deps } = await makeApp({ notificationsFetch: fakeFetch, ha: fakeHa });
    const cur = getNotificationSettings(deps.db, deps.config.secretKey);
    saveNotificationSettings(
      deps.db,
      { ...cur, telegram: { ...cur.telegram, enabled: true, botToken: '123:tok-casa', chatId: '4242', casaChatId: '5555' } },
      deps.config.secretKey,
    );

    // 1. Family chat opens /casa -> sees Rooms, Lights, Blinds, Climate, Plugs, Security buttons
    await handleMenuMessage(deps, '123:tok-casa', { message_id: 1, chat: { id: 5555 }, text: '/casa' });
    const casaMsg = calls.at(-1)!.body;
    const casaButtons: any[] = casaMsg.reply_markup.inline_keyboard.flat();
    for (const b of casaButtons) {
      if (b.callback_data) expect(Buffer.byteLength(b.callback_data, 'utf8')).toBeLessThanOrEqual(64);
    }
    expect(casaButtons.some((b) => b.callback_data === 'vg:rooms:0')).toBe(true);
    expect(casaButtons.some((b) => b.callback_data === 'vg:lights:0')).toBe(true);
    expect(casaButtons.some((b) => b.callback_data === 'vg:blinds:0')).toBe(true);
    expect(casaButtons.some((b) => b.callback_data === 'vg:appliances:0')).toBe(true);
    expect(casaButtons.some((b) => b.callback_data === 'vg:security')).toBe(true);

    // 2. Open Rooms -> open Salón -> toggle long-ID light -> verify callback_data <= 64 bytes and light.turn_off called
    await handleMenuCallback(deps, '123:tok-casa', { id: 'r1', data: 'vg:rooms:0', message: { message_id: 20, chat: { id: 5555 } } });
    const roomBtn = calls.at(-1)!.body.reply_markup.inline_keyboard.flat().find((b: any) => b.callback_data?.startsWith('vg:room:'));
    expect(roomBtn).toBeTruthy();

    await handleMenuCallback(deps, '123:tok-casa', { id: 'r2', data: roomBtn.callback_data, message: { message_id: 20, chat: { id: 5555 } } });
    const roomBtns: any[] = calls.at(-1)!.body.reply_markup.inline_keyboard.flat();
    const lightBtn = roomBtns.find((b) => b.text.includes('Luz Salón'));
    expect(Buffer.byteLength(lightBtn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
    await handleMenuCallback(deps, '123:tok-casa', { id: 'r3', data: lightBtn.callback_data, message: { message_id: 20, chat: { id: 5555 } } });
    expect(haCalls.some((c) => c.domain === 'light' && c.service === 'turn_off' && c.entityId === longLightId)).toBe(true);

    // 3. Individual blind stop button
    const stopBlindBtn = roomBtns.find((b) => b.text === '⏹️');
    await handleMenuCallback(deps, '123:tok-casa', { id: 'b1', data: stopBlindBtn.callback_data, message: { message_id: 20, chat: { id: 5555 } } });
    expect(haCalls.some((c) => c.domain === 'cover' && c.service === 'stop_cover' && c.entityId === 'cover.persiana_salon')).toBe(true);

    // 4. Climate: /clima jumps straight to single AC -> +1°C -> set heat mode
    await handleMenuMessage(deps, '123:tok-casa', { message_id: 2, chat: { id: 5555 }, text: '/clima' });
    const clBtns: any[] = calls.at(-1)!.body.reply_markup.inline_keyboard.flat();
    const plusBtn = clBtns.find((b) => b.callback_data?.endsWith(':+'));
    const heatBtn = clBtns.find((b) => b.callback_data?.endsWith(':heat'));
    await handleMenuCallback(deps, '123:tok-casa', { id: 'c1', data: plusBtn.callback_data, message: { message_id: 20, chat: { id: 5555 } } });
    expect(haCalls.some((c) => c.domain === 'climate' && c.service === 'set_temperature' && c.data.temperature === 23)).toBe(true);
    await handleMenuCallback(deps, '123:tok-casa', { id: 'c2', data: heatBtn.callback_data, message: { message_id: 20, chat: { id: 5555 } } });
    expect(haCalls.some((c) => c.domain === 'climate' && c.service === 'set_hvac_mode' && c.data.hvac_mode === 'heat')).toBe(true);

    // 5. Security view lists open door
    await handleMenuCallback(deps, '123:tok-casa', { id: 's1', data: 'vg:security', message: { message_id: 20, chat: { id: 5555 } } });
    expect(calls.at(-1)!.body.text).toContain('Puerta Entrada');
  });
});
