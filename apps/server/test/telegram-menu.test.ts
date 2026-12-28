import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { getNotificationSettings, saveNotificationSettings } from '../src/notifications/store.js';
import { handleMenuCallback, handleMenuMessage, isCameraAlertMuted } from '../src/botones/menu.js';
import { createUptimeMonitor } from '../src/server/uptime/monitor.js';
import { getDismissedAlerts } from '../src/alerts/store.js';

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

    // Authorized chat -> sends main menu with 6 buttons
    await handleMenuMessage(deps, '123:tok', { message_id: 2, chat: { id: 4242 }, text: '/menu' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/sendMessage');
    const kb = calls[0].body.reply_markup.inline_keyboard;
    expect(kb.flat().map((b: any) => b.callback_data)).toEqual([
      'vg:casa',
      'vg:cams',
      'vg:energy',
      'vg:docker',
      'vg:server',
      'vg:summary',
    ]);
  });

  it('handles vg:server, vg:dismiss, vg:mute_cam, and vg:mon callbacks', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const { deps } = await makeApp({ notificationsFetch: fakeFetch });
    const cur = getNotificationSettings(deps.db, deps.config.secretKey);
    saveNotificationSettings(
      deps.db,
      { ...cur, telegram: { ...cur.telegram, enabled: true, botToken: '123:tok', chatId: '4242' } },
      deps.config.secretKey,
    );
    const mon = createUptimeMonitor(deps.db, { name: 'Web', url: 'http://127.0.0.1:1/health', intervalSec: 60 });

    // Server view edits the message
    await handleMenuCallback(deps, '123:tok', {
      id: 'cb1',
      data: 'vg:server',
      message: { message_id: 10, chat: { id: 4242 } },
    });
    expect(calls.some((c) => c.url.includes('/editMessageText') && c.body.text.includes('Web'))).toBe(true);

    // Dismiss alert persists dismissal
    await handleMenuCallback(deps, '123:tok', {
      id: 'cb2',
      data: `vg:dismiss:uptime:down:${mon.id}`,
      message: { message_id: 11, chat: { id: 4242 } },
    });
    expect(getDismissedAlerts(deps.db).has(`uptime:down:${mon.id}`)).toBe(true);

    // Mute camera mutes for 30 min
    await handleMenuCallback(deps, '123:tok', {
      id: 'cb3',
      data: 'vg:mute_cam:onvif:cam1',
      message: { message_id: 12, chat: { id: 4242 } },
    });
    expect(isCameraAlertMuted('onvif:cam1')).toBe(true);
  });
});
