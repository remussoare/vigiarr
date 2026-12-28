/**
 * Interactive Telegram bot menu & quick-action callbacks (`vg:*`).
 * Strictly restricted to authorized chat IDs configured in Settings › Alerts.
 */
import type { AppDeps } from '../app.js';
import { casaState } from '../casa/service.js';
import { computeDay, computeNow, detectEnergyMap, energyMap, kwhPrice } from '../casa/energy.js';
import { fetchOnvifSnapshot } from '../casa/onvif-client.js';
import { getOnvifCamera, listOnvifCameras } from '../casa/onvif-store.js';
import { go2rtcStreamName } from '../casa/go2rtc.js';
import { createDockerService } from '../server/docker/service.js';
import { runAction } from '../server/docker/actions.js';
import { checkMonitorNow, listUptimeMonitors, tickUptimeMonitors } from '../server/uptime/monitor.js';
import { buildDailySummaryText } from '../notifications/daily-summary.js';
import { getNotificationSettings } from '../notifications/store.js';
import { saveDismissedAlert } from '../alerts/store.js';
import { getSettings } from '../settings/store.js';
import { logAudit } from '../audit/log.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cbFits = (s: string) => Buffer.byteLength(s, 'utf8') <= 64;

/** Temporary per-camera mute timestamps (cameraId -> muteUntilMs). */
const mutedCameras = new Map<string, number>();

export function muteCameraAlerts(cameraId: string, durationMs = 30 * 60_000, now = Date.now()): number {
  const until = now + durationMs;
  mutedCameras.set(cameraId, until);
  return until;
}

export function isCameraAlertMuted(cameraId: string, now = Date.now()): boolean {
  const until = mutedCameras.get(cameraId);
  if (!until) return false;
  if (now >= until) {
    mutedCameras.delete(cameraId);
    return false;
  }
  return true;
}

export interface TgInlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface TgMessage {
  message_id: number;
  chat: { id: number | string };
  text?: string;
  from?: { first_name?: string; username?: string };
}

export interface TgCallbackQuery {
  id: string;
  data?: string;
  from?: { first_name?: string; username?: string };
  message?: { message_id: number; chat: { id: number | string }; photo?: unknown[] };
}

async function tgCall(
  deps: Pick<AppDeps, 'notificationsFetch'>,
  token: string,
  method: string,
  payload: Record<string, unknown> | FormData,
): Promise<{ ok: boolean; json: any }> {
  const f = deps.notificationsFetch ?? globalThis.fetch;
  try {
    const res = await f(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      ...(payload instanceof FormData
        ? { body: payload }
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
      signal: AbortSignal.timeout(15_000),
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok && json?.ok !== false, json };
  } catch {
    return { ok: false, json: null };
  }
}

function chatRole(deps: AppDeps, chatId: string): 'admin' | 'casa' | null {
  const tg = getNotificationSettings(deps.db, deps.config.secretKey).telegram;
  const adminId = tg?.chatId?.trim();
  const casaId = tg?.casaChatId?.trim();
  if (adminId && chatId === adminId) return 'admin';
  if (casaId && chatId === casaId) return adminId ? 'casa' : 'admin';
  return null;
}

function mainMenuView(isEn: boolean, isAdmin = true): { html: string; keyboard: TgInlineButton[][] } {
  const keyboard: TgInlineButton[][] = [
    [
      { text: isEn ? '🏠 Home' : '🏠 Casa', callback_data: 'vg:casa' },
      { text: isEn ? '📹 Cameras' : '📹 Cámaras', callback_data: 'vg:cams' },
    ],
  ];
  if (isAdmin) {
    keyboard.push(
      [
        { text: isEn ? '☀️ Energy' : '☀️ Energía', callback_data: 'vg:energy' },
        { text: '🐳 Docker', callback_data: 'vg:docker' },
      ],
      [
        { text: isEn ? '🖥️ Server' : '🖥️ Servidor', callback_data: 'vg:server' },
        { text: isEn ? '📊 Summary' : '📊 Resumen', callback_data: 'vg:summary' },
      ],
    );
  } else {
    keyboard.push([{ text: isEn ? '☀️ Energy' : '☀️ Energía', callback_data: 'vg:energy' }]);
  }
  return {
    html: isEn
      ? '🎛️ <b>Vigiarr — Control Panel</b>\nChoose a section:'
      : '🎛️ <b>Vigiarr — Panel de control</b>\nElige una sección:',
    keyboard,
  };
}

function casaView(deps: AppDeps, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const state = casaState(deps);
  if (state.status === 'unset') {
    return {
      html: isEn ? '🏠 <b>Home</b>\nHome Assistant is not connected.' : '🏠 <b>Casa</b>\nHome Assistant no está conectado.',
      keyboard: [[{ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' }]],
    };
  }
  const devs = Object.values(state.devices);
  const lights = devs.filter((d) => d.kind === 'light');
  const lit = lights.filter((d) => d.state === 'on');
  const garages = devs.filter((d) => d.kind === 'garage');
  const lines = [
    `🏠 <b>${isEn ? 'Home' : 'Casa'}</b>`,
    `💡 ${isEn ? 'Lights on' : 'Luces encendidas'}: <b>${lit.length}</b> / ${lights.length}${
      lit.length > 0 && lit.length <= 5 ? ` (${esc(lit.map((l) => l.name).join(', '))})` : ''
    }`,
  ];
  for (const g of garages) {
    lines.push(`🚗 ${esc(g.name)}: <b>${esc(g.state)}</b>`);
  }
  const kb: TgInlineButton[][] = [];
  if (lit.length > 0) {
    kb.push([{ text: isEn ? `💡 Turn off all lights (${lit.length})` : `💡 Apagar todas las luces (${lit.length})`, callback_data: 'vg:lights_off' }]);
  }
  for (const g of garages.slice(0, 2)) {
    const cb = `vg:garage_ask:${g.id}`;
    if (cbFits(cb)) kb.push([{ text: `🚗 ${g.name}`, callback_data: cb }]);
  }
  kb.push([
    { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:casa' },
    { text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
}

function camerasMenuView(deps: AppDeps, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const onvif = listOnvifCameras(deps.db).filter((c) => c.enabled);
  const haCams = Object.values(casaState(deps).devices).filter((d) => d.kind === 'camera' && !d.id.startsWith('onvif:'));
  const all: Array<{ id: string; name: string }> = [
    ...onvif.map((c) => ({ id: c.id, name: c.name })),
    ...haCams.map((c) => ({ id: c.id, name: c.name })),
  ];
  if (all.length === 0) {
    return {
      html: isEn ? '📹 <b>Cameras</b>\nNo cameras configured.' : '📹 <b>Cámaras</b>\nNo hay cámaras configuradas.',
      keyboard: [[{ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' }]],
    };
  }
  const kb: TgInlineButton[][] = [];
  for (let i = 0; i < all.length; i += 2) {
    const row: TgInlineButton[] = [];
    for (const c of all.slice(i, i + 2)) {
      const cb = `vg:cam:${c.id}`;
      if (cbFits(cb)) row.push({ text: `📸 ${c.name}`, callback_data: cb });
    }
    kb.push(row);
  }
  kb.push([{ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' }]);
  return {
    html: isEn ? '📹 <b>Cameras</b>\nTap a camera to receive a live snapshot:' : '📹 <b>Cámaras</b>\nPulsa una cámara para recibir una foto en directo:',
    keyboard: kb,
  };
}

async function captureCameraPhoto(deps: AppDeps, camId: string): Promise<{ body: Buffer; contentType: string; name: string } | null> {
  if (camId.startsWith('onvif:')) {
    const cam = getOnvifCamera(deps.db, deps.config.secretKey, camId);
    if (!cam || !cam.enabled) return null;
    if (cam.snapshotUri) {
      try {
        const img = await fetchOnvifSnapshot(cam.snapshotUri, cam.username, cam.password, deps.onvifFetch);
        return { ...img, name: cam.name };
      } catch {
        /* fallback to go2rtc */
      }
    }
    if (deps.go2rtc && cam.rtspMain) {
      try {
        await deps.go2rtc.ensureCameraSynced(cam);
        const img = await deps.go2rtc.fetchFrame(go2rtcStreamName(cam.id, Boolean(cam.rtspSub)));
        return { ...img, name: cam.name };
      } catch {
        return null;
      }
    }
    return null;
  }
  const dev = deps.ha ? casaState(deps).devices[camId] : undefined;
  if (!dev || dev.kind !== 'camera' || !deps.ha) return null;
  try {
    const img = await deps.ha.cameraSnapshot(camId);
    return { ...img, name: dev.name };
  } catch {
    return null;
  }
}

async function energyView(deps: AppDeps, isEn: boolean): Promise<{ html: string; keyboard: TgInlineButton[][] }> {
  const now = (deps.clock ?? Date.now)();
  const kb: TgInlineButton[][] = [[
    { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:energy' },
    { text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' },
  ]];
  if (!deps.ha || deps.ha.status() !== 'connected') {
    return {
      html: isEn ? '☀️ <b>Energy</b>\nHome Assistant is not connected.' : '☀️ <b>Energía</b>\nHome Assistant no está conectado.',
      keyboard: kb,
    };
  }
  try {
    const snap = deps.ha.snapshot();
    const s = getSettings(deps.db);
    const map = energyMap(s.casaEnergy, detectEnergyMap(snap));
    const cur = computeNow(snap, map, [], now);
    const day = await computeDay(deps.ha, map, kwhPrice(s.kwhPrice, undefined), now);
    const fmtW = (w: number | null) => (w == null ? '—' : Math.abs(w) >= 1000 ? `${(w / 1000).toFixed(2)} kW` : `${Math.round(w)} W`);
    const lines = [
      `☀️ <b>${isEn ? 'Energy' : 'Energía'}</b>`,
      '',
      `⚡ <b>${isEn ? 'Now' : 'Ahora'}</b>: ${isEn ? 'Solar' : 'Solar'} ${fmtW(cur.pvW)} · ${isEn ? 'Battery' : 'Batería'} ${cur.batSoc != null ? `${Math.round(cur.batSoc)}%` : '—'} · ${isEn ? 'Home' : 'Casa'} ${fmtW(cur.loadW)} · ${isEn ? 'Grid' : 'Red'} ${fmtW(cur.gridW)}`,
    ];
    if (day.production != null || day.consumption != null) {
      lines.push(
        `📅 <b>${isEn ? 'Today' : 'Hoy'}</b>: ${day.production != null ? `${day.production.toFixed(1)} kWh` : '—'} ${isEn ? 'prod.' : 'prod.'} · ${day.consumption != null ? `${day.consumption.toFixed(1)} kWh` : '—'} ${isEn ? 'cons.' : 'cons.'}${day.selfSufficiency != null ? ` · ${Math.round(day.selfSufficiency)}%` : ''}${day.saving != null ? ` · ${day.saving.toFixed(2)} €` : ''}`,
      );
    }
    return { html: lines.join('\n'), keyboard: kb };
  } catch {
    return { html: isEn ? '☀️ <b>Energy</b>\nCould not read energy data.' : '☀️ <b>Energía</b>\nNo se pudieron leer los datos de energía.', keyboard: kb };
  }
}

async function dockerView(deps: AppDeps, isEn: boolean): Promise<{ html: string; keyboard: TgInlineButton[][] }> {
  const kb: TgInlineButton[][] = [];
  if (!deps.docker) {
    return {
      html: '🐳 <b>Docker</b>\nDocker no disponible.',
      keyboard: [[{ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' }]],
    };
  }
  try {
    const svc = createDockerService({ ...deps, docker: deps.docker });
    const res = await svc.list({ lanHost: '' });
    if (!res.available) {
      return {
        html: '🐳 <b>Docker</b>\nDocker no disponible.',
        keyboard: [[{ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' }]],
      };
    }
    const visible = res.containers.filter((c) => c.status !== 'hidden');
    const running = visible.filter((c) => c.state === 'running');
    const problems = visible.filter((c) => c.state !== 'running' || c.health === 'unhealthy');
    const updates = visible.filter((c) => c.update === 'available');
    const lines = [
      `🐳 <b>Docker</b>`,
      `✅ ${running.length}/${visible.length} ${isEn ? 'running' : 'activos'}${problems.length ? ` · ⚠️ ${problems.length} ${isEn ? 'stopped/unhealthy' : 'con incidencias'}` : ''}${updates.length ? ` · ⬆️ ${updates.length} ${isEn ? 'updates' : 'actualizaciones'}` : ''}`,
    ];
    if (problems.length > 0) {
      lines.push('', `<b>${isEn ? 'Stopped / unhealthy:' : 'Parados / con problemas:'}</b>`);
      for (const c of problems.slice(0, 6)) {
        lines.push(`• ${esc(c.name)} (${esc(c.state)})`);
        const cb = `vg:restart:${c.name}`;
        if (!c.isSelf && cbFits(cb)) {
          kb.push([{ text: `🔄 ${isEn ? 'Restart' : 'Reiniciar'} ${c.name}`, callback_data: cb }]);
        }
      }
    }
    kb.push([
      { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:docker' },
      { text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' },
    ]);
    return { html: lines.join('\n'), keyboard: kb };
  } catch {
    return {
      html: '🐳 <b>Docker</b>\nError consultando contenedores.',
      keyboard: [[{ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' }]],
    };
  }
}

function serverView(deps: AppDeps, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const now = (deps.clock ?? Date.now)();
  const srv = deps.monitor?.latest();
  const g = srv?.glances?.available ? srv.glances.snapshot : null;
  const disks = srv?.disks ?? [];
  const badDisks = disks.filter((d) => d.hasSmart !== false && d.level !== 'ok').length;
  const monitors = listUptimeMonitors(deps.db, now).filter((m) => m.enabled);

  const lines = [`🖥️ <b>${isEn ? 'Server & Services' : 'Servidor y servicios'}</b>`];
  if (g) {
    const rootFs = g.fs?.find((f) => f.mount === '/' || f.mount === '/data') ?? g.fs?.[0];
    lines.push(
      `CPU <b>${Math.round(g.cpu?.percent ?? 0)}%</b> · RAM <b>${Math.round(g.mem?.percent ?? 0)}%</b>${g.temps?.cpu != null ? ` · ${Math.round(g.temps.cpu)} °C` : ''}${rootFs?.percent != null ? ` · ${isEn ? 'Disk' : 'Disco'} ${Math.round(rootFs.percent)}%` : ''}`,
    );
  }
  if (disks.length > 0) {
    lines.push(`💾 SMART: ${badDisks > 0 ? `⚠️ ${badDisks} ${isEn ? 'warnings' : 'avisos'}` : `✅ OK (${disks.length})`}`);
  }
  if (monitors.length > 0) {
    lines.push('', `<b>🌐 ${isEn ? 'External services' : 'Servicios externos'}:</b>`);
    for (const m of monitors.slice(0, 8)) {
      const icon = m.lastStatus === 'up' ? '🟢' : m.lastStatus === 'down' ? '🔴' : '🟡';
      const lat = m.lastLatencyMs != null && m.lastStatus === 'up' ? ` · ${m.lastLatencyMs} ms` : '';
      const ssl = m.sslDaysLeft != null ? ` · SSL ${m.sslDaysLeft}d` : '';
      lines.push(`${icon} ${esc(m.name)}${lat}${ssl}`);
    }
  }
  const kb: TgInlineButton[][] = [];
  if (monitors.length > 0) {
    kb.push([{ text: isEn ? '🔄 Check external services' : '🔄 Comprobar servicios externos', callback_data: 'vg:mon_all' }]);
  }
  kb.push([
    { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:server' },
    { text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
}

async function summaryView(deps: AppDeps, isEn: boolean): Promise<{ html: string; keyboard: TgInlineButton[][] }> {
  const notif = getNotificationSettings(deps.db, deps.config.secretKey);
  const cfg = notif.dailySummary ?? {
    enabled: false,
    time: '21:00',
    includeEnergy: true,
    includeServer: true,
    includeDocker: true,
    includeCameras: true,
    includeUptime: true,
  };
  const { html } = await buildDailySummaryText(deps, cfg);
  return {
    html,
    keyboard: [[
      { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:summary' },
      { text: isEn ? '🏠 Menu' : '🏠 Menú', callback_data: 'vg:menu' },
    ]],
  };
}

/** Handles slash commands (`/menu`, `/start`, `/resumen`, `/camaras`, `/estado`) from authorized chats. */
export async function handleMenuMessage(deps: AppDeps, token: string, msg: TgMessage): Promise<void> {
  const chatId = String(msg.chat.id);
  const role = chatRole(deps, chatId);
  if (!role) return;
  const isAdmin = role === 'admin';
  const raw = (msg.text ?? '').trim();
  if (!raw.startsWith('/')) return;
  const cmd = raw.split(/\s+/)[0].split('@')[0].toLowerCase();
  const isEn = getSettings(deps.db).language === 'en';

  let view: { html: string; keyboard: TgInlineButton[][] } | null = null;
  if (cmd === '/menu' || cmd === '/start') view = mainMenuView(isEn, isAdmin);
  else if ((cmd === '/resumen' || cmd === '/summary') && isAdmin) view = await summaryView(deps, isEn);
  else if (cmd === '/camaras' || cmd === '/cameras') view = camerasMenuView(deps, isEn);
  else if ((cmd === '/estado' || cmd === '/status') && isAdmin) view = serverView(deps, isEn);
  else if (cmd === '/casa' || cmd === '/home') view = casaView(deps, isEn);
  else if (cmd === '/docker' && isAdmin) view = await dockerView(deps, isEn);
  else if (cmd === '/energia' || cmd === '/energy') view = await energyView(deps, isEn);
  if (!view) return;

  await tgCall(deps, token, 'sendMessage', {
    chat_id: chatId,
    text: view.html,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: view.keyboard },
  });
}

/** Handles interactive `vg:*` inline button callbacks from authorized chats. */
export async function handleMenuCallback(deps: AppDeps, token: string, cb: TgCallbackQuery): Promise<void> {
  const answer = (text?: string, alert = false) =>
    tgCall(deps, token, 'answerCallbackQuery', {
      callback_query_id: cb.id,
      ...(text ? { text } : {}),
      ...(alert ? { show_alert: true } : {}),
    });

  const chatId = cb.message?.chat?.id !== undefined ? String(cb.message.chat.id) : '';
  const msgId = cb.message?.message_id;
  const role = chatId ? chatRole(deps, chatId) : null;
  if (!role) {
    await answer('No autorizado', true);
    return;
  }
  const isAdmin = role === 'admin';

  const data = cb.data ?? '';
  const isEn = getSettings(deps.db).language === 'en';
  const isPhotoMsg = Boolean(cb.message?.photo && cb.message.photo.length > 0);

  const isAdminOnlyCb =
    data === 'vg:docker' ||
    data === 'vg:server' ||
    data === 'vg:summary' ||
    data === 'vg:mon_all' ||
    data.startsWith('vg:restart:') ||
    data.startsWith('vg:mon:') ||
    data.startsWith('vg:dismiss:');
  if (isAdminOnlyCb && !isAdmin) {
    await answer(isEn ? 'Admin only' : 'Solo administrador', true);
    return;
  }

  const renderView = async (view: { html: string; keyboard: TgInlineButton[][] }) => {
    if (msgId != null && !isPhotoMsg) {
      await tgCall(deps, token, 'editMessageText', {
        chat_id: chatId,
        message_id: msgId,
        text: view.html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: view.keyboard },
      });
    } else {
      await tgCall(deps, token, 'sendMessage', {
        chat_id: chatId,
        text: view.html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: view.keyboard },
      });
    }
  };

  if (data === 'vg:menu') {
    await answer();
    await renderView(mainMenuView(isEn, isAdmin));
    return;
  }
  if (data === 'vg:casa') {
    await answer();
    await renderView(casaView(deps, isEn));
    return;
  }
  if (data === 'vg:lights_off') {
    if (!deps.ha) {
      await answer('Home Assistant no disponible', true);
      return;
    }
    const lit = Object.values(casaState(deps).devices).filter((d) => d.kind === 'light' && d.state === 'on');
    await Promise.all(lit.map((d) => deps.ha!.callService('light', 'turn_off', {}, d.id).catch(() => undefined)));
    logAudit(deps.db, { userId: null, action: 'telegram.lights_off', target: 'casa', details: { count: lit.length, by: cb.from?.first_name || 'Telegram' } }, deps.clock);
    await answer(isEn ? `Turned off ${lit.length} lights` : `Apagadas ${lit.length} luces`);
    await renderView(casaView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:garage_ask:')) {
    const entityId = data.slice('vg:garage_ask:'.length);
    const dev = casaState(deps).devices[entityId];
    if (!dev || dev.kind !== 'garage') {
      await answer('Dispositivo no encontrado', true);
      return;
    }
    await answer();
    await renderView({
      html: `🚗 <b>${esc(dev.name)}</b>\n${isEn ? 'Confirm action on garage?' : '¿Confirmas accionar el garaje?'}`,
      keyboard: [
        [
          { text: isEn ? '✅ Confirm' : '✅ Confirmar', callback_data: `vg:garage_go:${entityId}` },
          { text: isEn ? '↩️ Cancel' : '↩️ Cancelar', callback_data: 'vg:casa' },
        ],
      ],
    });
    return;
  }
  if (data.startsWith('vg:garage_go:')) {
    const entityId = data.slice('vg:garage_go:'.length);
    const dev = casaState(deps).devices[entityId];
    if (!dev || dev.kind !== 'garage' || !deps.ha) {
      await answer('No disponible', true);
      return;
    }
    const svc = dev.state === 'closed' || dev.state === 'closing' ? 'open_cover' : 'close_cover';
    await deps.ha.callService(entityId.split('.')[0], svc, {}, entityId).catch(() => undefined);
    logAudit(deps.db, { userId: null, action: 'telegram.garage', target: entityId, details: { service: svc, by: cb.from?.first_name || 'Telegram' } }, deps.clock);
    await answer(isEn ? 'Garage command sent' : 'Orden enviada al garaje');
    await renderView(casaView(deps, isEn));
    return;
  }
  if (data === 'vg:cams') {
    await answer();
    await renderView(camerasMenuView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:cam:')) {
    const camId = data.slice('vg:cam:'.length);
    await answer(isEn ? 'Capturing snapshot…' : 'Capturando foto…');
    const photo = await captureCameraPhoto(deps, camId);
    if (!photo) {
      await tgCall(deps, token, 'sendMessage', {
        chat_id: chatId,
        text: isEn ? '❌ Could not capture snapshot.' : '❌ No se pudo capturar la imagen.',
      });
      return;
    }
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('caption', `📸 <b>${esc(photo.name)}</b> · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
    form.append('parse_mode', 'HTML');
    form.append('photo', new Blob([new Uint8Array(photo.body)], { type: photo.contentType }), 'snapshot.jpg');
    form.append(
      'reply_markup',
      JSON.stringify({
        inline_keyboard: [[
          { text: isEn ? '🔄 New photo' : '🔄 Otra foto', callback_data: `vg:cam:${camId}` },
          { text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' },
        ]],
      }),
    );
    await tgCall(deps, token, 'sendPhoto', form);
    return;
  }
  if (data === 'vg:energy') {
    await answer();
    await renderView(await energyView(deps, isEn));
    return;
  }
  if (data === 'vg:docker') {
    await answer();
    await renderView(await dockerView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:restart:')) {
    const name = data.slice('vg:restart:'.length);
    if (!deps.docker) {
      await answer('Docker no disponible', true);
      return;
    }
    try {
      await runAction({ ...deps, docker: deps.docker }, { id: 0 }, name, 'restart');
      await answer(isEn ? `Restarted ${name}` : `Reiniciado ${name}`);
      deps.alertsRealtime?.trigger(true);
    } catch (e) {
      await answer(`Error: ${(e as Error).message}`, true);
    }
    return;
  }
  if (data === 'vg:server') {
    await answer();
    await renderView(serverView(deps, isEn));
    return;
  }
  if (data === 'vg:mon_all') {
    await answer(isEn ? 'Checking services…' : 'Comprobando servicios…');
    await tickUptimeMonitors(deps.db, { now: Date.now(), force: true }).catch(() => undefined);
    deps.alertsRealtime?.trigger(true);
    await renderView(serverView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:mon:')) {
    const id = data.slice('vg:mon:'.length);
    const res = await checkMonitorNow(deps.db, id, { now: Date.now() }).catch(() => null);
    deps.alertsRealtime?.trigger(true);
    if (!res) {
      await answer('Servicio no encontrado', true);
    } else {
      await answer(res.ok ? `✅ OK (${res.latencyMs} ms)` : `🔴 Sin respuesta (${res.error ?? 'error'})`, !res.ok);
    }
    return;
  }
  if (data === 'vg:summary') {
    await answer();
    await renderView(await summaryView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:dismiss:')) {
    const alertId = data.slice('vg:dismiss:'.length);
    saveDismissedAlert(deps.db, alertId);
    deps.alertsRealtime?.trigger(true);
    await answer(isEn ? 'Alert dismissed' : 'Aviso descartado');
    return;
  }
  if (data.startsWith('vg:mute_cam:')) {
    const camId = data.slice('vg:mute_cam:'.length);
    muteCameraAlerts(camId, 30 * 60_000);
    await answer(isEn ? 'Camera muted for 30 min' : 'Cámara silenciada 30 min');
    return;
  }
  await answer();
}
