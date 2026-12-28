import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeApp } from './helpers.js';
import { getNotificationSettings, saveNotificationSettings } from '../src/notifications/store.js';
import { sendNtfy, testNtfy } from '../src/notifications/ntfy.js';
import { sendTelegram, testTelegram } from '../src/notifications/telegram.js';
import { isInQuietHours, dispatchAlerts, resetSentHistory, RESOLVE_AFTER_MS } from '../src/notifications/dispatcher.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import type { AlertItem, NtfyConfig, TelegramConfig } from '@vigiarr/shared';

describe('Notification system (ntfy & dispatcher)', () => {
  beforeEach(() => {
    resetSentHistory();
    vi.restoreAllMocks();
  });

  it('saves and retrieves notification settings in SQLite', async () => {
    const { deps } = await makeApp();
    const db = deps.db;
    const initial = getNotificationSettings(db);
    expect(initial.ntfy.enabled).toBe(false);
    expect(initial.ntfy.url).toBe('https://ntfy.sh');

    const updated = saveNotificationSettings(db, {
      ntfy: {
        enabled: true,
        url: 'http://localhost:8089',
        topic: 'vigiarr-test',
        minLevel: 'critico',
      },
      quietHoursEnabled: true,
      quietHoursStart: '22:00',
      quietHoursEnd: '08:00',
    });

    expect(updated.ntfy.enabled).toBe(true);
    expect(updated.ntfy.url).toBe('http://localhost:8089');
    expect(updated.ntfy.topic).toBe('vigiarr-test');
    expect(updated.ntfy.minLevel).toBe('critico');
    expect(updated.quietHoursEnabled).toBe(true);

    // Retrieve in a clean call
    const reloaded = getNotificationSettings(db);
    expect(reloaded.ntfy.enabled).toBe(true);
    expect(reloaded.ntfy.topic).toBe('vigiarr-test');
  });

  it('correctly computes quiet hours', () => {
    // Normal hours (14:00 to 16:00)
    const d1 = new Date();
    d1.setHours(15, 0, 0, 0);
    expect(isInQuietHours('14:00', '16:00', d1)).toBe(true);

    d1.setHours(17, 0, 0, 0);
    expect(isInQuietHours('14:00', '16:00', d1)).toBe(false);

    // Crossing midnight (23:00 to 07:00)
    const dNight = new Date();
    dNight.setHours(23, 30, 0, 0);
    expect(isInQuietHours('23:00', '07:00', dNight)).toBe(true);

    const dMorning = new Date();
    dMorning.setHours(6, 15, 0, 0);
    expect(isInQuietHours('23:00', '07:00', dMorning)).toBe(true);

    const dDay = new Date();
    dDay.setHours(12, 0, 0, 0);
    expect(isInQuietHours('23:00', '07:00', dDay)).toBe(false);
  });

  it('formats and sends an HTTP request to ntfy with priority, tags and headers', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = '';

    const mockFetch = vi.fn(async (url: any, init: any) => {
      capturedUrl = String(url);
      capturedHeaders = init?.headers ?? {};
      capturedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const config: NtfyConfig = {
      enabled: true,
      url: 'http://ntfy.local:8089',
      topic: 'alertas-casa',
      token: 'tk_secret123',
      minLevel: 'grave',
    };

    const alert: AlertItem = {
      id: 'casa:moisture:kitchen',
      level: 'critico',
      source: 'casa',
      title: '¡Fuga de agua en Cocina!',
      detail: 'El sensor ha detectado agua en el suelo.',
      timestamp: Date.now(),
      icon: 'water_damage',
      href: '/casa/seguridad',
      actionLabel: 'Ver seguridad',
    };

    const res = await sendNtfy(config, alert, {
      publicUrl: 'https://vigiarr.example.com',
      fetchImpl: mockFetch as any,
    });

    expect(res.ok).toBe(true);
    expect(capturedUrl).toBe('http://ntfy.local:8089');
    expect(capturedHeaders['Content-Type']).toBe('application/json');
    expect(capturedHeaders['Authorization']).toBe('Bearer tk_secret123');

    const parsedBody = JSON.parse(capturedBody);
    expect(parsedBody.topic).toBe('alertas-casa');
    expect(parsedBody.title).toBe('🚨 [HOME EMERGENCY] ¡Fuga de agua en Cocina!');
    expect(parsedBody.priority).toBe(5); // Critical -> urgent
    expect(parsedBody.tags).toContain('rotating_light');
    expect(parsedBody.tags).toContain('droplet');
    expect(parsedBody.click).toBe('https://vigiarr.example.com/casa/seguridad');
    expect(parsedBody.actions?.[0]?.label).toBe('Ver seguridad');
    expect(parsedBody.message).toBe('El sensor ha detectado agua en el suelo.');
  });

  it('formats and sends an HTTP request to Telegram with parse_mode HTML and an inline button', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: any = {};

    const mockFetch = vi.fn(async (url: any, init: any) => {
      capturedUrl = String(url);
      capturedHeaders = init?.headers ?? {};
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const config: TelegramConfig = {
      enabled: true,
      botToken: '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11',
      chatId: '987654321',
      minLevel: 'grave',
    };

    const alert: AlertItem = {
      id: 'server:smart:nvme0',
      level: 'grave',
      source: 'servidor',
      title: 'Fallo inminente en NVMe',
      detail: 'Sectores reasignados superan el umbral',
      timestamp: Date.now(),
      href: '/servidor',
      actionLabel: 'Ver servidor',
    };

    const res = await sendTelegram(config, alert, {
      publicUrl: 'https://vigiarr.example.com',
      fetchImpl: mockFetch as any,
    });

    expect(res.ok).toBe(true);
    expect(capturedUrl).toBe('https://api.telegram.org/bot123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11/sendMessage');
    expect(capturedHeaders['Content-Type']).toBe('application/json');
    expect(capturedBody.chat_id).toBe('987654321');
    expect(capturedBody.parse_mode).toBe('HTML');
    expect(capturedBody.text).toContain('⚠️ <b>[SEVERE]</b> <b>Fallo inminente en NVMe</b>');
    expect(capturedBody.text).toContain('Sectores reasignados superan el umbral');
    expect(capturedBody.text).toContain('<i>Source: server</i>');
    expect(capturedBody.reply_markup?.inline_keyboard?.[0]?.[0]?.text).toBe('Ver servidor');
    expect(capturedBody.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe('https://vigiarr.example.com/servidor');
  });

  it('the dispatcher filters by minimum level and avoids flooding/spam', async () => {
    const { deps } = await makeApp();
    const db = deps.db;
    saveNotificationSettings(db, {
      ntfy: {
        enabled: true,
        url: 'https://ntfy.sh',
        topic: 'test-topic',
        minLevel: 'grave', // Only serious and critical ones
      },
      quietHoursEnabled: false,
    });

    const sentAlerts: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body || '{}'));
      sentAlerts.push(parsed.title);
      return new Response('{}', { status: 200 });
    });

    let nowTime = 1_000_000;
    deps.clock = () => nowTime;

    const alerts: AlertItem[] = [
      {
        id: 'info-update',
        level: 'info', // Discarded by minLevel: grave
        source: 'docker',
        title: 'Actualización disponible',
        detail: 'Nueva imagen',
        timestamp: nowTime,
        icon: 'upgrade',
      },
      {
        id: 'docker-exit',
        level: 'grave', // Must be sent
        source: 'docker',
        title: 'Contenedor caído',
        detail: 'Salió con código 1',
        timestamp: nowTime,
        icon: 'error',
      },
    ];

    // First dispatch
    await dispatchAlerts(deps, alerts);
    expect(sentAlerts).toEqual(['Contenedor caído']);

    // Second immediate dispatch with the same alerts: anti-spam must prevent resending
    sentAlerts.length = 0;
    await dispatchAlerts(deps, alerts);
    expect(sentAlerts.length).toBe(0);

    // If the container now escalates to critical, it must be resent immediately
    const escalatedAlerts: AlertItem[] = [
      {
        id: 'docker-exit',
        level: 'critico', // Has escalated
        source: 'docker',
        title: 'Vigiarr caído',
        detail: 'El propio sistema ha fallado',
        timestamp: nowTime,
        icon: 'dangerous',
      },
    ];
    await dispatchAlerts(deps, escalatedAlerts);
    expect(sentAlerts).toEqual(['Vigiarr caído']);
  });

  it('admin notification endpoints (GET, PUT and /test)', async () => {
    let testCalled = false;
    const fetchImpl = vi.fn(async () => {
      testCalled = true;
      return new Response('{}', { status: 200 });
    });

    const { app, deps } = await makeApp({
      notificationsFetch: fetchImpl as any,
    });

    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    // 1. GET /api/admin/notifications
    const getRes = await app.inject({
      method: 'GET',
      url: '/api/admin/notifications',
      headers: { cookie },
    });
    expect(getRes.statusCode).toBe(200);
    const settings = getRes.json();
    expect(settings.ntfy.enabled).toBe(false);

    // 2. PUT /api/admin/notifications
    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/notifications',
      headers: { cookie },
      payload: {
        ...settings,
        ntfy: {
          ...settings.ntfy,
          enabled: true,
          topic: 'vigiarr-myhome',
        },
      },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json().ntfy.topic).toBe('vigiarr-myhome');

    // 3. POST /api/admin/notifications/test
    const testRes = await app.inject({
      method: 'POST',
      url: '/api/admin/notifications/test',
      headers: { cookie },
      payload: {
        ntfy: {
          enabled: true,
          url: 'https://ntfy.sh',
          topic: 'vigiarr-myhome',
          minLevel: 'grave',
        },
      },
    });
    expect(testRes.statusCode).toBe(200);
    expect(testRes.json().ok).toBe(true);
    expect(testCalled).toBe(true);

    // 4. POST /api/admin/notifications/test for Telegram
    testCalled = false;
    const testTgRes = await app.inject({
      method: 'POST',
      url: '/api/admin/notifications/test',
      headers: { cookie },
      payload: {
        telegram: {
          enabled: true,
          botToken: '123456:fake-token',
          chatId: '123456789',
          minLevel: 'grave',
        },
      },
    });
    expect(testTgRes.statusCode).toBe(200);
    expect(testTgRes.json().ok).toBe(true);
    expect(testCalled).toBe(true);

    // 5. POST /api/admin/notifications/test with target: 'casa'
    testCalled = false;
    const testCasaRes = await app.inject({
      method: 'POST',
      url: '/api/admin/notifications/test',
      headers: { cookie },
      payload: {
        channel: 'telegram',
        target: 'casa',
        telegram: {
          enabled: true,
          botToken: '123456:fake-token',
          chatId: '123456789',
          casaChatId: '-10099887766',
          minLevel: 'grave',
        },
      },
    });
    expect(testCasaRes.statusCode).toBe(200);
    expect(testCasaRes.json().ok).toBe(true);
    expect(testCalled).toBe(true);
  });

  it('classifies alerts into the right categories', async () => {
    const { categoryOfAlert } = await import('../src/notifications/dispatcher.js');

    expect(categoryOfAlert({ id: 'casa:ha:down', source: 'casa', level: 'critico', title: '', detail: '', timestamp: 0 })).toBe('seguridadCasa');
    expect(categoryOfAlert({ id: 'casa:moisture:kitchen', source: 'casa', level: 'critico', title: '', detail: '', timestamp: 0 })).toBe('seguridadCasa');
    expect(categoryOfAlert({ id: 'casa:battery:sensor1', source: 'casa', level: 'aviso', title: '', detail: '', timestamp: 0 })).toBe('mantenimientoCasa');
    expect(categoryOfAlert({ id: 'casa:unavailable:door', source: 'casa', level: 'aviso', title: '', detail: '', timestamp: 0 })).toBe('mantenimientoCasa');
    expect(categoryOfAlert({ id: 'docker:container:exited:web', source: 'docker', level: 'grave', title: '', detail: '', timestamp: 0 })).toBe('docker');
    expect(categoryOfAlert({ id: 'docker:container:update:web', source: 'docker', level: 'info', title: '', detail: '', timestamp: 0 })).toBe('actualizaciones');
    expect(categoryOfAlert({ id: 'docker:volumes:dangling', source: 'docker', level: 'info', title: '', detail: '', timestamp: 0 })).toBe('actualizaciones');
    expect(categoryOfAlert({ id: 'servidor:smart:nvme0', source: 'servidor', level: 'grave', title: '', detail: '', timestamp: 0 })).toBe('servidor');
    expect(categoryOfAlert({ id: 'media:cleanuparr:orphan', source: 'media', level: 'aviso', title: '', detail: '', timestamp: 0 })).toBe('multimedia');
  });

  it('dual routing (Home to casaChatId / casaTopic) and category filtering', async () => {
    const { deps } = await makeApp();
    const db = deps.db;

    saveNotificationSettings(db, {
      telegram: {
        enabled: true,
        botToken: '123456:fake-token',
        chatId: 'admin-chat-id',
        casaChatId: 'family-group-id',
        minLevel: 'info',
      },
      categories: {
        seguridadCasa: true,
        mantenimientoCasa: false, // Disabled
        docker: true,
        servidor: true,
        actualizaciones: false,
        multimedia: true,
      },
      gracePeriods: {
        containerDowntimeMinutes: 0,
        resourceSpikeMinutes: 0,
      },
    });

    const sentRequests: { chatId: string; text: string }[] = [];
    deps.notificationsFetch = vi.fn(async (url: any, init: any) => {
      const parsed = JSON.parse(String(init?.body || '{}'));
      sentRequests.push({ chatId: parsed.chat_id, text: parsed.text });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as any;

    const alerts: AlertItem[] = [
      {
        id: 'casa:moisture:kitchen',
        level: 'critico',
        source: 'casa',
        title: 'Fuga de agua',
        detail: 'Agua detectada',
        timestamp: Date.now(),
      },
      {
        id: 'casa:battery:sensor1', // MantenimientoCasa (disabled)
        level: 'aviso',
        source: 'casa',
        title: 'Batería baja',
        detail: 'Batería al 10%',
        timestamp: Date.now(),
      },
      {
        id: 'docker:container:exited:app',
        level: 'grave',
        source: 'docker',
        title: 'Contenedor caído',
        detail: 'Exited 1',
        timestamp: Date.now(),
      },
    ];

    await dispatchAlerts(deps, alerts);

    // It must have sent 2: Water leak to 'family-group-id' and Container down to 'admin-chat-id'
    // Low battery was not sent because mantenimientoCasa is disabled.
    expect(sentRequests.length).toBe(2);
    expect(sentRequests.find((r) => r.text.includes('Fuga de agua'))?.chatId).toBe('family-group-id');
    expect(sentRequests.find((r) => r.text.includes('Contenedor caído'))?.chatId).toBe('admin-chat-id');
  });

  it('sends a resolution message when an incident is resolved', async () => {
    let now = 1_000_000;
    const { deps } = await makeApp({ clock: () => now });
    const db = deps.db;

    saveNotificationSettings(db, {
      telegram: {
        enabled: true,
        botToken: '123456:fake-token',
        chatId: 'admin-chat-id',
        minLevel: 'grave',
      },
      notifyResolution: true,
      gracePeriods: {
        containerDowntimeMinutes: 0,
        resourceSpikeMinutes: 0,
      },
    });


    const sentTexts: string[] = [];
    deps.notificationsFetch = vi.fn(async (url: any, init: any) => {
      const parsed = JSON.parse(String(init?.body || '{}'));
      sentTexts.push(parsed.text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as any;

    const alert: AlertItem = {
      id: 'docker:container:exited:database',
      level: 'grave',
      source: 'docker',
      title: 'Base de datos caída',
      detail: 'El contenedor postgres ha salido',
      timestamp: Date.now(),
    };

    // 1. Dispatch an active alert
    await dispatchAlerts(deps, [alert]);
    expect(sentTexts.some((t) => t.includes('Base de datos caída'))).toBe(true);

    // 2. Dispatch an empty list (the database has recovered)
    sentTexts.length = 0;
    await dispatchAlerts(deps, []);
    // A short gap is not a resolution: it has to have been gone for a while.
    expect(sentTexts.length).toBe(0);
    now += RESOLVE_AFTER_MS;
    await dispatchAlerts(deps, []);

    // It must have sent the resolution message
    expect(sentTexts.length).toBe(1);
    expect(sentTexts[0]).toContain('✅ <b>[RESOLVED] Base de datos caída</b>');
  });

  it('applies grace periods for container outages (avoids false alarms)', async () => {
    const { deps } = await makeApp();
    const db = deps.db;

    saveNotificationSettings(db, {
      telegram: {
        enabled: true,
        botToken: '123456:fake-token',
        chatId: 'admin-chat-id',
        minLevel: 'grave',
      },
      gracePeriods: {
        containerDowntimeMinutes: 2,
        resourceSpikeMinutes: 3,
      },
    });

    const sentAlerts: string[] = [];
    deps.notificationsFetch = vi.fn(async (url: any, init: any) => {
      const parsed = JSON.parse(String(init?.body || '{}'));
      sentAlerts.push(parsed.text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as any;

    let nowTime = 100_000;
    deps.clock = () => nowTime;

    const alert: AlertItem = {
      id: 'docker:container:exited:plex',
      level: 'grave',
      source: 'docker',
      title: 'Plex caído',
      detail: 'Exited 1',
      timestamp: nowTime,
    };

    // 1. T = 0: First alert detected -> within the 2 min (120s) grace period, must not send anything
    await dispatchAlerts(deps, [alert]);
    expect(sentAlerts.length).toBe(0);

    // 2. T = 1 minute (60s): Still in the grace period
    nowTime += 60_000;
    await dispatchAlerts(deps, [alert]);
    expect(sentAlerts.length).toBe(0);

    // 3. T = 2.5 minutes (150s): The grace period has expired -> must dispatch the alert
    nowTime += 90_000;
    await dispatchAlerts(deps, [alert]);
    expect(sentAlerts.length).toBe(1);
    expect(sentAlerts[0]).toContain('Plex caído');
  });

  it('alerts flagged as vital skip the grace period and muted ones are not sent', async () => {
    const { deps } = await makeApp();
    const db = deps.db;

    saveNotificationSettings(db, {
      telegram: {
        enabled: true,
        botToken: '123456:fake-token',
        chatId: 'admin-chat-id',
        minLevel: 'grave',
      },
      gracePeriods: {
        containerDowntimeMinutes: 5,
        resourceSpikeMinutes: 5,
      },
    });

    const sentAlerts: string[] = [];
    deps.notificationsFetch = vi.fn(async (url: any, init: any) => {
      const parsed = JSON.parse(String(init?.body || '{}'));
      sentAlerts.push(parsed.text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as any;

    let nowTime = 500_000;
    deps.clock = () => nowTime;

    const alerts: AlertItem[] = [
      {
        id: 'docker:container:exited:homeassistant',
        level: 'critico',
        source: 'docker',
        title: 'Home Assistant caído',
        detail: 'Contenedor vital caído',
        timestamp: nowTime,
        priorityOverride: 'vital', // Vital -> immediate alert without a grace period
      },
      {
        id: 'docker:container:exited:qbittorrent',
        level: 'grave',
        source: 'docker',
        title: 'qBittorrent caído',
        detail: 'Exited',
        timestamp: nowTime,
        priorityOverride: 'silenciado', // Muted -> never dispatched to the phone
      },
    ];

    await dispatchAlerts(deps, alerts);

    // Only Home Assistant must have been dispatched immediately
    expect(sentAlerts.length).toBe(1);
    expect(sentAlerts[0]).toContain('Home Assistant caído');
  });

  it('anti-spam policy: sends a progressive reminder at 1h and 4h, maximum cap of 3 alerts and resolution', async () => {
    const { deps } = await makeApp();
    const db = deps.db;

    saveNotificationSettings(db, {
      telegram: {
        enabled: true,
        botToken: '123456:fake-token',
        chatId: 'admin-chat-id',
        minLevel: 'grave',
      },
      gracePeriods: {
        containerDowntimeMinutes: 0, // Immediate to simplify the test clock
      },
    });

    const sentAlerts: string[] = [];
    deps.notificationsFetch = vi.fn(async (url: any, init: any) => {
      const parsed = JSON.parse(String(init?.body || '{}'));
      sentAlerts.push(parsed.text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as any;

    let nowTime = 1_000_000;
    deps.clock = () => nowTime;

    const alert: AlertItem = {
      id: 'docker:container:exited:radarr',
      level: 'grave',
      source: 'docker',
      title: 'Contenedor caído: radarr',
      detail: 'Salió con código 137',
      timestamp: nowTime,
    };

    // 1. First alert (count 1)
    await dispatchAlerts(deps, [alert]);
    expect(sentAlerts.length).toBe(1);
    expect(sentAlerts[0]).toContain('radarr');
    expect(sentAlerts[0]).not.toContain('[Reminder');

    // 2. At 30 minutes: anti-spam active, must NOT resend
    nowTime += 30 * 60 * 1000;
    await dispatchAlerts(deps, [alert]);
    expect(sentAlerts.length).toBe(1);

    // 3. At 65 minutes (> 1 hour): First reminder (count 2)
    nowTime += 35 * 60 * 1000;
    await dispatchAlerts(deps, [alert]);
    expect(sentAlerts.length).toBe(2);
    expect(sentAlerts[1]).toContain('[Reminder 1/2]');

    // 4. At 2 hours: the next reminder is not due yet (4h interval)
    nowTime += 60 * 60 * 1000;
    await dispatchAlerts(deps, [alert]);
    expect(sentAlerts.length).toBe(2);

    // 5. At 4.2 hours (> 4 hours after the first reminder): Second and last reminder (count 3)
    nowTime += 3.2 * 3600 * 1000;
    await dispatchAlerts(deps, [alert]);
    expect(sentAlerts.length).toBe(3);
    expect(sentAlerts[2]).toContain('[Last reminder]');

    // 6. At 8 hours: muted because it reached the maximum cap of 3 alerts
    nowTime += 4 * 3600 * 1000;
    await dispatchAlerts(deps, [alert]);
    expect(sentAlerts.length).toBe(3);

    // 7. Recovery: the container is up again (empty list) -> recovery notification
    nowTime += 60_000;
    await dispatchAlerts(deps, []);
    expect(sentAlerts.length).toBe(4);
    expect(sentAlerts[3]).toContain('RESOLVED');
    expect(sentAlerts[3]).toContain('radarr');
  });
});


