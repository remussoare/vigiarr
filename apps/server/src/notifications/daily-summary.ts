/**
 * Daily Summary digest generator & scheduler for Telegram / ntfy.
 * Collects Energy, Server/SMART, Docker, ONVIF Detections, and External Uptime status
 * and sends a clean daily report at the configured HH:MM time.
 */
import { eq, gte } from 'drizzle-orm';
import type { DailySummaryConfig } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { onvifEvents, settings as settingsTable } from '../db/schema.js';
import { getNotificationSettings } from './store.js';
import { sendTelegramDirect } from './telegram.js';
import { sendNtfy } from './ntfy.js';
import { getSettings } from '../settings/store.js';
import { computeDay, detectEnergyMap, energyMap, kwhPrice } from '../casa/energy.js';
import { createDockerService } from '../server/docker/service.js';
import { listUptimeMonitors } from '../server/uptime/monitor.js';

const LAST_SENT_KEY = 'dailySummary.lastSentDate';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt1 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : n.toFixed(1));

export function localDateKey(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function localTimeHHMM(now: number): string {
  const d = new Date(now);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export async function buildDailySummaryText(
  deps: AppDeps,
  cfg: DailySummaryConfig,
  now = (deps.clock ?? Date.now)(),
): Promise<{ html: string; plain: string }> {
  const isEn = getSettings(deps.db).language === 'en';
  const dateLabel = new Date(now).toLocaleDateString(isEn ? 'en-GB' : 'es-ES', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const htmlLines: string[] = [
    `📊 <b>${isEn ? 'Vigiarr Daily Summary' : 'Resumen diario de Vigiarr'}</b>`,
    `<i>${esc(dateLabel)}</i>`,
    '',
  ];
  const plainLines: string[] = [
    `${isEn ? 'Vigiarr Daily Summary' : 'Resumen diario de Vigiarr'} — ${dateLabel}`,
    '',
  ];

  // 1. Energy (Solar / Consumption / Savings)
  if (cfg.includeEnergy && deps.ha) {
    try {
      if (deps.ha.status() === 'connected') {
        const snap = deps.ha.snapshot();
        const s = getSettings(deps.db);
        const map = energyMap(s.casaEnergy, detectEnergyMap(snap));
        const price = kwhPrice(s.kwhPrice, undefined);
        const day = await computeDay(deps.ha, map, price, now);
        if (day.production != null || day.consumption != null) {
          const parts: string[] = [];
          if (day.production != null) parts.push(`${isEn ? 'Solar' : 'Solar'}: ${fmt1(day.production)} kWh`);
          if (day.consumption != null) parts.push(`${isEn ? 'Home' : 'Consumo'}: ${fmt1(day.consumption)} kWh`);
          if (day.selfSufficiency != null) parts.push(`${isEn ? 'Self-suff.' : 'Autoconsumo'}: ${Math.round(day.selfSufficiency)}%`);
          if (day.saving != null) parts.push(`${isEn ? 'Saved' : 'Ahorro'}: ${day.saving.toFixed(2)} €`);
          const line = parts.join(' · ');
          htmlLines.push(`☀️ <b>${isEn ? 'Energy' : 'Energía'}</b>: ${esc(line)}`);
          plainLines.push(`☀️ ${isEn ? 'Energy' : 'Energía'}: ${line}`);
        }
      }
    } catch {
      /* ignore energy errors */
    }
  }

  // 2. Server & SMART disks
  if (cfg.includeServer && deps.monitor) {
    try {
      const srv = deps.monitor.latest();
      const g = srv?.glances?.available ? srv.glances.snapshot : null;
      const disks = srv?.disks ?? [];
      const badDisks = disks.filter((d) => d.hasSmart !== false && d.level !== 'ok').length;
      const parts: string[] = [];
      if (g) {
        if (g.cpu?.percent != null) parts.push(`CPU ${Math.round(g.cpu.percent)}%`);
        if (g.mem?.percent != null) parts.push(`RAM ${Math.round(g.mem.percent)}%`);
        if (g.temps?.cpu != null) parts.push(`${Math.round(g.temps.cpu)} °C`);
        const rootFs = g.fs?.find((f) => f.mount === '/' || f.mount === '/data') ?? g.fs?.[0];
        if (rootFs?.percent != null) parts.push(`${isEn ? 'Disk' : 'Disco'} ${Math.round(rootFs.percent)}%`);
      }
      if (disks.length > 0) {
        parts.push(
          badDisks > 0
            ? `⚠️ ${badDisks} SMART`
            : `SMART OK (${disks.length})`,
        );
      }
      if (parts.length > 0) {
        const line = parts.join(' · ');
        htmlLines.push(`🖥️ <b>${isEn ? 'Server' : 'Servidor'}</b>: ${esc(line)}`);
        plainLines.push(`🖥️ ${isEn ? 'Server' : 'Servidor'}: ${line}`);
      }
    } catch {
      /* ignore server errors */
    }
  }

  // 3. Docker containers & updates
  if (cfg.includeDocker && deps.docker) {
    try {
      const dockerSvc = createDockerService({ ...deps, docker: deps.docker });
      const res = await dockerSvc.list({ lanHost: '' });
      if (res.available) {
        const visible = res.containers.filter((c) => c.status !== 'hidden');
        const running = visible.filter((c) => c.state === 'running').length;
        const updates = visible.filter((c) => c.update === 'available').length;
        const stopped = visible.length - running;
        const parts = [`${running}/${visible.length} ${isEn ? 'running' : 'activos'}`];
        if (stopped > 0) parts.push(`${stopped} ${isEn ? 'stopped' : 'parados'}`);
        if (updates > 0) parts.push(`⬆️ ${updates} ${isEn ? 'updates' : 'actualizaciones'}`);
        const line = parts.join(' · ');
        htmlLines.push(`🐳 <b>Docker</b>: ${esc(line)}`);
        plainLines.push(`🐳 Docker: ${line}`);
      }
    } catch {
      /* ignore docker errors */
    }
  }

  // 4. Cameras / ONVIF detection events (last 24h)
  if (cfg.includeCameras) {
    try {
      const since = now - 24 * 60 * 60_000;
      const rows = deps.db
        .select({ kind: onvifEvents.kind })
        .from(onvifEvents)
        .where(gte(onvifEvents.createdAt, since))
        .all();
      const total = rows.length;
      if (total > 0) {
        const counts: Record<string, number> = {};
        for (const r of rows) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
        const detail = Object.entries(counts)
          .map(([k, v]) => `${v} ${k}`)
          .join(', ');
        const line = `${total} ${isEn ? 'events (24h)' : 'detecciones (24 h)'} (${detail})`;
        htmlLines.push(`📹 <b>${isEn ? 'Cameras' : 'Cámaras'}</b>: ${esc(line)}`);
        plainLines.push(`📹 ${isEn ? 'Cameras' : 'Cámaras'}: ${line}`);
      } else {
        const line = isEn ? '0 detections (24h)' : '0 detecciones (24 h)';
        htmlLines.push(`📹 <b>${isEn ? 'Cameras' : 'Cámaras'}</b>: ${esc(line)}`);
        plainLines.push(`📹 ${isEn ? 'Cameras' : 'Cámaras'}: ${line}`);
      }
    } catch {
      /* ignore */
    }
  }

  // 5. External Uptime Monitors
  if (cfg.includeUptime) {
    try {
      const monitors = listUptimeMonitors(deps.db, now).filter((m) => m.enabled);
      if (monitors.length > 0) {
        const up = monitors.filter((m) => m.lastStatus === 'up').length;
        const down = monitors.filter((m) => m.lastStatus === 'down');
        const sslWarn = monitors.filter((m) => m.sslDaysLeft != null && m.sslDaysLeft <= 14);
        const parts = [`${up}/${monitors.length} OK`];
        if (down.length > 0) parts.push(`🔴 ${down.map((d) => d.name).join(', ')}`);
        if (sslWarn.length > 0) parts.push(`🔒 SSL: ${sslWarn.map((d) => `${d.name} (${d.sslDaysLeft}d)`).join(', ')}`);
        const line = parts.join(' · ');
        htmlLines.push(`🌐 <b>${isEn ? 'External services' : 'Servicios externos'}</b>: ${esc(line)}`);
        plainLines.push(`🌐 ${isEn ? 'External services' : 'Servicios externos'}: ${line}`);
      }
    } catch {
      /* ignore */
    }
  }

  return {
    html: htmlLines.join('\n'),
    plain: plainLines.join('\n'),
  };
}

export async function sendDailySummary(
  deps: AppDeps,
  opts: { overrideConfig?: DailySummaryConfig; now?: number } = {},
): Promise<{ ok: boolean; channels: string[]; error?: string }> {
  const now = opts.now ?? (deps.clock ?? Date.now)();
  const notif = getNotificationSettings(deps.db, deps.config.secretKey);
  const cfg = opts.overrideConfig ?? notif.dailySummary ?? {
    enabled: false,
    time: '21:00',
    includeEnergy: true,
    includeServer: true,
    includeDocker: true,
    includeCameras: true,
    includeUptime: true,
  };

  const { html, plain } = await buildDailySummaryText(deps, cfg, now);
  const channels: string[] = [];
  let lastError: string | undefined;

  if (notif.telegram.enabled && notif.telegram.botToken?.trim() && notif.telegram.chatId?.trim()) {
    const isEn = getSettings(deps.db).language === 'en';
    const r = await sendTelegramDirect(notif.telegram.botToken, notif.telegram.chatId, html, deps.notificationsFetch, {
      replyMarkup: {
        inline_keyboard: [[
          { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:summary' },
          { text: isEn ? '🏠 Menu' : '🏠 Menú', callback_data: 'vg:menu' },
        ]],
      },
    });
    if (r.ok) channels.push('telegram');
    else lastError = r.error || 'telegram_failed';
  }

  if (notif.ntfy.enabled && notif.ntfy.url?.trim() && notif.ntfy.topic?.trim()) {
    const r = await sendNtfy(
      notif.ntfy,
      {
        id: `daily-summary:${localDateKey(now)}`,
        level: 'info',
        source: 'servidor',
        icon: 'summarize',
        title: getSettings(deps.db).language === 'en' ? 'Vigiarr Daily Summary' : 'Resumen diario de Vigiarr',
        detail: plain,
        timestamp: now,
      },
      {
        topic: notif.ntfy.topic,
        publicUrl: deps.config.publicUrl,
        fetchImpl: deps.notificationsFetch,
      },
    );
    if (r.ok) channels.push('ntfy');
    else lastError = r.error || 'ntfy_failed';
  }

  if (channels.length === 0) {
    return { ok: false, channels, error: lastError ?? 'no_channel_configured' };
  }
  return { ok: true, channels };
}

let summaryInFlight = false;

function minutesOfDay(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export async function tickDailySummary(deps: AppDeps, now = (deps.clock ?? Date.now)()): Promise<boolean> {
  if (summaryInFlight) return false;
  const notif = getNotificationSettings(deps.db, deps.config.secretKey);
  const cfg = notif.dailySummary;
  if (!cfg?.enabled) return false;

  const curMin = minutesOfDay(localTimeHHMM(now));
  const targetMin = minutesOfDay(cfg.time);
  // Trigger at target time or within a 60-minute catch-up window (handles timer jitter or brief restarts)
  if (curMin < targetMin || curMin > targetMin + 60) return false;

  const today = localDateKey(now);
  const row = deps.db.select().from(settingsTable).where(eq(settingsTable.key, LAST_SENT_KEY)).get();
  if (row?.value === today) return false;

  summaryInFlight = true;
  try {
    const res = await sendDailySummary(deps, { now });
    if (res.ok) {
      deps.db
        .insert(settingsTable)
        .values({ key: LAST_SENT_KEY, value: today })
        .onConflictDoUpdate({ target: settingsTable.key, set: { value: today } })
        .run();
      return true;
    }
    return false;
  } finally {
    summaryInFlight = false;
  }
}
