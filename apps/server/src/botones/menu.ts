/**
 * Interactive Telegram bot menu & quick-action callbacks (`vg:*`).
 * Strictly restricted to authorized chat IDs configured in Settings › Alerts.
 */
import { readFileSync } from 'node:fs';
import type { AppDeps } from '../app.js';
import { casaState } from '../casa/service.js';
import { computeDay, computeNow, detectEnergyMap, energyMap, kwhPrice } from '../casa/energy.js';
import { fetchOnvifSnapshot } from '../casa/onvif-client.js';
import { getOnvifCamera, listOnvifCameras, setOnvifCamerasMotionAlerts } from '../casa/onvif-store.js';
import { getOnvifEventRow, listOnvifEvents, resolveEventAssetPath } from '../casa/onvif-events.js';
import { go2rtcStreamName } from '../casa/go2rtc.js';
import { getDockerService } from '../server/docker/service.js';
import { runAction } from '../server/docker/actions.js';
import { readLines } from '../server/docker/logs.js';
import { listDeployConfigs } from '../server/projects/deploy-store.js';
import { runProjectAutoDeploy } from '../server/projects/git-deploy.js';
import { checkMonitorNow, listUptimeMonitors, tickUptimeMonitors } from '../server/uptime/monitor.js';
import { getNetworkOverview, setDnsProtection } from '../server/network/dns-vpn.js';
import { getWolDevice, sendWakeOnLan } from '../server/network/wol.js';
import { buildDailySummaryText } from '../notifications/daily-summary.js';
import { getNotificationSettings } from '../notifications/store.js';
import { saveDismissedAlert } from '../alerts/store.js';
import { getSettings } from '../settings/store.js';
import { logAudit } from '../audit/log.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cbFits = (s: string) => Buffer.byteLength(s, 'utf8') <= 64;
const trunc = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Temporary per-camera mute timestamps (cameraId -> muteUntilMs). */
const mutedCameras = new Map<string, number>();

/** Tracks `token:lang` pairs already registered with Telegram `setMyCommands`. */
const registeredCommandKeys = new Set<string>();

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
  message?: { message_id: number; chat: { id: number | string }; photo?: unknown[]; video?: unknown[] };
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
      signal: AbortSignal.timeout(20_000),
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok && json?.ok !== false, json };
  } catch {
    return { ok: false, json: null };
  }
}

/** Registers native `/` autocomplete commands with Telegram once per token & language. */
export async function ensureBotCommandsRegistered(deps: AppDeps, token: string): Promise<void> {
  const isEn = getSettings(deps.db).language === 'en';
  const key = `${token}:${isEn ? 'en' : 'es'}`;
  if (registeredCommandKeys.has(key)) return;
  registeredCommandKeys.add(key);
  const commands = isEn
    ? [
        { command: 'menu', description: 'Open Vigiarr control panel' },
        { command: 'home', description: 'Home: lights, blinds, climate & scenes' },
        { command: 'cameras', description: 'Live snapshots, clips & indoor alarm' },
        { command: 'media', description: 'Downloads & recently added media' },
        { command: 'search', description: 'Search & request movies/shows' },
        { command: 'energy', description: 'Solar, battery & grid energy flow' },
        { command: 'docker', description: 'Containers, logs & CI/CD deploys' },
        { command: 'status', description: 'Server telemetry & external monitors' },
        { command: 'network', description: 'AdBlock DNS, VPN peers & Wake-on-LAN' },
        { command: 'summary', description: 'Daily status summary' },
      ]
    : [
        { command: 'menu', description: 'Abrir panel de control Vigiarr' },
        { command: 'casa', description: 'Casa: luces, persianas, clima y escenas' },
        { command: 'camaras', description: 'Fotos, clips y alarma de interior' },
        { command: 'media', description: 'Descargas y recién añadidos' },
        { command: 'buscar', description: 'Buscar y solicitar películas/series' },
        { command: 'energia', description: 'Flujo solar, batería y red' },
        { command: 'docker', description: 'Contenedores, logs y despliegues CI/CD' },
        { command: 'estado', description: 'Servidor y monitores externos' },
        { command: 'red', description: 'AdBlock DNS, VPN y Wake-on-LAN' },
        { command: 'resumen', description: 'Resumen diario de estado' },
      ];
  const r = await tgCall(deps, token, 'setMyCommands', { commands });
  if (!r.ok) registeredCommandKeys.delete(key);
}

export function chatRole(deps: AppDeps, chatId: string): 'admin' | 'casa' | null {
  const tg = getNotificationSettings(deps.db, deps.config.secretKey).telegram;
  if (!tg?.enabled) return null;
  const adminId = tg.chatId?.trim();
  const casaId = tg.casaChatId?.trim();
  if (adminId && chatId === adminId) return 'admin';
  if (casaId && chatId === casaId) return 'casa';
  return null;
}

function publicPanelUrl(deps: AppDeps): string | null {
  const raw = deps.config.publicUrl?.trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return null;
  return raw.replace(/\/+$/, '');
}

function mainMenuView(deps: AppDeps, isEn: boolean, isAdmin = true): { html: string; keyboard: TgInlineButton[][] } {
  const keyboard: TgInlineButton[][] = [
    [
      { text: isEn ? '🏠 Home' : '🏠 Casa', callback_data: 'vg:casa' },
      { text: isEn ? '📹 Cameras' : '📹 Cámaras', callback_data: 'vg:cams' },
    ],
    [
      { text: isEn ? '🎬 Media' : '🎬 Media', callback_data: 'vg:media' },
      { text: isEn ? '☀️ Energy' : '☀️ Energía', callback_data: 'vg:energy' },
    ],
  ];
  if (isAdmin) {
    keyboard.push(
      [
        { text: '🐳 Docker', callback_data: 'vg:docker' },
        { text: isEn ? '🖥️ Server' : '🖥️ Servidor', callback_data: 'vg:server' },
      ],
      [
        { text: isEn ? '🌐 Network / WoL' : '🌐 Red / WoL', callback_data: 'vg:network' },
        { text: isEn ? '📊 Summary' : '📊 Resumen', callback_data: 'vg:summary' },
      ],
    );
  }
  const url = publicPanelUrl(deps);
  if (url) {
    keyboard.push([{ text: isEn ? '🌐 Open Vigiarr' : '🌐 Abrir Vigiarr', url }]);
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
  const blinds = devs.filter((d) => d.kind === 'blind');
  const openBlinds = blinds.filter((d) => d.state === 'open' || (d.attrs.position != null && d.attrs.position > 5));
  const climates = devs.filter((d) => d.kind === 'climate');
  const scenes = devs.filter((d) => d.kind === 'scene');
  const garages = devs.filter((d) => d.kind === 'garage');
  const people = state.people ?? [];

  const lines = [`🏠 <b>${isEn ? 'Home' : 'Casa'}</b>`];
  if (people.length > 0) {
    const pText = people
      .map((p) => `${p.home === true ? '🟢' : p.home === false ? '⚪' : '🟡'} ${esc(p.name)}`)
      .join(' · ');
    lines.push(`👥 ${pText}`);
  }
  lines.push(
    `💡 ${isEn ? 'Lights on' : 'Luces encendidas'}: <b>${lit.length}</b> / ${lights.length}${
      lit.length > 0 && lit.length <= 5 ? ` (${esc(lit.map((l) => l.name).join(', '))})` : ''
    }`,
  );
  if (blinds.length > 0) {
    lines.push(`🪟 ${isEn ? 'Blinds open' : 'Persianas abiertas'}: <b>${openBlinds.length}</b> / ${blinds.length}`);
  }
  for (const cl of climates.slice(0, 3)) {
    const cur = cl.attrs.current != null ? `${cl.attrs.current}°C` : '';
    const tgt = cl.attrs.target != null && cl.state !== 'off' ? ` → ${cl.attrs.target}°C` : '';
    lines.push(`❄️ ${esc(cl.name)}: <b>${esc(cl.state)}</b>${cur ? ` (${cur}${tgt})` : ''}`);
  }
  for (const g of garages) {
    lines.push(`🚗 ${esc(g.name)}: <b>${esc(g.state)}</b>`);
  }

  const kb: TgInlineButton[][] = [];
  if (lit.length > 0) {
    kb.push([{ text: isEn ? `💡 Turn off all lights (${lit.length})` : `💡 Apagar todas las luces (${lit.length})`, callback_data: 'vg:lights_off' }]);
  }
  if (blinds.length > 0) {
    kb.push([
      { text: isEn ? '⬆️ Open blinds' : '⬆️ Subir persianas', callback_data: 'vg:blinds:open' },
      { text: isEn ? '⬇️ Close blinds' : '⬇️ Bajar persianas', callback_data: 'vg:blinds:close' },
    ]);
  }
  if (climates.length > 0) {
    const clRow: TgInlineButton[] = [];
    for (const cl of climates.slice(0, 2)) {
      const cb = `vg:climate:${cl.id}`;
      if (cbFits(cb)) {
        const icon = cl.state === 'off' ? '❄️' : '⏻';
        clRow.push({ text: `${icon} ${trunc(cl.name, 16)}`, callback_data: cb });
      }
    }
    if (clRow.length) kb.push(clRow);
  }
  if (scenes.length > 0) {
    kb.push([{ text: isEn ? `🎬 Scenes (${scenes.length})` : `🎬 Escenas (${scenes.length})`, callback_data: 'vg:scenes' }]);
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

function scenesView(deps: AppDeps, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const scenes = Object.values(casaState(deps).devices).filter((d) => d.kind === 'scene');
  if (scenes.length === 0) {
    return {
      html: isEn ? '🎬 <b>Scenes</b>\nNo scenes available.' : '🎬 <b>Escenas</b>\nNo hay escenas disponibles.',
      keyboard: [[{ text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' }]],
    };
  }
  const kb: TgInlineButton[][] = [];
  for (let i = 0; i < Math.min(scenes.length, 12); i += 2) {
    const row: TgInlineButton[] = [];
    for (const sc of scenes.slice(i, i + 2)) {
      const cb = `vg:scene:${sc.id}`;
      if (cbFits(cb)) row.push({ text: `🎬 ${trunc(sc.name, 20)}`, callback_data: cb });
    }
    if (row.length) kb.push(row);
  }
  kb.push([
    { text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' },
    { text: isEn ? '🏠 Menu' : '🏠 Menú', callback_data: 'vg:menu' },
  ]);
  return {
    html: isEn ? '🎬 <b>Scenes</b>\nTap a scene to activate it:' : '🎬 <b>Escenas</b>\nPulsa una escena para activarla:',
    keyboard: kb,
  };
}

function camerasMenuView(deps: AppDeps, isEn: boolean, isAdmin = true): { html: string; keyboard: TgInlineButton[][] } {
  const onvif = listOnvifCameras(deps.db).filter((c) => c.enabled);
  const indoorOnvif = onvif.filter((c) => !c.outdoor);
  const indoorArmed = indoorOnvif.length > 0 && indoorOnvif.some((c) => c.motionAlerts);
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
  const lines = [
    `📹 <b>${isEn ? 'Cameras' : 'Cámaras'}</b>`,
  ];
  if (indoorOnvif.length > 0) {
    lines.push(
      indoorArmed
        ? (isEn ? `🛡️ Indoor motion alerts: <b>Armed</b> (${indoorOnvif.filter((c) => c.motionAlerts).length}/${indoorOnvif.length})` : `🛡️ Alertas de interior: <b>Armadas</b> (${indoorOnvif.filter((c) => c.motionAlerts).length}/${indoorOnvif.length})`)
        : (isEn ? '🔓 Indoor motion alerts: <b>Disarmed</b>' : '🔓 Alertas de interior: <b>Desarmadas</b>'),
    );
  }
  lines.push(isEn ? 'Tap a camera to receive a live snapshot:' : 'Pulsa una cámara para recibir una foto en directo:');

  const kb: TgInlineButton[][] = [];
  if (isAdmin && indoorOnvif.length > 0) {
    kb.push([
      indoorArmed
        ? { text: isEn ? '🔓 Disarm indoor cameras' : '🔓 Desarmar cámaras interior', callback_data: 'vg:disarm_indoor' }
        : { text: isEn ? '🛡️ Arm indoor cameras' : '🛡️ Armar cámaras interior', callback_data: 'vg:arm_indoor' },
    ]);
  }
  for (let i = 0; i < all.length; i += 2) {
    const row: TgInlineButton[] = [];
    for (const c of all.slice(i, i + 2)) {
      const cb = `vg:cam:${c.id}`;
      if (cbFits(cb)) row.push({ text: `📸 ${trunc(c.name, 18)}`, callback_data: cb });
    }
    if (row.length) kb.push(row);
  }
  kb.push([{ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' }]);
  return { html: lines.join('\n'), keyboard: kb };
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

async function mediaView(deps: AppDeps, isEn: boolean, isAdmin: boolean): Promise<{ html: string; keyboard: TgInlineButton[][] }> {
  const kb: TgInlineButton[][] = [];
  if (!deps.mediaService) {
    return {
      html: isEn ? '🎬 <b>Media</b>\nMedia services are not configured.' : '🎬 <b>Media</b>\nLos servicios de Media no están configurados.',
      keyboard: [[{ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' }]],
    };
  }
  try {
    const ov = await deps.mediaService.getOverview();
    const downloads = ov.downloads ?? [];
    const activeDl = downloads.filter((d) => d.status === 'downloading' || d.status === 'queued' || d.status === 'paused');
    const recent = (ov.recentlyAdded ?? []).slice(0, 5);
    const fmtSpeed = (bps: number) => (bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} MB/s` : bps >= 1e3 ? `${Math.round(bps / 1e3)} KB/s` : '0 B/s');

    const lines = [`🎬 <b>Media</b>`];
    if (activeDl.length > 0) {
      lines.push('', `<b>📥 ${isEn ? 'Downloads' : 'Descargas'} (${activeDl.length}):</b>`);
      for (const dl of activeDl.slice(0, 5)) {
        const icon = dl.status === 'paused' ? '⏸️' : '⬇️';
        lines.push(`${icon} ${esc(trunc(dl.title, 38))} · <b>${Math.round(dl.progress)}%</b>${dl.speedBytesPerSec > 0 ? ` · ${fmtSpeed(dl.speedBytesPerSec)}` : ''}`);
      }
    } else {
      lines.push(`📥 ${isEn ? 'No active downloads.' : 'Sin descargas activas.'}`);
    }
    if (recent.length > 0) {
      lines.push('', `<b>✨ ${isEn ? 'Recently added' : 'Recién añadidos'}:</b>`);
      for (const r of recent) {
        const icon = r.type === 'tv' ? '📺' : '🎬';
        lines.push(`${icon} ${esc(r.title)}${r.year ? ` (${r.year})` : ''}`);
      }
    }
    lines.push('', isEn ? '💡 Send <code>/search title</code> to request movies or series.' : '💡 Escribe <code>/buscar título</code> para solicitar películas o series.');

    if (isAdmin && activeDl.length > 0) {
      kb.push([
        { text: isEn ? '⏸️ Pause downloads' : '⏸️ Pausar descargas', callback_data: 'vg:media_pause' },
        { text: isEn ? '▶️ Resume' : '▶️ Reanudar', callback_data: 'vg:media_resume' },
      ]);
    }
    kb.push([
      { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:media' },
      { text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' },
    ]);
    return { html: lines.join('\n'), keyboard: kb };
  } catch {
    return {
      html: isEn ? '🎬 <b>Media</b>\nCould not fetch media overview.' : '🎬 <b>Media</b>\nNo se pudo consultar Multimedia.',
      keyboard: [[{ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' }]],
    };
  }
}

async function mediaSearchView(deps: AppDeps, query: string, isEn: boolean): Promise<{ html: string; keyboard: TgInlineButton[][] }> {
  if (!deps.mediaService) {
    return {
      html: isEn ? '🎬 Media services are not configured.' : '🎬 Los servicios de Media no están configurados.',
      keyboard: [[{ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' }]],
    };
  }
  const res = await deps.mediaService.search(query).catch(() => null);
  const seerr = res?.seerr ?? [];
  const lib = res?.library ?? [];
  if (seerr.length === 0 && lib.length === 0) {
    return {
      html: isEn ? `🔍 No results for <b>${esc(query)}</b>.` : `🔍 Sin resultados para <b>${esc(query)}</b>.`,
      keyboard: [[{ text: '🎬 Media', callback_data: 'vg:media' }]],
    };
  }
  const lines = [`🔍 <b>${esc(query)}</b>`];
  const kb: TgInlineButton[][] = [];
  if (lib.length > 0) {
    lines.push('', `<b>✅ ${isEn ? 'Already in library' : 'Ya en tu biblioteca'}:</b>`);
    for (const item of lib.slice(0, 3)) {
      lines.push(`• ${esc(item.title)}${item.year ? ` (${item.year})` : ''}`);
    }
  }
  if (seerr.length > 0) {
    lines.push('', `<b>🍿 ${isEn ? 'Available to request' : 'Resultados (Seerr)'}:</b>`);
    for (const item of seerr.slice(0, 5)) {
      const tag = item.status === 'available' ? '✅' : item.status === 'requested' ? '⏳' : item.type === 'tv' ? '📺' : '🎬';
      lines.push(`${tag} ${esc(item.title)}${item.year ? ` (${item.year})` : ''}`);
      if (item.status !== 'available' && item.status !== 'requested' && item.tmdbId) {
        const cb = `vg:req:${item.type}:${item.tmdbId}`;
        if (cbFits(cb)) {
          kb.push([{ text: `➕ ${isEn ? 'Request' : 'Solicitar'} ${trunc(item.title, 26)}`, callback_data: cb }]);
        }
      }
    }
  }
  kb.push([
    { text: '🎬 Media', callback_data: 'vg:media' },
    { text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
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
        `📅 <b>${isEn ? 'Today' : 'Hoy'}</b>: ${day.production != null ? `${day.production.toFixed(1)} kWh` : '—'} ${isEn ? 'prod.' : 'prod.'} · ${day.consumption != null ? `${day.consumption.toFixed(1)} kWh` : '—'} ${isEn ? 'cons.' : 'cons.'}${day.selfSufficiency != null ? ` · ${Math.round(day.selfSufficiency * 100)}%` : ''}${day.saving != null ? ` · ${day.saving.toFixed(2)} €` : ''}`,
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
    const svc = getDockerService(deps, deps.docker);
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
    const deploys = listDeployConfigs(deps.db, deps.config.secretKey);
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
    const navRow: TgInlineButton[] = [
      { text: isEn ? `📦 Containers (${visible.length})` : `📦 Contenedores (${visible.length})`, callback_data: 'vg:docker_list:0' },
    ];
    if (deploys.length > 0) {
      navRow.push({ text: isEn ? `🚀 Deploys (${deploys.length})` : `🚀 Despliegues (${deploys.length})`, callback_data: 'vg:deploys' });
    }
    kb.push(navRow);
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

async function dockerListView(deps: AppDeps, page: number, isEn: boolean): Promise<{ html: string; keyboard: TgInlineButton[][] }> {
  if (!deps.docker) {
    return { html: '🐳 Docker no disponible.', keyboard: [[{ text: '↩️ Docker', callback_data: 'vg:docker' }]] };
  }
  const svc = getDockerService(deps, deps.docker);
  const res = await svc.list({ lanHost: '' });
  if (!res.available) {
    return { html: '🐳 Docker no disponible.', keyboard: [[{ text: '↩️ Docker', callback_data: 'vg:docker' }]] };
  }
  const visible = res.containers.filter((c) => c.status !== 'hidden').sort((a, b) => a.name.localeCompare(b.name));
  const PAGE = 8;
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE));
  const p = Math.max(0, Math.min(page, totalPages - 1));
  const slice = visible.slice(p * PAGE, (p + 1) * PAGE);

  const kb: TgInlineButton[][] = [];
  for (let i = 0; i < slice.length; i += 2) {
    const row: TgInlineButton[] = [];
    for (const c of slice.slice(i, i + 2)) {
      const icon = c.state === 'running' ? (c.health === 'unhealthy' ? '🟡' : '🟢') : '🔴';
      const cb = `vg:ctr:${c.name}`;
      if (cbFits(cb)) row.push({ text: `${icon} ${trunc(c.name, 18)}`, callback_data: cb });
    }
    if (row.length) kb.push(row);
  }
  const pager: TgInlineButton[] = [];
  if (p > 0) pager.push({ text: '⬅️', callback_data: `vg:docker_list:${p - 1}` });
  if (p + 1 < totalPages) pager.push({ text: '➡️', callback_data: `vg:docker_list:${p + 1}` });
  if (pager.length) kb.push(pager);
  kb.push([
    { text: '↩️ Docker', callback_data: 'vg:docker' },
    { text: isEn ? '🏠 Menu' : '🏠 Menú', callback_data: 'vg:menu' },
  ]);
  return {
    html: isEn
      ? `📦 <b>Containers</b> (${p + 1}/${totalPages})\nSelect a container to manage or inspect logs:`
      : `📦 <b>Contenedores</b> (${p + 1}/${totalPages})\nElige un contenedor para gestionarlo o ver logs:`,
    keyboard: kb,
  };
}

async function containerDetailView(deps: AppDeps, name: string, isEn: boolean): Promise<{ html: string; keyboard: TgInlineButton[][] }> {
  if (!deps.docker) {
    return { html: '🐳 Docker no disponible.', keyboard: [[{ text: '↩️ Docker', callback_data: 'vg:docker' }]] };
  }
  const svc = getDockerService(deps, deps.docker);
  const res = await svc.list({ lanHost: '' });
  const c = res.available ? res.containers.find((x) => x.name === name) : undefined;
  if (!c) {
    return {
      html: isEn ? `Container <b>${esc(name)}</b> not found.` : `Contenedor <b>${esc(name)}</b> no encontrado.`,
      keyboard: [[{ text: isEn ? '↩️ Containers' : '↩️ Contenedores', callback_data: 'vg:docker_list:0' }]],
    };
  }
  const icon = c.state === 'running' ? '🟢' : '🔴';
  const lines = [
    `${icon} <b>${esc(c.name)}</b>`,
    `${isEn ? 'State' : 'Estado'}: <b>${esc(c.state)}</b>${c.health ? ` (${esc(c.health)})` : ''}`,
    `${isEn ? 'Image' : 'Imagen'}: <code>${esc(trunc(c.image, 60))}</code>`,
  ];
  if (c.stack) lines.push(`Stack: <b>${esc(c.stack)}</b>`);
  if (c.update === 'available') lines.push(`⬆️ ${isEn ? 'Update available' : 'Actualización disponible'}`);

  const kb: TgInlineButton[][] = [];
  if (!c.isSelf) {
    const actRow: TgInlineButton[] = [];
    const cbRestart = `vg:ctr_act:restart:${c.name}`;
    if (cbFits(cbRestart)) actRow.push({ text: isEn ? '🔄 Restart' : '🔄 Reiniciar', callback_data: cbRestart });
    if (c.state === 'running') {
      const cbStop = `vg:ctr_act:stop:${c.name}`;
      if (cbFits(cbStop)) actRow.push({ text: isEn ? '⏹️ Stop' : '⏹️ Parar', callback_data: cbStop });
    } else {
      const cbStart = `vg:ctr_act:start:${c.name}`;
      if (cbFits(cbStart)) actRow.push({ text: isEn ? '▶️ Start' : '▶️ Arrancar', callback_data: cbStart });
    }
    if (actRow.length) kb.push(actRow);
  }
  const cbLogs = `vg:ctr_logs:${c.name}`;
  if (cbFits(cbLogs)) {
    kb.push([{ text: isEn ? '📜 Last 25 log lines' : '📜 Últimos logs (25)', callback_data: cbLogs }]);
  }
  kb.push([
    { text: isEn ? '↩️ Containers' : '↩️ Contenedores', callback_data: 'vg:docker_list:0' },
    { text: '🏠 Menú', callback_data: 'vg:menu' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
}

function deploysView(deps: AppDeps, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const cfgs = listDeployConfigs(deps.db, deps.config.secretKey);
  if (cfgs.length === 0) {
    return {
      html: isEn ? '🚀 <b>CI/CD Deploys</b>\nNo projects configured.' : '🚀 <b>Despliegues CI/CD</b>\nNo hay proyectos configurados.',
      keyboard: [[{ text: '↩️ Docker', callback_data: 'vg:docker' }]],
    };
  }
  const lines = [`🚀 <b>${isEn ? 'CI/CD Deploys' : 'Despliegues CI/CD'}</b>`];
  const kb: TgInlineButton[][] = [];
  for (const c of cfgs.slice(0, 8)) {
    const st = c.lastStatus === 'passed' ? '✅' : c.lastStatus === 'failed' ? '❌' : c.lastStatus === 'running' ? '⏳' : '⚪';
    const sha = c.lastCommit ? ` · <code>${esc(c.lastCommit.slice(0, 7))}</code>` : '';
    lines.push(`${st} <b>${esc(c.projectName)}</b> (${esc(c.branch)})${sha}`);
    const cb = `vg:deploy_go:${c.projectId}`;
    if (cbFits(cb)) {
      kb.push([{ text: `🚀 ${isEn ? 'Deploy' : 'Desplegar'} ${trunc(c.projectName, 22)}`, callback_data: cb }]);
    }
  }
  kb.push([
    { text: '↩️ Docker', callback_data: 'vg:docker' },
    { text: isEn ? '🏠 Menu' : '🏠 Menú', callback_data: 'vg:menu' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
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

async function networkView(deps: AppDeps, isEn: boolean): Promise<{ html: string; keyboard: TgInlineButton[][] }> {
  const net = await getNetworkOverview(deps, { force: true });
  const lines = [`🌐 <b>${isEn ? 'Network, DNS & Wake-on-LAN' : 'Red, DNS y Equipos (WoL)'}</b>`];
  const kb: TgInlineButton[][] = [];

  if (net.dns) {
    const prov = net.dns.provider === 'adguard' ? 'AdGuard Home' : 'Pi-hole';
    if (!net.dns.available) {
      lines.push(`🛡️ <b>${prov}</b>: ⚠️ ${esc(net.dns.error ?? (isEn ? 'unavailable' : 'no disponible'))}`);
    } else {
      const statusTxt = net.dns.protectionEnabled
        ? (isEn ? '🟢 Active' : '🟢 Activo')
        : (isEn ? '⏸️ Paused' : '⏸️ Pausado');
      lines.push(
        `🛡️ <b>${prov}</b>: ${statusTxt} · ${net.dns.blockedToday.toLocaleString()} / ${net.dns.queriesToday.toLocaleString()} (${net.dns.blockedPercent}%)`,
      );
      if (net.dns.protectionEnabled) {
        kb.push([
          { text: isEn ? '⏸️ Pause AdBlock 5m' : '⏸️ Pausar AdBlock 5m', callback_data: 'vg:dns_pause:5' },
          { text: isEn ? '⏸️ Pause 15m' : '⏸️ Pausar 15m', callback_data: 'vg:dns_pause:15' },
        ]);
      } else {
        kb.push([{ text: isEn ? '🛡️ Resume AdBlock' : '🛡️ Activar AdBlock', callback_data: 'vg:dns_enable' }]);
      }
    }
  }

  if (net.vpn) {
    const prov = net.vpn.provider === 'tailscale' ? 'Tailscale' : 'wg-easy';
    if (!net.vpn.available) {
      lines.push(`🔒 <b>${prov}</b>: ⚠️ ${esc(net.vpn.error ?? (isEn ? 'unavailable' : 'no disponible'))}`);
    } else {
      lines.push(`🔒 <b>${prov}</b>: ${net.vpn.onlinePeers}/${net.vpn.totalPeers} ${isEn ? 'peers online' : 'equipos en línea'}`);
      for (const p of net.vpn.peers.slice(0, 6)) {
        lines.push(`${p.online ? '🟢' : '⚪'} ${esc(p.name)}${p.ip ? ` (<code>${esc(p.ip)}</code>)` : ''}`);
      }
    }
  }

  if (net.wolDevices.length > 0) {
    lines.push('', `<b>⚡ Wake-on-LAN (${net.wolDevices.length}):</b>`);
    for (let i = 0; i < Math.min(net.wolDevices.length, 8); i += 2) {
      const row: TgInlineButton[] = [];
      for (const d of net.wolDevices.slice(i, i + 2)) {
        const cb = `vg:wol:${d.id}`;
        if (cbFits(cb)) row.push({ text: `⚡ ${trunc(d.name, 18)}`, callback_data: cb });
      }
      if (row.length) kb.push(row);
    }
  }

  if (!net.dns && !net.vpn && net.wolDevices.length === 0) {
    lines.push(
      isEn
        ? 'No DNS AdBlock, VPN or Wake-on-LAN devices configured yet.'
        : 'Todavía no hay servicios DNS AdBlock, VPN ni equipos Wake-on-LAN configurados.',
    );
  }

  kb.push([
    { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:network' },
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

/** Handles slash commands (`/menu`, `/start`, `/casa`, `/camaras`, `/media`, `/buscar`, `/docker`, `/energia`, `/estado`, `/resumen`) from authorized chats. */
export async function handleMenuMessage(deps: AppDeps, token: string, msg: TgMessage): Promise<void> {
  const chatId = String(msg.chat.id);
  const role = chatRole(deps, chatId);
  if (!role) return;
  const isAdmin = role === 'admin';
  const raw = (msg.text ?? '').trim();
  if (!raw.startsWith('/')) return;
  const parts = raw.split(/\s+/);
  const cmd = parts[0].split('@')[0].toLowerCase();
  const arg = raw.slice(parts[0].length).trim();
  const isEn = getSettings(deps.db).language === 'en';

  let view: { html: string; keyboard: TgInlineButton[][] } | null = null;
  if (cmd === '/menu' || cmd === '/start') view = mainMenuView(deps, isEn, isAdmin);
  else if ((cmd === '/resumen' || cmd === '/summary') && isAdmin) view = await summaryView(deps, isEn);
  else if (cmd === '/camaras' || cmd === '/cameras') view = camerasMenuView(deps, isEn, isAdmin);
  else if ((cmd === '/estado' || cmd === '/status') && isAdmin) view = serverView(deps, isEn);
  else if ((cmd === '/red' || cmd === '/network') && isAdmin) view = await networkView(deps, isEn);
  else if (cmd === '/casa' || cmd === '/home') view = casaView(deps, isEn);
  else if (cmd === '/media' || cmd === '/multimedia') view = await mediaView(deps, isEn, isAdmin);
  else if (cmd === '/buscar' || cmd === '/search') {
    if (!arg) {
      view = {
        html: isEn ? '🔍 Usage: <code>/search Dune</code>' : '🔍 Uso: <code>/buscar Dune</code>',
        keyboard: [[{ text: '🎬 Media', callback_data: 'vg:media' }]],
      };
    } else {
      view = await mediaSearchView(deps, arg, isEn);
    }
  } else if (cmd === '/docker' && isAdmin) view = await dockerView(deps, isEn);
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
  const by = cb.from?.first_name || cb.from?.username || 'Telegram';
  const data = cb.data ?? '';
  const isEn = getSettings(deps.db).language === 'en';
  const isMediaMsg = Boolean((cb.message?.photo && cb.message.photo.length > 0) || cb.message?.video);

  const isAdminOnlyCb =
    data === 'vg:docker' ||
    data === 'vg:server' ||
    data === 'vg:network' ||
    data === 'vg:dns_enable' ||
    data === 'vg:summary' ||
    data === 'vg:mon_all' ||
    data === 'vg:deploys' ||
    data === 'vg:arm_indoor' ||
    data === 'vg:disarm_indoor' ||
    data === 'vg:media_pause' ||
    data === 'vg:media_resume' ||
    data.startsWith('vg:dns_pause:') ||
    data.startsWith('vg:wol:') ||
    data.startsWith('vg:docker_list:') ||
    data.startsWith('vg:ctr:') ||
    data.startsWith('vg:ctr_act:') ||
    data.startsWith('vg:ctr_logs:') ||
    data.startsWith('vg:deploy_go:') ||
    data.startsWith('vg:restart:') ||
    data.startsWith('vg:mon:') ||
    data.startsWith('vg:dismiss:');
  if (isAdminOnlyCb && !isAdmin) {
    await answer(isEn ? 'Admin only' : 'Solo administrador', true);
    return;
  }

  const renderView = async (view: { html: string; keyboard: TgInlineButton[][] }) => {
    if (msgId != null && !isMediaMsg) {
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
    await renderView(mainMenuView(deps, isEn, isAdmin));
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
    logAudit(deps.db, { userId: null, action: 'telegram.lights_off', target: 'casa', details: { count: lit.length, by } }, deps.clock);
    await answer(isEn ? `Turned off ${lit.length} lights` : `Apagadas ${lit.length} luces`);
    await renderView(casaView(deps, isEn));
    return;
  }
  if (data === 'vg:blinds:open' || data === 'vg:blinds:close') {
    if (!deps.ha) {
      await answer('Home Assistant no disponible', true);
      return;
    }
    const open = data === 'vg:blinds:open';
    const blinds = Object.values(casaState(deps).devices).filter((d) => d.kind === 'blind');
    await Promise.all(
      blinds.map((d) => deps.ha!.callService(d.id.split('.')[0], open ? 'open_cover' : 'close_cover', {}, d.id).catch(() => undefined)),
    );
    logAudit(deps.db, { userId: null, action: open ? 'telegram.blinds_open' : 'telegram.blinds_close', target: 'casa', details: { count: blinds.length, by } }, deps.clock);
    await answer(open ? (isEn ? 'Opening blinds' : 'Subiendo persianas') : (isEn ? 'Closing blinds' : 'Bajando persianas'));
    await renderView(casaView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:climate:')) {
    const entityId = data.slice('vg:climate:'.length);
    const dev = casaState(deps).devices[entityId];
    if (!dev || dev.kind !== 'climate' || !deps.ha) {
      await answer('No disponible', true);
      return;
    }
    const turnOn = dev.state === 'off';
    await deps.ha.callService('climate', turnOn ? 'turn_on' : 'turn_off', {}, entityId).catch(() => undefined);
    logAudit(deps.db, { userId: null, action: 'telegram.climate', target: entityId, details: { turnOn, by } }, deps.clock);
    await answer(turnOn ? (isEn ? `Turned on ${dev.name}` : `Encendido ${dev.name}`) : (isEn ? `Turned off ${dev.name}` : `Apagado ${dev.name}`));
    await renderView(casaView(deps, isEn));
    return;
  }
  if (data === 'vg:scenes') {
    await answer();
    await renderView(scenesView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:scene:')) {
    const entityId = data.slice('vg:scene:'.length);
    const dev = casaState(deps).devices[entityId];
    if (!dev || dev.kind !== 'scene' || !deps.ha) {
      await answer('No disponible', true);
      return;
    }
    await deps.ha.callService('scene', 'turn_on', {}, entityId).catch(() => undefined);
    logAudit(deps.db, { userId: null, action: 'telegram.scene', target: entityId, details: { by } }, deps.clock);
    await answer(isEn ? `Scene "${dev.name}" activated` : `Escena «${dev.name}» activada`);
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
    logAudit(deps.db, { userId: null, action: 'telegram.garage', target: entityId, details: { service: svc, by } }, deps.clock);
    await answer(isEn ? 'Garage command sent' : 'Orden enviada al garaje');
    await renderView(casaView(deps, isEn));
    return;
  }
  if (data === 'vg:cams') {
    await answer();
    await renderView(camerasMenuView(deps, isEn, isAdmin));
    return;
  }
  if (data === 'vg:arm_indoor' || data === 'vg:disarm_indoor') {
    const enabled = data === 'vg:arm_indoor';
    const res = setOnvifCamerasMotionAlerts(deps.db, { scope: 'indoor', enabled }, (deps.clock ?? Date.now)());
    logAudit(deps.db, { userId: null, action: enabled ? 'telegram.arm_indoor' : 'telegram.disarm_indoor', target: 'casa:cameras:indoor', details: { matched: res.matched, by } }, deps.clock);
    if (res.changed > 0 && deps.hub?.hasSubscribers('casa.state')) {
      deps.hub.publish('casa.state', casaState(deps));
    }
    await answer(enabled ? (isEn ? '🛡️ Indoor cameras armed' : '🛡️ Cámaras de interior armadas') : (isEn ? '🔓 Indoor cameras disarmed' : '🔓 Cámaras de interior desarmadas'));
    await renderView(camerasMenuView(deps, isEn, isAdmin));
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
    const row1: TgInlineButton[] = [{ text: isEn ? '🔄 New photo' : '🔄 Otra foto', callback_data: `vg:cam:${camId}` }];
    if (camId.startsWith('onvif:') && cbFits(`vg:clip:${camId}`)) {
      row1.push({ text: isEn ? '🎞️ Last clip' : '🎞️ Último clip', callback_data: `vg:clip:${camId}` });
    }
    const row2: TgInlineButton[] = [];
    if (camId.startsWith('onvif:') && cbFits(`vg:mute_cam:${camId}`)) {
      row2.push({ text: '🔇 30m', callback_data: `vg:mute_cam:${camId}` });
      row2.push({ text: '🔇 2h', callback_data: `vg:mute_cam2:${camId}` });
    }
    row2.push({ text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' });

    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('caption', `📸 <b>${esc(photo.name)}</b> · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
    form.append('parse_mode', 'HTML');
    form.append('photo', new Blob([new Uint8Array(photo.body)], { type: photo.contentType }), 'snapshot.jpg');
    form.append('reply_markup', JSON.stringify({ inline_keyboard: [row1, row2] }));
    await tgCall(deps, token, 'sendPhoto', form);
    return;
  }
  if (data.startsWith('vg:clip:')) {
    const camId = data.slice('vg:clip:'.length);
    const evs = listOnvifEvents(deps.db, { cameraId: camId, limit: 15 });
    const withClip = evs.find((e) => e.hasClip);
    const row = withClip ? getOnvifEventRow(deps.db, withClip.id) : null;
    const clipPath = row ? resolveEventAssetPath(deps.config.dataDir, row, 'clip') : null;
    if (!row || !clipPath) {
      await answer(isEn ? 'No motion clip saved for this camera' : 'No hay ningún clip guardado de esta cámara', true);
      return;
    }
    await answer(isEn ? 'Sending clip…' : 'Enviando clip…');
    try {
      const bytes = readFileSync(clipPath);
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append(
        'caption',
        `🎞️ <b>${esc(row.cameraName)}</b> · ${new Date(row.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}`,
      );
      form.append('parse_mode', 'HTML');
      form.append('video', new Blob([new Uint8Array(bytes)], { type: 'video/mp4' }), `clip_${row.id}.mp4`);
      form.append(
        'reply_markup',
        JSON.stringify({
          inline_keyboard: [[
            { text: isEn ? '📸 Live photo' : '📸 Foto en directo', callback_data: `vg:cam:${camId}` },
            { text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' },
          ]],
        }),
      );
      await tgCall(deps, token, 'sendVideo', form);
    } catch {
      await tgCall(deps, token, 'sendMessage', {
        chat_id: chatId,
        text: isEn ? '❌ Could not send clip.' : '❌ No se pudo enviar el clip.',
      });
    }
    return;
  }
  if (data === 'vg:media') {
    await answer();
    await renderView(await mediaView(deps, isEn, isAdmin));
    return;
  }
  if (data === 'vg:media_pause' || data === 'vg:media_resume') {
    if (!deps.mediaService) {
      await answer('Media no disponible', true);
      return;
    }
    const pause = data === 'vg:media_pause';
    try {
      await deps.mediaService.toggleAllDownloads(pause);
      logAudit(deps.db, { userId: null, action: pause ? 'telegram.media_pause' : 'telegram.media_resume', target: 'media', details: { by } }, deps.clock);
      await answer(pause ? (isEn ? 'Downloads paused' : 'Descargas pausadas') : (isEn ? 'Downloads resumed' : 'Descargas reanudadas'));
      await renderView(await mediaView(deps, isEn, isAdmin));
    } catch (e) {
      await answer(`Error: ${(e as Error).message}`, true);
    }
    return;
  }
  if (data.startsWith('vg:req:')) {
    const [, , type, idStr] = data.split(':');
    const tmdbId = Number(idStr);
    if (!deps.mediaService || (type !== 'movie' && type !== 'tv') || !Number.isInteger(tmdbId) || tmdbId <= 0) {
      await answer('Solicitud inválida', true);
      return;
    }
    try {
      const r = await deps.mediaService.requestSeerr(tmdbId, type, type === 'tv' ? 'all' : undefined);
      logAudit(deps.db, { userId: null, action: 'telegram.media_request', target: `${type}:${tmdbId}`, details: { ok: r.success, by } }, deps.clock);
      await answer(r.success ? (isEn ? '✅ Requested in Seerr' : '✅ Solicitado en Seerr') : (isEn ? 'Could not request' : 'No se pudo solicitar'), !r.success);
    } catch (e) {
      await answer(`Error: ${(e as Error).message}`, true);
    }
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
  if (data.startsWith('vg:docker_list:')) {
    const p = Number(data.slice('vg:docker_list:'.length)) || 0;
    await answer();
    await renderView(await dockerListView(deps, p, isEn));
    return;
  }
  if (data.startsWith('vg:ctr:')) {
    const name = data.slice('vg:ctr:'.length);
    await answer();
    await renderView(await containerDetailView(deps, name, isEn));
    return;
  }
  if (data.startsWith('vg:ctr_act:')) {
    const rest = data.slice('vg:ctr_act:'.length);
    const sep = rest.indexOf(':');
    const verb = rest.slice(0, sep) as 'restart' | 'start' | 'stop';
    const name = rest.slice(sep + 1);
    if (!deps.docker || !['restart', 'start', 'stop'].includes(verb) || !name) {
      await answer('No disponible', true);
      return;
    }
    try {
      await runAction({ ...deps, docker: deps.docker }, { id: 0 }, name, verb);
      await answer(isEn ? `${verb}: ${name}` : `Hecho (${verb}): ${name}`);
      deps.alertsRealtime?.trigger(true);
      await renderView(await containerDetailView(deps, name, isEn));
    } catch (e) {
      await answer(`Error: ${(e as Error).message}`, true);
    }
    return;
  }
  if (data.startsWith('vg:ctr_logs:')) {
    const name = data.slice('vg:ctr_logs:'.length);
    if (!deps.docker) {
      await answer('Docker no disponible', true);
      return;
    }
    await answer();
    try {
      const stream = await deps.docker.logs(name, { tail: 25, follow: false });
      const parsed = await readLines(stream);
      const text = parsed.map((l) => l.text).join('\n').trim();
      const snippet = text ? trunc(text, 3400) : (isEn ? '(no logs)' : '(sin logs)');
      await renderView({
        html: `📜 <b>${esc(name)}</b>\n<pre>${esc(snippet)}</pre>`,
        keyboard: [[
          { text: isEn ? '🔄 Refresh logs' : '🔄 Actualizar logs', callback_data: `vg:ctr_logs:${name}` },
          { text: `↩️ ${trunc(name, 16)}`, callback_data: `vg:ctr:${name}` },
        ]],
      });
    } catch (e) {
      await renderView({
        html: `📜 <b>${esc(name)}</b>\n❌ ${esc((e as Error).message || 'Error')}`,
        keyboard: [[{ text: `↩️ ${trunc(name, 16)}`, callback_data: `vg:ctr:${name}` }]],
      });
    }
    return;
  }
  if (data === 'vg:deploys') {
    await answer();
    await renderView(deploysView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:deploy_go:')) {
    const projectId = data.slice('vg:deploy_go:'.length);
    await answer(isEn ? 'Starting deploy…' : 'Lanzando despliegue…');
    try {
      const res = await runProjectAutoDeploy(deps, projectId, { trigger: 'manual', by });
      const msg =
        res.status === 'passed'
          ? (isEn ? `✅ Deploy finished (${esc(res.commitSha?.slice(0, 7) ?? 'ok')})` : `✅ Despliegue completado (${esc(res.commitSha?.slice(0, 7) ?? 'ok')})`)
          : res.status === 'queued'
            ? (isEn ? '⏳ Deploy already running, queued follow-up.' : '⏳ Ya hay un despliegue en curso, puesto en cola.')
            : (isEn ? `❌ Deploy failed: ${esc(res.error ?? 'error')}` : `❌ Despliegue fallido: ${esc(res.error ?? 'error')}`);
      await tgCall(deps, token, 'sendMessage', { chat_id: chatId, text: msg, parse_mode: 'HTML' });
      await renderView(deploysView(deps, isEn));
    } catch (e) {
      await tgCall(deps, token, 'sendMessage', {
        chat_id: chatId,
        text: `❌ ${esc((e as Error).message || 'Error')}`,
        parse_mode: 'HTML',
      });
    }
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
      await renderView(await dockerView(deps, isEn));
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
  if (data === 'vg:network') {
    await answer();
    await renderView(await networkView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:dns_pause:')) {
    const mins = Number(data.slice('vg:dns_pause:'.length)) || 5;
    try {
      await setDnsProtection(deps, false, mins, { userId: null, by });
      await answer(isEn ? `AdBlock paused for ${mins} min` : `AdBlock pausado ${mins} min`);
      await renderView(await networkView(deps, isEn));
    } catch (e) {
      await answer(`Error: ${(e as Error).message}`, true);
    }
    return;
  }
  if (data === 'vg:dns_enable') {
    try {
      await setDnsProtection(deps, true, undefined, { userId: null, by });
      await answer(isEn ? 'AdBlock protection resumed' : 'Protección AdBlock activada');
      await renderView(await networkView(deps, isEn));
    } catch (e) {
      await answer(`Error: ${(e as Error).message}`, true);
    }
    return;
  }
  if (data.startsWith('vg:wol:')) {
    const devId = data.slice('vg:wol:'.length);
    const dev = getWolDevice(deps.db, devId);
    if (!dev) {
      await answer(isEn ? 'Device not found' : 'Equipo no encontrado', true);
      return;
    }
    try {
      await sendWakeOnLan(dev.mac, dev.broadcastIp || '255.255.255.255', dev.port || 9);
      logAudit(deps.db, { userId: null, action: 'telegram.wol_wake', target: dev.id, details: { name: dev.name, mac: dev.mac, by } }, deps.clock);
      await answer(isEn ? `⚡ Magic Packet sent to ${dev.name}` : `⚡ Magic Packet enviado a ${dev.name}`);
    } catch (e) {
      await answer(`Error: ${(e as Error).message}`, true);
    }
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
  if (data.startsWith('vg:mute_cam2:')) {
    const camId = data.slice('vg:mute_cam2:'.length);
    muteCameraAlerts(camId, 2 * 60 * 60_000);
    await answer(isEn ? 'Camera muted for 2 h' : 'Cámara silenciada 2 h');
    return;
  }
  await answer();
}
