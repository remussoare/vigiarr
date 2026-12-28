import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import { settings } from '../src/db/schema.js';
import { getNotificationSettings } from '../src/notifications/store.js';

const TOKEN = '123456:ABCdefGHIjklMNOpqrSTUvwx';

async function admin() {
  const sent: { url: string; body: string }[] = [];
  const notificationsFetch = (async (url: string, init: { body: string }) => {
    sent.push({ url, body: init.body });
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  const { app, deps } = await makeApp({ notificationsFetch });
  deps.alertsRealtime?.stop();
  await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  const cookie = await adminCookie(app);
  const put = (body: unknown) => app.inject({ method: 'PUT', url: '/api/admin/notifications', headers: { cookie }, payload: body });
  const get = async () => (await app.inject({ method: 'GET', url: '/api/admin/notifications', headers: { cookie } })).json();
  return { app, deps, cookie, put, get, sent };
}

describe('Notifications: protected tokens', () => {
  it('the Telegram and ntfy tokens are stored encrypted and the API only shows the last characters', async () => {
    const { deps, put, get } = await admin();
    const base = await get();
    await put({ ...base, telegram: { ...base.telegram, enabled: true, botToken: TOKEN, chatId: '1' }, ntfy: { ...base.ntfy, token: 'tk_secreto_ntfy_1234' } });
    const raw = JSON.stringify(deps.db.select().from(settings).where(eq(settings.key, 'notifications.config')).get()?.value);
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toContain('tk_secreto_ntfy_1234');
    const shown = await get();
    expect(shown.telegram.botToken).toBe('••••Uvwx');
    expect(shown.ntfy.token).toBe('••••1234');
    expect(getNotificationSettings(deps.db, deps.config.secretKey).telegram.botToken).toBe(TOKEN);
  });

  it('saving the form with the masked token keeps the real token', async () => {
    const { deps, put, get } = await admin();
    const base = await get();
    await put({ ...base, telegram: { ...base.telegram, enabled: true, botToken: TOKEN, chatId: '1' } });
    const shown = await get();
    await put({ ...shown, quietHoursEnabled: true });
    expect(getNotificationSettings(deps.db, deps.config.secretKey).telegram.botToken).toBe(TOKEN);
  });

  it('the test button with the masked token uses the real token', async () => {
    const { app, cookie, put, get, sent } = await admin();
    const base = await get();
    await put({ ...base, telegram: { ...base.telegram, enabled: true, botToken: TOKEN, chatId: '1' } });
    const shown = await get();
    const r = await app.inject({ method: 'POST', url: '/api/admin/notifications/test', headers: { cookie }, payload: { channel: 'telegram', telegram: shown.telegram } });
    expect(r.statusCode).toBe(200);
    expect(sent.at(-1)!.url).toContain(`/bot${TOKEN}/`);
  });
});

describe('Notifications: edited masked token', () => {
  it('typing after ••••1234 is not treated as "no changes"', async () => {
    const { put, get } = await admin();
    const base = await get();
    await put({ ...base, telegram: { ...base.telegram, enabled: true, botToken: TOKEN, chatId: '1' } });
    const shown = await get();
    const r = await put({ ...shown, telegram: { ...shown.telegram, botToken: `${shown.telegram.botToken}nuevo` } });
    expect(r.statusCode).toBe(400);
  });
});
