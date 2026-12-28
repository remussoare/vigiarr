import { describe, it, expect } from 'vitest';
import { withUsers, adminCookie } from './auth-helpers.js';
import { getConnection } from '../src/connections/store.js';
import { listAudit } from '../src/audit/log.js';

describe('connections (admin)', () => {
  it('saves the key encrypted and only shows the last 4 characters', async () => {
    const { app, deps } = await withUsers();
    const cookie = await adminCookie(app);
    const put = await app.inject({ method: 'PUT', url: '/api/admin/connections/radarr', headers: { cookie }, payload: { url: 'http://192.168.1.10:7878', apiKey: 'abcdef1234' } });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ service: 'radarr', url: 'http://192.168.1.10:7878', apiKeyHint: '••••1234', lastStatus: 'unset' });
    const raw = JSON.stringify(deps.db.$client.prepare('select * from connections').all());
    expect(raw).not.toContain('abcdef1234');
    const list = await app.inject({ method: 'GET', url: '/api/admin/connections', headers: { cookie } });
    expect(list.json()).toHaveLength(16);
    expect(list.json().find((c: any) => c.service === 'seerr')).toMatchObject({ lastStatus: 'unset', url: '', apiKeyHint: null });
    expect(list.json().find((c: any) => c.service === 'ollama')).toMatchObject({ lastStatus: 'unset', url: '', apiKeyHint: null });
    expect(list.json().find((c: any) => c.service === 'openai')).toMatchObject({ lastStatus: 'unset', url: '', apiKeyHint: null });
    expect(list.json().find((c: any) => c.service === 'claude')).toMatchObject({ lastStatus: 'unset', url: '', apiKeyHint: null });
    expect(list.json().find((c: any) => c.service === 'gemini')).toMatchObject({ lastStatus: 'unset', url: '', apiKeyHint: null });
    expect(list.json().find((c: any) => c.service === 'openrouter')).toMatchObject({ lastStatus: 'unset', url: '', apiKeyHint: null });
    expect(JSON.stringify(list.json())).not.toContain('abcdef1234');
    expect(listAudit(deps.db, { limit: 5 }).map((a) => a.action)).toContain('connection.save');
    expect(JSON.stringify(listAudit(deps.db, { limit: 5 }))).not.toContain('abcdef1234');
  });

  it('editing without a key keeps the previous one; null deletes it', async () => {
    const { app, deps } = await withUsers();
    const cookie = await adminCookie(app);
    await app.inject({ method: 'PUT', url: '/api/admin/connections/radarr', headers: { cookie }, payload: { url: 'http://a:7878', apiKey: 'abcdef1234' } });
    await app.inject({ method: 'PUT', url: '/api/admin/connections/radarr', headers: { cookie }, payload: { url: 'http://a:7878/radarr' } });
    expect(getConnection(deps.db, deps.config.secretKey, 'radarr')).toEqual({ url: 'http://a:7878/radarr', apiKey: 'abcdef1234' });
    await app.inject({ method: 'PUT', url: '/api/admin/connections/radarr', headers: { cookie }, payload: { url: 'http://a:7878/radarr', apiKey: '' } });
    expect(getConnection(deps.db, deps.config.secretKey, 'radarr')!.apiKey).toBe('abcdef1234');
    await app.inject({ method: 'PUT', url: '/api/admin/connections/radarr', headers: { cookie }, payload: { url: 'http://a:7878/radarr', apiKey: null } });
    expect(getConnection(deps.db, deps.config.secretKey, 'radarr')!.apiKey).toBeNull();
  });

  it('unknown service or non-http URL → 400', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    expect((await app.inject({ method: 'PUT', url: '/api/admin/connections/nope', headers: { cookie }, payload: { url: 'http://x' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/admin/connections/radarr', headers: { cookie }, payload: { url: 'file:///etc/passwd' } })).statusCode).toBe(400);
  });

  it('testing a connection saves the result', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    await app.inject({ method: 'PUT', url: '/api/admin/connections/glances', headers: { cookie }, payload: { url: 'http://127.0.0.1:1' } });
    const t = await app.inject({ method: 'POST', url: '/api/admin/connections/glances/test', headers: { cookie } });
    expect(t.json().ok).toBe(false);
    const list = await app.inject({ method: 'GET', url: '/api/admin/connections', headers: { cookie } });
    expect(list.json().find((c: any) => c.service === 'glances')).toMatchObject({ lastStatus: 'error' });
  });

  it('testing a connection allows sending { url, apiKey } without having saved previously', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    // Without saving and without a body -> 404 not_configured
    const unconf = await app.inject({ method: 'POST', url: '/api/admin/connections/claude/test', headers: { cookie } });
    expect(unconf.statusCode).toBe(404);
    expect(unconf.json()).toEqual({ error: 'not_configured' });

    // Sending { url, apiKey } in the body tests it directly even if it is not in the database
    const t = await app.inject({
      method: 'POST',
      url: '/api/admin/connections/claude/test',
      headers: { cookie },
      payload: { url: 'http://127.0.0.1:1', apiKey: 'test-key' },
    });
    expect(t.statusCode).toBe(200);
    expect(t.json().ok).toBe(false);
    expect(typeof t.json().detail).toBe('string');
  });

  it('settings: media server and default theme', async () => {
    const { app } = await withUsers();
    const cookie = await adminCookie(app);
    expect((await app.inject({ method: 'GET', url: '/api/admin/settings', headers: { cookie } })).json()).toEqual({
      language: 'en',
      mediaServer: 'jellyfin',
      defaultTheme: 'grafito',
      serverLanHost: '',
      defaultMenu: 'abierto',
      defaultContainersView: 'filas',
      aiProvider: 'auto',
      aiModel: '',
      activityFamily: ['casa', 'multimedia'],
    });
    const p = await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie }, payload: { mediaServer: 'plex' } });
    expect(p.json()).toEqual({
      language: 'en',
      mediaServer: 'plex',
      defaultTheme: 'grafito',
      serverLanHost: '',
      defaultMenu: 'abierto',
      defaultContainersView: 'filas',
      aiProvider: 'auto',
      aiModel: '',
      activityFamily: ['casa', 'multimedia'],
    });
    const p2 = await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie }, payload: { hideCalendar: true, hideDownloads: true, calendarShowPastDays: true, calendarPastDays: 7 } });
    expect(p2.json().hideCalendar).toBe(true);
    expect(p2.json().hideDownloads).toBe(true);
    expect(p2.json().calendarShowPastDays).toBe(true);
    expect(p2.json().calendarPastDays).toBe(7);
  });

  it('detects real URLs and ports of Docker containers in /connections', async () => {
    const { FakeDocker } = await import('../src/server/docker/fake.js');
    const { makeApp } = await import('./helpers.js');
    const fake = new FakeDocker([
      { id: 'radarr1', name: 'radarr', image: 'linuxserver/radarr:latest', ports: [{ private: 7878, public: 17878 }] },
      { id: 'sonarr1', name: 'sonarr', image: 'linuxserver/sonarr:latest', ports: [{ private: 8989, public: 28989 }] },
    ]);
    const { app, deps } = await makeApp({ docker: fake });
    const { createUser } = await import('../src/users/repo.js');
    const { saveSettings } = await import('../src/settings/store.js');
    saveSettings(deps.db, { serverLanHost: '10.0.0.25' });
    await createUser(deps.db, { username: 'admin', password: 'password-largo', role: 'admin' });
    const cookie = await adminCookie(app, 'admin', 'password-largo');

    const res = await app.inject({ method: 'GET', url: '/api/admin/connections', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const radarr = body.find((c: any) => c.service === 'radarr');
    const sonarr = body.find((c: any) => c.service === 'sonarr');
    expect(radarr.detectedUrl).toBe('http://10.0.0.25:17878');
    expect(sonarr.detectedUrl).toBe('http://10.0.0.25:28989');
  });

  it('DELETE /api/admin/connections/:service removes the connection and resets aiProvider if applicable', async () => {
    const { app, deps } = await withUsers();
    const cookie = await adminCookie(app);
    const { saveSettings, getSettings } = await import('../src/settings/store.js');
    saveSettings(deps.db, { aiProvider: 'gemini', aiModel: 'gemini-1.5-flash' });

    // We save the gemini connection
    await app.inject({
      method: 'PUT',
      url: '/api/admin/connections/gemini',
      headers: { cookie },
      payload: { url: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'AIza-test' },
    });
    expect(getConnection(deps.db, deps.config.secretKey, 'gemini')).toBeDefined();

    // We delete the connection
    const del = await app.inject({
      method: 'DELETE',
      url: '/api/admin/connections/gemini',
      headers: { cookie },
    });
    expect(del.statusCode).toBe(200);
    expect(getConnection(deps.db, deps.config.secretKey, 'gemini')).toBeUndefined();

    // We verify that aiProvider was reset to auto
    const s = getSettings(deps.db);
    expect(s.aiProvider).toBe('auto');
    expect(s.aiModel).toBe('');
  });
});

describe('interface defaults', () => {
  it('the admin changes them and any user with a session reads them', async () => {
    const { withUsers, adminCookie, loginCookie, FAMILY_PASS } = await import('./auth-helpers.js');
    const { app } = await withUsers();
    const admin = await adminCookie(app);
    const fam = await loginCookie(app, 'ana', FAMILY_PASS);
    expect((await app.inject({ method: 'GET', url: '/api/ui-defaults', headers: { cookie: fam } })).json()).toEqual({ defaultMenu: 'abierto', defaultContainersView: 'filas' });
    expect((await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie: admin }, payload: { defaultMenu: 'plegado', defaultContainersView: 'baldosas' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/ui-defaults', headers: { cookie: fam } })).json()).toEqual({ defaultMenu: 'plegado', defaultContainersView: 'baldosas' });
    expect((await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie: admin }, payload: { defaultMenu: 'raro' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/ui-defaults' })).statusCode).toBe(401);
  });
});
