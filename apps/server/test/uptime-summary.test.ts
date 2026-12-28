import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import {
  checkMonitorNow,
  createUptimeMonitor,
  deleteUptimeMonitor,
  listUptimeMonitors,
} from '../src/server/uptime/monitor.js';
import { buildDailySummaryText, localTimeHHMM, tickDailySummary } from '../src/notifications/daily-summary.js';
import { saveNotificationSettings, getNotificationSettings } from '../src/notifications/store.js';

describe('External Uptime Monitors & Daily Summary', () => {
  it('creates, probes UP/DOWN, calculates 24h uptime, and deletes a monitor', async () => {
    const { deps } = await makeApp();
    const now = Date.now();
    const created = createUptimeMonitor(deps.db, { name: 'Blog', url: 'http://example.test/health', intervalSec: 60 }, now);

    const okFetch: typeof fetch = async () => new Response('ok', { status: 200 });
    const badFetch: typeof fetch = async () => new Response('err', { status: 503 });

    const r1 = await checkMonitorNow(deps.db, created.id, { fetchImpl: okFetch, checkSsl: false, now });
    expect(r1?.ok).toBe(true);
    expect(r1?.statusCode).toBe(200);

    const r2 = await checkMonitorNow(deps.db, created.id, { fetchImpl: badFetch, checkSsl: false, now: now + 60_000 });
    expect(r2?.ok).toBe(false);
    expect(r2?.statusCode).toBe(503);

    const list = listUptimeMonitors(deps.db, now + 61_000);
    expect(list).toHaveLength(1);
    expect(list[0].lastStatus).toBe('down');
    expect(list[0].uptime24h).toBe(50);
    expect(list[0].recentChecks).toHaveLength(2);

    expect(deleteUptimeMonitor(deps.db, created.id)).toBe(true);
    expect(listUptimeMonitors(deps.db, now + 62_000)).toHaveLength(0);
  });

  it('builds daily summary and tickDailySummary sends once per day at scheduled time', async () => {
    const sent: string[] = [];
    const fakeFetch: typeof fetch = async (_url, init) => {
      sent.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const { deps } = await makeApp({ notificationsFetch: fakeFetch });
    const now = new Date(2026, 11, 25, 21, 0, 0).getTime();
    const hhmm = localTimeHHMM(now);

    const cur = getNotificationSettings(deps.db, deps.config.secretKey);
    saveNotificationSettings(
      deps.db,
      {
        ...cur,
        telegram: { ...cur.telegram, enabled: true, botToken: '123:abc', chatId: '999' },
        dailySummary: {
          enabled: true,
          time: hhmm,
          includeEnergy: true,
          includeServer: true,
          includeDocker: true,
          includeCameras: true,
          includeUptime: true,
        },
      },
      deps.config.secretKey,
    );

    const summary = await buildDailySummaryText(deps, {
      enabled: true,
      time: hhmm,
      includeEnergy: true,
      includeServer: true,
      includeDocker: true,
      includeCameras: true,
      includeUptime: true,
    }, now);
    expect(summary.plain).toContain('Vigiarr');

    expect(await tickDailySummary(deps, now)).toBe(true);
    expect(sent).toHaveLength(1);
    // Calling again same day does not double-send
    expect(await tickDailySummary(deps, now + 10_000)).toBe(false);
    expect(sent).toHaveLength(1);
  });
});
