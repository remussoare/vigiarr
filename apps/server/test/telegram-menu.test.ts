import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { getNotificationSettings, saveNotificationSettings } from '../src/notifications/store.js';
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

    // Register native Telegram slash commands once per token
    await ensureBotCommandsRegistered(deps, '123:tok-new');
    const cmdCalls = calls.filter((c) => c.url.includes('/setMyCommands'));
    expect(cmdCalls).toHaveLength(1);
    expect(cmdCalls[0].body.commands.map((x: any) => x.command)).toContain('search');
  });
});
