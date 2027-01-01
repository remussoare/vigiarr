/**
 * Interactive Telegram bot menu & quick-action callbacks (`vg:*`).
 * Strictly restricted to authorized chat IDs configured in Settings › Alerts.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AppDeps } from '../app.js';
import { casaState } from '../casa/service.js';
import { resolveAction } from '../casa/actions.js';
import type { CasaState, Device, Zone } from '../casa/catalog.js';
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
import { getNetworkOverview } from '../server/network/dns-vpn.js';
import { getWolDevice, sendWakeOnLan } from '../server/network/wol.js';
import { buildDailySummaryText } from '../notifications/daily-summary.js';
import { getNotificationSettings } from '../notifications/store.js';
import { saveDismissedAlert } from '../alerts/store.js';
import { getSettings } from '../settings/store.js';
import { logAudit } from '../audit/log.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cbFits = (s: string) => Buffer.byteLength(s, 'utf8') <= 64;
const trunc = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
/** Deterministic 10-byte key so long Home Assistant entity/zone IDs never exceed Telegram's 64-byte callback_data limit. */
const shortKey = (id: string) => createHash('sha256').update(id).digest('base64url').slice(0, 10);
const findZoneByKey = (state: CasaState, key: string): Zone | undefined =>
  state.floors.flatMap((f) => f.zones).find((z) => z.id === key || shortKey(z.id) === key);
const findDeviceByKey = (state: CasaState, key: string): Device | undefined =>
  state.devices[key] ?? Object.values(state.devices).find((d) => shortKey(d.id) === key);

/** Temporary per-camera mute timestamps (cameraId -> muteUntilMs). */
const mutedCameras = new Map<string, number>();

/** Tracks the last language registered with Telegram `setMyCommands` per bot token. */
const registeredCommandLang = new Map<string, 'es' | 'en'>();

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

/** Registers native `/` autocomplete commands with Telegram whenever the token or Vigiarr language changes. */
export async function ensureBotCommandsRegistered(deps: AppDeps, token: string): Promise<void> {
  const isEn = getSettings(deps.db).language === 'en';
  const lang: 'es' | 'en' = isEn ? 'en' : 'es';
  if (registeredCommandLang.get(token) === lang) return;
  const prev = registeredCommandLang.get(token);
  registeredCommandLang.set(token, lang);
  const commands = isEn
    ? [
        { command: 'menu', description: 'Open Vigiarr control panel' },
        { command: 'home', description: 'Home: rooms, lights, blinds, climate & scenes' },
        { command: 'rooms', description: 'Control home devices by room' },
        { command: 'lights', description: 'Turn lights on or off individually' },
        { command: 'climate', description: 'Thermostats & AC temperature/modes' },
        { command: 'cameras', description: 'Live snapshots, clips & indoor alarm' },
        { command: 'media', description: 'Downloads & recently added media' },
        { command: 'search', description: 'Search & request movies/shows' },
        { command: 'energy', description: 'Solar, battery & grid energy flow' },
        { command: 'docker', description: 'Containers, logs & CI/CD deploys' },
        { command: 'status', description: 'Server telemetry & external monitors' },
        { command: 'network', description: 'Tailscale VPN & Wake-on-LAN' },
        { command: 'summary', description: 'Daily status summary' },
      ]
    : [
        { command: 'menu', description: 'Abrir panel de control Vigiarr' },
        { command: 'casa', description: 'Casa: habitaciones, luces, persianas, clima y escenas' },
        { command: 'habitaciones', description: 'Controlar dispositivos por habitación' },
        { command: 'luces', description: 'Encender o apagar luces una a una' },
        { command: 'clima', description: 'Termostatos y aire acondicionado' },
        { command: 'camaras', description: 'Fotos, clips y alarma de interior' },
        { command: 'media', description: 'Descargas y recién añadidos' },
        { command: 'buscar', description: 'Buscar y solicitar películas/series' },
        { command: 'energia', description: 'Flujo solar, batería y red' },
        { command: 'docker', description: 'Contenedores, logs y despliegues CI/CD' },
        { command: 'estado', description: 'Servidor y monitores externos' },
        { command: 'red', description: 'Tailscale VPN y Wake-on-LAN' },
        { command: 'resumen', description: 'Resumen diario de estado' },
      ];
  const r = await tgCall(deps, token, 'setMyCommands', { commands });
  if (!r.ok) {
    if (prev) registeredCommandLang.set(token, prev);
    else registeredCommandLang.delete(token);
  }
}

/** Immediately syncs Telegram `/` commands when Vigiarr language or Telegram settings change. */
export async function syncTelegramBotCommands(deps: AppDeps): Promise<void> {
  const tg = getNotificationSettings(deps.db, deps.config.secretKey).telegram;
  const token = tg?.botToken?.trim();
  if (!tg?.enabled || !token) return;
  await ensureBotCommandsRegistered(deps, token);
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

function hvacModeLabel(mode: string, isEn: boolean): string {
  const m = mode.toLowerCase();
  if (m === 'cool') return isEn ? '❄️ Cool' : '❄️ Frío';
  if (m === 'heat') return isEn ? '🔥 Heat' : '🔥 Calor';
  if (m === 'heat_cool' || m === 'auto') return isEn ? '🔄 Auto' : '🔄 Auto';
  if (m === 'dry') return isEn ? '💧 Dry' : '💧 Seco';
  if (m === 'fan_only') return isEn ? '💨 Fan' : '💨 Vent.';
  if (m === 'off') return isEn ? '⏻ Off' : '⏻ Apagar';
  return mode;
}

function isSecuritySensor(d: Device): boolean {
  if (d.kind !== 'sensor') return false;
  const dc = (d.attrs.deviceClass ?? '').toLowerCase();
  return ['door', 'window', 'opening', 'garage_door', 'motion', 'occupancy', 'presence', 'moisture', 'smoke', 'gas', 'lock', 'vibration'].includes(dc);
}

function isSensorAlerted(d: Device): boolean {
  return d.state === 'on' || d.state === 'open' || d.state === 'unlocked';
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
  const zones = state.floors.flatMap((f) => f.zones).filter((z) => z.devices.length > 0);
  const lights = devs.filter((d) => d.kind === 'light');
  const lit = lights.filter((d) => d.state === 'on');
  const blinds = devs.filter((d) => d.kind === 'blind');
  const openBlinds = blinds.filter((d) => d.state === 'open' || (d.attrs.position != null && d.attrs.position > 5));
  const climates = devs.filter((d) => d.kind === 'climate');
  const appliances = devs.filter((d) => d.kind === 'appliance' || d.kind === 'media');
  const activeApps = appliances.filter((d) => d.state === 'on' || d.state === 'playing');
  const secSensors = devs.filter(isSecuritySensor);
  const activeSec = secSensors.filter(isSensorAlerted);
  const scenes = devs.filter((d) => d.kind === 'scene');
  const garages = devs.filter((d) => d.kind === 'garage');
  const people = state.people ?? [];

  const lines = [`🏠 <b>${isEn ? 'Home' : 'Casa'}</b>`];
  if (state.weather && state.weather.temp != null) {
    lines.push(
      `🌤️ <b>${Math.round(state.weather.temp)}°C</b>${state.weather.condition ? ` · ${esc(state.weather.condition)}` : ''}${
        state.weather.humidity != null ? ` · 💧 ${Math.round(state.weather.humidity)}%` : ''
      }`,
    );
  }
  if (people.length > 0) {
    const pText = people
      .map((p) => `${p.home === true ? '🟢' : p.home === false ? '⚪' : '🟡'} ${esc(p.name)}`)
      .join(' · ');
    lines.push(`👥 ${pText}`);
  }
  lines.push(
    `💡 ${isEn ? 'Lights on' : 'Luces encendidas'}: <b>${lit.length}</b> / ${lights.length}${
      lit.length > 0 && lit.length <= 4 ? ` (${esc(lit.map((l) => l.name).join(', '))})` : ''
    }`,
  );
  if (blinds.length > 0) {
    lines.push(`🪟 ${isEn ? 'Blinds open' : 'Persianas abiertas'}: <b>${openBlinds.length}</b> / ${blinds.length}`);
  }
  if (appliances.length > 0) {
    lines.push(
      `🔌 ${isEn ? 'Plugs & Media on' : 'Enchufes / Media'}: <b>${activeApps.length}</b> / ${appliances.length}${
        activeApps.length > 0 && activeApps.length <= 3 ? ` (${esc(activeApps.map((a) => a.name).join(', '))})` : ''
      }`,
    );
  }
  for (const cl of climates.slice(0, 3)) {
    const cur = cl.attrs.current != null ? `${cl.attrs.current}°C` : '';
    const tgt = cl.attrs.target != null && cl.state !== 'off' ? ` → ${cl.attrs.target}°C` : '';
    lines.push(`❄️ ${esc(cl.name)}: <b>${esc(cl.state)}</b>${cur ? ` (${cur}${tgt})` : ''}`);
  }
  if (secSensors.length > 0) {
    lines.push(
      activeSec.length > 0
        ? `🔐 ${isEn ? 'Security active' : 'Seguridad activa'}: <b>${activeSec.length}</b> (${esc(activeSec.slice(0, 3).map((s) => s.name).join(', '))})`
        : `🔐 ${isEn ? 'Security' : 'Seguridad'}: ${isEn ? 'all closed / calm' : 'todo cerrado / tranquilo'}`,
    );
  }
  for (const g of garages) {
    lines.push(`🚗 ${esc(g.name)}: <b>${esc(g.state)}</b>`);
  }

  const kb: TgInlineButton[][] = [];
  // Primary navigation rows: Rooms, Lights, Blinds, Climate, Plugs/Media, Security, Scenes
  const row1: TgInlineButton[] = [];
  if (zones.length > 0) row1.push({ text: isEn ? `🚪 Rooms (${zones.length})` : `🚪 Habitaciones (${zones.length})`, callback_data: 'vg:rooms:0' });
  if (lights.length > 0) row1.push({ text: isEn ? `💡 Lights (${lit.length}/${lights.length})` : `💡 Luces (${lit.length}/${lights.length})`, callback_data: 'vg:lights:0' });
  if (row1.length) kb.push(row1);

  const row2: TgInlineButton[] = [];
  if (blinds.length > 0) row2.push({ text: isEn ? `🪟 Blinds (${openBlinds.length}/${blinds.length})` : `🪟 Persianas (${openBlinds.length}/${blinds.length})`, callback_data: 'vg:blinds:0' });
  if (climates.length > 0) {
    const cb = climates.length === 1 ? `vg:cl:${shortKey(climates[0].id)}` : 'vg:climates';
    row2.push({ text: isEn ? `❄️ Climate (${climates.length})` : `❄️ Clima (${climates.length})`, callback_data: cb });
  }
  if (row2.length) kb.push(row2);

  const row3: TgInlineButton[] = [];
  if (appliances.length > 0) row3.push({ text: isEn ? `🔌 Plugs (${activeApps.length}/${appliances.length})` : `🔌 Enchufes (${activeApps.length}/${appliances.length})`, callback_data: 'vg:appliances:0' });
  if (scenes.length > 0) row3.push({ text: isEn ? `🎬 Scenes (${scenes.length})` : `🎬 Escenas (${scenes.length})`, callback_data: 'vg:scenes' });
  if (row3.length) kb.push(row3);

  const row4: TgInlineButton[] = [];
  if (secSensors.length > 0 || listOnvifCameras(deps.db).some((c) => c.enabled)) {
    row4.push({
      text: activeSec.length > 0
        ? (isEn ? `🔐 Security (${activeSec.length}!)` : `🔐 Seguridad (${activeSec.length}!)`)
        : (isEn ? '🔐 Security' : '🔐 Seguridad'),
      callback_data: 'vg:security',
    });
  }
  for (const g of garages.slice(0, 1)) {
    row4.push({ text: `🚗 ${trunc(g.name, 16)}`, callback_data: `vg:garage_ask:${shortKey(g.id)}` });
  }
  if (row4.length) kb.push(row4);
  for (const g of garages.slice(1, 3)) {
    kb.push([{ text: `🚗 ${trunc(g.name, 22)}`, callback_data: `vg:garage_ask:${shortKey(g.id)}` }]);
  }

  if (lit.length > 0) {
    kb.push([{ text: isEn ? `💡 Turn off all lights (${lit.length})` : `💡 Apagar todas las luces (${lit.length})`, callback_data: 'vg:lights_off' }]);
  }
  kb.push([
    { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:casa' },
    { text: isEn ? '↩️ Menu' : '↩️ Menú', callback_data: 'vg:menu' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
}

function roomsView(deps: AppDeps, page: number, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const state = casaState(deps);
  const zones = state.floors.flatMap((f) => f.zones).filter((z) => z.devices.length > 0);
  if (zones.length === 0) {
    return {
      html: isEn ? '🚪 <b>Rooms</b>\nNo rooms with devices.' : '🚪 <b>Habitaciones</b>\nNo hay habitaciones con dispositivos.',
      keyboard: [[{ text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' }]],
    };
  }
  const perPage = 8;
  const maxPage = Math.max(0, Math.ceil(zones.length / perPage) - 1);
  const p = Math.max(0, Math.min(page, maxPage));
  const slice = zones.slice(p * perPage, (p + 1) * perPage);

  const lines = [`🚪 <b>${isEn ? 'Rooms' : 'Habitaciones'}</b> (${zones.length})`];
  const kb: TgInlineButton[][] = [];
  for (let i = 0; i < slice.length; i += 2) {
    const row: TgInlineButton[] = [];
    for (const z of slice.slice(i, i + 2)) {
      const zDevs = z.devices.map((id) => state.devices[id]).filter(Boolean);
      const litCount = zDevs.filter((d) => d.kind === 'light' && d.state === 'on').length;
      const tempTxt = z.temp != null ? ` ${Math.round(z.temp)}°` : '';
      const litTxt = litCount > 0 ? ` 💡${litCount}` : '';
      row.push({ text: `${trunc(z.name, 14)}${tempTxt}${litTxt}`, callback_data: `vg:room:${shortKey(z.id)}` });
    }
    kb.push(row);
  }
  if (maxPage > 0) {
    const nav: TgInlineButton[] = [];
    if (p > 0) nav.push({ text: '◀️', callback_data: `vg:rooms:${p - 1}` });
    nav.push({ text: `${p + 1}/${maxPage + 1}`, callback_data: `vg:rooms:${p}` });
    if (p < maxPage) nav.push({ text: '▶️', callback_data: `vg:rooms:${p + 1}` });
    kb.push(nav);
  }
  kb.push([
    { text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' },
    { text: isEn ? '🏠 Menu' : '🏠 Menú', callback_data: 'vg:menu' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
}

function roomDetailView(deps: AppDeps, zoneKey: string, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const state = casaState(deps);
  const zone = findZoneByKey(state, zoneKey);
  if (!zone) return roomsView(deps, 0, isEn);
  const zKey = shortKey(zone.id);
  const zDevs = zone.devices.map((id) => state.devices[id]).filter(Boolean);
  const lights = zDevs.filter((d) => d.kind === 'light');
  const lit = lights.filter((d) => d.state === 'on');
  const appliances = zDevs.filter((d) => d.kind === 'appliance' || d.kind === 'media');
  const blinds = zDevs.filter((d) => d.kind === 'blind');
  const climates = zDevs.filter((d) => d.kind === 'climate');
  const sensors = zDevs.filter(isSecuritySensor);

  const lines = [`🚪 <b>${esc(zone.name)}</b>${zone.temp != null ? ` · 🌡️ ${zone.temp}°C` : ''}`];
  if (lights.length > 0) lines.push(`💡 ${isEn ? 'Lights' : 'Luces'}: <b>${lit.length}/${lights.length}</b>`);
  for (const cl of climates) {
    const tgt = cl.attrs.target != null && cl.state !== 'off' ? ` → ${cl.attrs.target}°C` : '';
    lines.push(`❄️ ${esc(cl.name)}: <b>${esc(cl.state)}</b>${tgt}`);
  }
  const activeSens = sensors.filter(isSensorAlerted);
  if (activeSens.length > 0) {
    lines.push(`🔐 ${esc(activeSens.map((s) => s.name).join(', '))}`);
  }

  const kb: TgInlineButton[][] = [];
  const toggles = [...lights, ...appliances].slice(0, 10);
  for (let i = 0; i < toggles.length; i += 2) {
    const row: TgInlineButton[] = [];
    for (const d of toggles.slice(i, i + 2)) {
      const isOn = d.state === 'on' || d.state === 'playing';
      const icon = d.kind === 'light' ? (isOn ? '💡' : '⚪') : d.kind === 'media' ? (isOn ? '📺' : '⚪') : isOn ? '🔌' : '⚪';
      row.push({ text: `${icon} ${trunc(d.name, 16)}`, callback_data: `vg:dt:${shortKey(d.id)}:r:${zKey}` });
    }
    kb.push(row);
  }
  for (const bl of blinds.slice(0, 3)) {
    const bKey = shortKey(bl.id);
    const pos = bl.attrs.position != null ? ` ${bl.attrs.position}%` : '';
    kb.push([
      { text: `⬆️ ${trunc(bl.name, 12)}${pos}`, callback_data: `vg:bl:${bKey}:o:r:${zKey}` },
      { text: '⏹️', callback_data: `vg:bl:${bKey}:s:r:${zKey}` },
      { text: '⬇️', callback_data: `vg:bl:${bKey}:c:r:${zKey}` },
    ]);
  }
  for (const cl of climates.slice(0, 2)) {
    kb.push([{ text: `❄️ ${trunc(cl.name, 20)} (${cl.state})`, callback_data: `vg:cl:${shortKey(cl.id)}` }]);
  }
  if (lit.length > 0) {
    kb.push([{ text: isEn ? `💡 Turn off room lights (${lit.length})` : `💡 Apagar luces de ${trunc(zone.name, 14)} (${lit.length})`, callback_data: `vg:zoff:${zKey}` }]);
  }
  kb.push([
    { text: '🔄', callback_data: `vg:room:${zKey}` },
    { text: isEn ? '↩️ Rooms' : '↩️ Habitaciones', callback_data: 'vg:rooms:0' },
    { text: isEn ? '🏠 Home' : '🏠 Casa', callback_data: 'vg:casa' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
}

function lightsView(deps: AppDeps, page: number, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const state = casaState(deps);
  const lights = Object.values(state.devices)
    .filter((d) => d.kind === 'light')
    .sort((a, b) => Number(b.state === 'on') - Number(a.state === 'on') || a.name.localeCompare(b.name));
  if (lights.length === 0) {
    return {
      html: isEn ? '💡 <b>Lights</b>\nNo lights configured.' : '💡 <b>Luces</b>\nNo hay luces configuradas.',
      keyboard: [[{ text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' }]],
    };
  }
  const lit = lights.filter((l) => l.state === 'on');
  const perPage = 10;
  const maxPage = Math.max(0, Math.ceil(lights.length / perPage) - 1);
  const p = Math.max(0, Math.min(page, maxPage));
  const slice = lights.slice(p * perPage, (p + 1) * perPage);

  const lines = [
    `💡 <b>${isEn ? 'Lights' : 'Luces'}</b> · <b>${lit.length}</b> / ${lights.length} ${isEn ? 'on' : 'encendidas'}`,
    isEn ? 'Tap any light to toggle it:' : 'Pulsa una luz para encenderla o apagarla:',
  ];
  const kb: TgInlineButton[][] = [];
  for (let i = 0; i < slice.length; i += 2) {
    const row: TgInlineButton[] = [];
    for (const l of slice.slice(i, i + 2)) {
      const icon = l.state === 'on' ? '💡' : '⚪';
      const br = l.state === 'on' && l.attrs.brightnessPct != null ? ` ${l.attrs.brightnessPct}%` : '';
      row.push({ text: `${icon} ${trunc(l.name, 14)}${br}`, callback_data: `vg:dt:${shortKey(l.id)}:l:${p}` });
    }
    kb.push(row);
  }
  if (lit.length > 0) {
    kb.push([{ text: isEn ? `💡 Turn off all (${lit.length})` : `💡 Apagar todas (${lit.length})`, callback_data: 'vg:lights_off:l' }]);
  }
  if (maxPage > 0) {
    const nav: TgInlineButton[] = [];
    if (p > 0) nav.push({ text: '◀️', callback_data: `vg:lights:${p - 1}` });
    nav.push({ text: `${p + 1}/${maxPage + 1}`, callback_data: `vg:lights:${p}` });
    if (p < maxPage) nav.push({ text: '▶️', callback_data: `vg:lights:${p + 1}` });
    kb.push(nav);
  }
  kb.push([
    { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: `vg:lights:${p}` },
    { text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
}

function blindsView(deps: AppDeps, page: number, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const state = casaState(deps);
  const blinds = Object.values(state.devices)
    .filter((d) => d.kind === 'blind')
    .sort((a, b) => a.name.localeCompare(b.name));
  if (blinds.length === 0) {
    return {
      html: isEn ? '🪟 <b>Blinds</b>\nNo blinds configured.' : '🪟 <b>Persianas</b>\nNo hay persianas configuradas.',
      keyboard: [[{ text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' }]],
    };
  }
  const perPage = 6;
  const maxPage = Math.max(0, Math.ceil(blinds.length / perPage) - 1);
  const p = Math.max(0, Math.min(page, maxPage));
  const slice = blinds.slice(p * perPage, (p + 1) * perPage);

  const lines = [`🪟 <b>${isEn ? 'Blinds' : 'Persianas'}</b> (${blinds.length})`];
  for (const bl of slice) {
    const pos = bl.attrs.position != null ? ` (${bl.attrs.position}%)` : '';
    lines.push(`• ${esc(bl.name)}: <b>${esc(bl.state)}</b>${pos}`);
  }
  const kb: TgInlineButton[][] = [];
  for (const bl of slice) {
    const bKey = shortKey(bl.id);
    kb.push([
      { text: `⬆️ ${trunc(bl.name, 14)}`, callback_data: `vg:bl:${bKey}:o:b:${p}` },
      { text: '⏹️', callback_data: `vg:bl:${bKey}:s:b:${p}` },
      { text: '⬇️', callback_data: `vg:bl:${bKey}:c:b:${p}` },
    ]);
  }
  kb.push([
    { text: isEn ? '⬆️ Open all' : '⬆️ Subir todas', callback_data: 'vg:blinds:open' },
    { text: isEn ? '⬇️ Close all' : '⬇️ Bajar todas', callback_data: 'vg:blinds:close' },
  ]);
  if (maxPage > 0) {
    const nav: TgInlineButton[] = [];
    if (p > 0) nav.push({ text: '◀️', callback_data: `vg:blinds:${p - 1}` });
    nav.push({ text: `${p + 1}/${maxPage + 1}`, callback_data: `vg:blinds:${p}` });
    if (p < maxPage) nav.push({ text: '▶️', callback_data: `vg:blinds:${p + 1}` });
    kb.push(nav);
  }
  kb.push([
    { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: `vg:blinds:${p}` },
    { text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
}

function climatesView(deps: AppDeps, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const climates = Object.values(casaState(deps).devices).filter((d) => d.kind === 'climate');
  if (climates.length === 0) {
    return {
      html: isEn ? '❄️ <b>Climate</b>\nNo thermostats or A/C configured.' : '❄️ <b>Clima</b>\nNo hay termostatos ni aire acondicionado.',
      keyboard: [[{ text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' }]],
    };
  }
  if (climates.length === 1) return climateDetailView(deps, shortKey(climates[0].id), isEn);
  const lines = [`❄️ <b>${isEn ? 'Climate' : 'Climatización'}</b>`];
  const kb: TgInlineButton[][] = [];
  for (const cl of climates.slice(0, 10)) {
    const cur = cl.attrs.current != null ? `${cl.attrs.current}°C` : '';
    const tgt = cl.attrs.target != null && cl.state !== 'off' ? ` → ${cl.attrs.target}°C` : '';
    lines.push(`• <b>${esc(cl.name)}</b>: ${esc(hvacModeLabel(cl.state, isEn))}${cur ? ` (${cur}${tgt})` : ''}`);
    kb.push([{ text: `${cl.state === 'off' ? '⚪' : '❄️'} ${trunc(cl.name, 22)}${tgt}`, callback_data: `vg:cl:${shortKey(cl.id)}` }]);
  }
  kb.push([
    { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:climates' },
    { text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
}

function climateDetailView(deps: AppDeps, devKey: string, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const state = casaState(deps);
  const dev = findDeviceByKey(state, devKey);
  if (!dev || dev.kind !== 'climate') return climatesView(deps, isEn);
  const dKey = shortKey(dev.id);
  const totalClimates = Object.values(state.devices).filter((d) => d.kind === 'climate').length;

  const lines = [`❄️ <b>${esc(dev.name)}</b>`];
  lines.push(`${isEn ? 'Mode' : 'Modo'}: <b>${esc(hvacModeLabel(dev.state, isEn))}</b>`);
  if (dev.attrs.current != null) lines.push(`🌡️ ${isEn ? 'Current' : 'Actual'}: <b>${dev.attrs.current}°C</b>`);
  if (dev.attrs.target != null) lines.push(`🎯 ${isEn ? 'Target' : 'Objetivo'}: <b>${dev.attrs.target}°C</b>`);

  const kb: TgInlineButton[][] = [];
  const targetVal = dev.attrs.target ?? dev.attrs.current ?? 22;
  kb.push([
    { text: '➖ −1°C', callback_data: `vg:clt:${dKey}:-` },
    { text: `🎯 ${targetVal}°C`, callback_data: `vg:cl:${dKey}` },
    { text: '➕ +1°C', callback_data: `vg:clt:${dKey}:+` },
  ]);

  const modes = dev.caps.hvacModes?.length ? dev.caps.hvacModes : ['cool', 'heat', 'auto', 'off'];
  for (let i = 0; i < modes.length; i += 3) {
    kb.push(
      modes.slice(i, i + 3).map((m) => ({
        text: `${dev.state === m ? '✓ ' : ''}${hvacModeLabel(m, isEn)}`,
        callback_data: `vg:clm:${dKey}:${m}`,
      })),
    );
  }

  const footer: TgInlineButton[] = [{ text: '🔄', callback_data: `vg:cl:${dKey}` }];
  if (totalClimates > 1) footer.push({ text: isEn ? '↩️ Climate' : '↩️ Clima', callback_data: 'vg:climates' });
  footer.push({ text: isEn ? '🏠 Home' : '🏠 Casa', callback_data: 'vg:casa' });
  kb.push(footer);
  return { html: lines.join('\n'), keyboard: kb };
}

function appliancesView(deps: AppDeps, page: number, isEn: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const state = casaState(deps);
  const items = Object.values(state.devices)
    .filter((d) => d.kind === 'appliance' || d.kind === 'media')
    .sort((a, b) => Number(b.state === 'on' || b.state === 'playing') - Number(a.state === 'on' || a.state === 'playing') || a.name.localeCompare(b.name));
  if (items.length === 0) {
    return {
      html: isEn ? '🔌 <b>Plugs & Media</b>\nNo plugs or media players configured.' : '🔌 <b>Enchufes y Media</b>\nNo hay enchufes ni reproductores configurados.',
      keyboard: [[{ text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' }]],
    };
  }
  const active = items.filter((d) => d.state === 'on' || d.state === 'playing');
  const perPage = 10;
  const maxPage = Math.max(0, Math.ceil(items.length / perPage) - 1);
  const p = Math.max(0, Math.min(page, maxPage));
  const slice = items.slice(p * perPage, (p + 1) * perPage);

  const lines = [
    `🔌 <b>${isEn ? 'Plugs & Media' : 'Enchufes y Media'}</b> · <b>${active.length}</b> / ${items.length} ${isEn ? 'on' : 'activos'}`,
    isEn ? 'Tap a device to toggle it:' : 'Pulsa un dispositivo para encenderlo o apagarlo:',
  ];
  const kb: TgInlineButton[][] = [];
  for (let i = 0; i < slice.length; i += 2) {
    const row: TgInlineButton[] = [];
    for (const d of slice.slice(i, i + 2)) {
      const isOn = d.state === 'on' || d.state === 'playing';
      const icon = d.kind === 'media' ? (isOn ? '📺' : '⚪') : isOn ? '🔌' : '⚪';
      row.push({ text: `${icon} ${trunc(d.name, 16)}`, callback_data: `vg:dt:${shortKey(d.id)}:a:${p}` });
    }
    kb.push(row);
  }
  if (maxPage > 0) {
    const nav: TgInlineButton[] = [];
    if (p > 0) nav.push({ text: '◀️', callback_data: `vg:appliances:${p - 1}` });
    nav.push({ text: `${p + 1}/${maxPage + 1}`, callback_data: `vg:appliances:${p}` });
    if (p < maxPage) nav.push({ text: '▶️', callback_data: `vg:appliances:${p + 1}` });
    kb.push(nav);
  }
  kb.push([
    { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: `vg:appliances:${p}` },
    { text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' },
  ]);
  return { html: lines.join('\n'), keyboard: kb };
}

function securityView(deps: AppDeps, isEn: boolean, isAdmin: boolean): { html: string; keyboard: TgInlineButton[][] } {
  const state = casaState(deps);
  const devs = Object.values(state.devices);
  const sensors = devs.filter(isSecuritySensor);
  const active = sensors.filter(isSensorAlerted);
  const lowBat = devs.filter((d) => d.attrs.battery != null && d.attrs.battery <= 20);
  const onvif = listOnvifCameras(deps.db).filter((c) => c.enabled);
  const indoorOnvif = onvif.filter((c) => !c.outdoor);
  const indoorArmed = indoorOnvif.length > 0 && indoorOnvif.some((c) => c.motionAlerts);

  const lines = [`🔐 <b>${isEn ? 'Home Security' : 'Seguridad de Casa'}</b>`];
  if (indoorOnvif.length > 0) {
    lines.push(
      indoorArmed
        ? (isEn ? `🛡️ Indoor cameras: <b>Armed</b> (${indoorOnvif.filter((c) => c.motionAlerts).length}/${indoorOnvif.length})` : `🛡️ Cámaras interior: <b>Armadas</b> (${indoorOnvif.filter((c) => c.motionAlerts).length}/${indoorOnvif.length})`)
        : (isEn ? '🔓 Indoor cameras: <b>Disarmed</b>' : '🔓 Cámaras interior: <b>Desarmadas</b>'),
    );
  }
  if (active.length > 0) {
    lines.push('', `<b>⚠️ ${isEn ? 'Active / Open' : 'Activos / Abiertos'} (${active.length}):</b>`);
    for (const s of active.slice(0, 10)) {
      const dc = (s.attrs.deviceClass ?? '').toLowerCase();
      const ico = dc === 'moisture' ? '💧' : dc === 'smoke' || dc === 'gas' ? '🔥' : dc === 'motion' || dc === 'occupancy' ? '🏃' : '🚪';
      lines.push(`${ico} ${esc(s.name)} — <b>${esc(s.state)}</b>`);
    }
  } else if (sensors.length > 0) {
    lines.push(`✅ ${isEn ? `All ${sensors.length} security sensors normal.` : `Todos los sensores (${sensors.length}) cerrados / en reposo.`}`);
  }
  if (lowBat.length > 0) {
    lines.push('', `<b>🪫 ${isEn ? 'Low battery' : 'Batería baja'}:</b>`);
    for (const b of lowBat.slice(0, 6)) {
      lines.push(`• ${esc(b.name)}: <b>${Math.round(b.attrs.battery!)}%</b>`);
    }
  }

  const kb: TgInlineButton[][] = [];
  if (isAdmin && indoorOnvif.length > 0) {
    kb.push([
      indoorArmed
        ? { text: isEn ? '🔓 Disarm indoor cameras' : '🔓 Desarmar cámaras interior', callback_data: 'vg:disarm_indoor' }
        : { text: isEn ? '🛡️ Arm indoor cameras' : '🛡️ Armar cámaras interior', callback_data: 'vg:arm_indoor' },
    ]);
  }
  if (onvif.length > 0 || devs.some((d) => d.kind === 'camera')) {
    kb.push([{ text: isEn ? '📹 Live cameras' : '📹 Ver cámaras', callback_data: 'vg:cams' }]);
  }
  kb.push([
    { text: isEn ? '🔄 Refresh' : '🔄 Actualizar', callback_data: 'vg:security' },
    { text: isEn ? '↩️ Home' : '↩️ Casa', callback_data: 'vg:casa' },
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
      const cb = `vg:scene:${shortKey(sc.id)}`;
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
  const lines = [`🌐 <b>${isEn ? 'Network & Wake-on-LAN' : 'Red y Equipos (WoL)'}</b>`];
  const kb: TgInlineButton[][] = [];

  if (net.vpn) {
    if (!net.vpn.available) {
      lines.push(`🔒 <b>Tailscale</b>: ⚠️ ${esc(net.vpn.error ?? (isEn ? 'unavailable' : 'no disponible'))}`);
    } else {
      lines.push(`🔒 <b>Tailscale</b>: ${net.vpn.onlinePeers}/${net.vpn.totalPeers} ${isEn ? 'peers online' : 'equipos en línea'}`);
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

  if (!net.vpn && net.wolDevices.length === 0) {
    lines.push(
      isEn
        ? 'No Tailscale container detected and no Wake-on-LAN devices configured yet.'
        : 'No se detectó ningún contenedor Tailscale ni hay equipos Wake-on-LAN configurados.',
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
  else if (cmd === '/habitaciones' || cmd === '/rooms') view = roomsView(deps, 0, isEn);
  else if (cmd === '/luces' || cmd === '/lights') view = lightsView(deps, 0, isEn);
  else if (cmd === '/clima' || cmd === '/climate') view = climatesView(deps, isEn);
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
    data === 'vg:summary' ||
    data === 'vg:mon_all' ||
    data === 'vg:deploys' ||
    data === 'vg:arm_indoor' ||
    data === 'vg:disarm_indoor' ||
    data === 'vg:media_pause' ||
    data === 'vg:media_resume' ||
    data.startsWith('vg:wol:') ||
    data.startsWith('vg:docker_list:') ||
    data.startsWith('vg:ctr:') ||
    data.startsWith('vg:ctr_act:') ||
    data.startsWith('vg:ctr_logs:') ||
    data.startsWith('vg:deploy_go:') ||
    data.startsWith('vg:restart:') ||
    data.startsWith('vg:mon:') ||
    data.startsWith('vg:mute_cam:') ||
    data.startsWith('vg:mute_cam2:') ||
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
  if (data.startsWith('vg:rooms:')) {
    const p = Number(data.slice('vg:rooms:'.length)) || 0;
    await answer();
    await renderView(roomsView(deps, p, isEn));
    return;
  }
  if (data.startsWith('vg:room:')) {
    const zKey = data.slice('vg:room:'.length);
    await answer();
    await renderView(roomDetailView(deps, zKey, isEn));
    return;
  }
  if (data.startsWith('vg:zoff:')) {
    const zKey = data.slice('vg:zoff:'.length);
    const state = casaState(deps);
    const zone = findZoneByKey(state, zKey);
    if (!deps.ha || !zone) {
      await answer('No disponible', true);
      return;
    }
    const lit = zone.devices.map((id) => state.devices[id]).filter((d) => d && d.kind === 'light' && d.state === 'on');
    await Promise.all(lit.map((d) => deps.ha!.callService(d.id.split('.')[0], 'turn_off', {}, d.id).catch(() => undefined)));
    logAudit(deps.db, { userId: null, action: 'telegram.zone_lights_off', target: zone.id, details: { count: lit.length, by } }, deps.clock);
    await answer(isEn ? `Turned off ${lit.length} lights in ${zone.name}` : `Apagadas ${lit.length} luces en ${zone.name}`);
    await renderView(roomDetailView(deps, zKey, isEn));
    return;
  }
  if (data.startsWith('vg:lights:')) {
    const p = Number(data.slice('vg:lights:'.length)) || 0;
    await answer();
    await renderView(lightsView(deps, p, isEn));
    return;
  }
  if (data.startsWith('vg:blinds:') && data !== 'vg:blinds:open' && data !== 'vg:blinds:close') {
    const p = Number(data.slice('vg:blinds:'.length)) || 0;
    await answer();
    await renderView(blindsView(deps, p, isEn));
    return;
  }
  if (data === 'vg:climates') {
    await answer();
    await renderView(climatesView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:cl:')) {
    const dKey = data.slice('vg:cl:'.length);
    await answer();
    await renderView(climateDetailView(deps, dKey, isEn));
    return;
  }
  if (data.startsWith('vg:clt:')) {
    const rest = data.slice('vg:clt:'.length);
    const sep = rest.lastIndexOf(':');
    const dKey = rest.slice(0, sep);
    const dir = rest.slice(sep + 1);
    const dev = findDeviceByKey(casaState(deps), dKey);
    if (!dev || dev.kind !== 'climate' || !deps.ha) {
      await answer('No disponible', true);
      return;
    }
    const step = Math.max(1, dev.caps.step ?? 1);
    const cur = dev.attrs.target ?? dev.attrs.current ?? 22;
    const min = dev.caps.minTemp ?? 10;
    const max = dev.caps.maxTemp ?? 32;
    const next = Math.max(min, Math.min(max, Math.round((cur + (dir === '+' ? step : -step)) * 10) / 10));
    const resolved = resolveAction(dev, { action: 'temperature', value: next });
    if (!resolved.ok) {
      await answer('No disponible', true);
      return;
    }
    await deps.ha.callService(resolved.domain, resolved.service, resolved.data, dev.id).catch(() => undefined);
    logAudit(deps.db, { userId: null, action: 'telegram.climate_temp', target: dev.id, details: { temperature: next, by } }, deps.clock);
    await answer(`🌡️ ${dev.name}: ${next}°C`);
    await renderView(climateDetailView(deps, dKey, isEn));
    return;
  }
  if (data.startsWith('vg:clm:')) {
    const rest = data.slice('vg:clm:'.length);
    const sep = rest.indexOf(':');
    const dKey = rest.slice(0, sep);
    const mode = rest.slice(sep + 1);
    const dev = findDeviceByKey(casaState(deps), dKey);
    if (!dev || dev.kind !== 'climate' || !deps.ha) {
      await answer('No disponible', true);
      return;
    }
    const resolved = mode === 'off' ? resolveAction(dev, { action: 'off' }) : resolveAction(dev, { action: 'mode', value: mode });
    if (!resolved.ok) {
      await answer('No disponible', true);
      return;
    }
    await deps.ha.callService(resolved.domain, resolved.service, resolved.data, dev.id).catch(() => undefined);
    logAudit(deps.db, { userId: null, action: 'telegram.climate_mode', target: dev.id, details: { mode, by } }, deps.clock);
    await answer(`${dev.name}: ${hvacModeLabel(mode, isEn)}`);
    await renderView(climateDetailView(deps, dKey, isEn));
    return;
  }
  if (data.startsWith('vg:appliances:')) {
    const p = Number(data.slice('vg:appliances:'.length)) || 0;
    await answer();
    await renderView(appliancesView(deps, p, isEn));
    return;
  }
  if (data === 'vg:security') {
    await answer();
    await renderView(securityView(deps, isEn, isAdmin));
    return;
  }
  if (data.startsWith('vg:dt:')) {
    // Format: vg:dt:<dKey>:<ctxType>:<ctxArg>  (ctxType: r=room, l=lights, a=appliances)
    const parts = data.split(':');
    const dKey = parts[2] ?? '';
    const ctxType = parts[3] ?? '';
    const ctxArg = parts[4] ?? '0';
    const dev = findDeviceByKey(casaState(deps), dKey);
    if (!dev || !deps.ha) {
      await answer('No disponible', true);
      return;
    }
    const isOn = dev.state === 'on' || dev.state === 'playing';
    const resolved = resolveAction(dev, { action: isOn ? 'off' : 'on' });
    if (!resolved.ok) {
      await answer('No disponible', true);
      return;
    }
    await deps.ha.callService(resolved.domain, resolved.service, resolved.data, dev.id).catch(() => undefined);
    logAudit(deps.db, { userId: null, action: 'telegram.device_toggle', target: dev.id, details: { to: isOn ? 'off' : 'on', by } }, deps.clock);
    await answer(`${dev.name}: ${isOn ? (isEn ? 'Off' : 'Apagado') : (isEn ? 'On' : 'Encendido')}`);
    if (ctxType === 'r') await renderView(roomDetailView(deps, ctxArg, isEn));
    else if (ctxType === 'l') await renderView(lightsView(deps, Number(ctxArg) || 0, isEn));
    else if (ctxType === 'a') await renderView(appliancesView(deps, Number(ctxArg) || 0, isEn));
    else await renderView(casaView(deps, isEn));
    return;
  }
  if (data.startsWith('vg:bl:')) {
    // Format: vg:bl:<bKey>:<o|s|c>:<ctxType>:<ctxArg>
    const parts = data.split(':');
    const bKey = parts[2] ?? '';
    const verb = parts[3] ?? '';
    const ctxType = parts[4] ?? 'b';
    const ctxArg = parts[5] ?? '0';
    const dev = findDeviceByKey(casaState(deps), bKey);
    if (!dev || dev.kind !== 'blind' || !deps.ha) {
      await answer('No disponible', true);
      return;
    }
    const action = verb === 'o' ? 'open' : verb === 'c' ? 'close' : verb === 's' ? 'stop' : null;
    if (!action) {
      await answer('No disponible', true);
      return;
    }
    const resolved = resolveAction(dev, { action });
    if (!resolved.ok) {
      await answer('No disponible', true);
      return;
    }
    await deps.ha.callService(resolved.domain, resolved.service, resolved.data, dev.id).catch(() => undefined);
    logAudit(deps.db, { userId: null, action: `telegram.blind_${action}`, target: dev.id, details: { by } }, deps.clock);
    const label =
      action === 'open' ? (isEn ? 'Opening' : 'Subiendo') : action === 'close' ? (isEn ? 'Closing' : 'Bajando') : (isEn ? 'Stopped' : 'Parada');
    await answer(`${dev.name}: ${label}`);
    if (ctxType === 'r') await renderView(roomDetailView(deps, ctxArg, isEn));
    else await renderView(blindsView(deps, Number(ctxArg) || 0, isEn));
    return;
  }
  if (data === 'vg:lights_off' || data === 'vg:lights_off:l') {
    if (!deps.ha) {
      await answer('Home Assistant no disponible', true);
      return;
    }
    const lit = Object.values(casaState(deps).devices).filter((d) => d.kind === 'light' && d.state === 'on');
    await Promise.all(lit.map((d) => deps.ha!.callService(d.id.split('.')[0], 'turn_off', {}, d.id).catch(() => undefined)));
    logAudit(deps.db, { userId: null, action: 'telegram.lights_off', target: 'casa', details: { count: lit.length, by } }, deps.clock);
    await answer(isEn ? `Turned off ${lit.length} lights` : `Apagadas ${lit.length} luces`);
    await renderView(data === 'vg:lights_off:l' ? lightsView(deps, 0, isEn) : casaView(deps, isEn));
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
    const key = data.slice('vg:scene:'.length);
    const dev = findDeviceByKey(casaState(deps), key);
    if (!dev || dev.kind !== 'scene' || !deps.ha) {
      await answer('No disponible', true);
      return;
    }
    await deps.ha.callService('scene', 'turn_on', {}, dev.id).catch(() => undefined);
    logAudit(deps.db, { userId: null, action: 'telegram.scene', target: dev.id, details: { by } }, deps.clock);
    await answer(isEn ? `Scene "${dev.name}" activated` : `Escena «${dev.name}» activada`);
    return;
  }
  if (data.startsWith('vg:garage_ask:')) {
    const key = data.slice('vg:garage_ask:'.length);
    const dev = findDeviceByKey(casaState(deps), key);
    if (!dev || dev.kind !== 'garage') {
      await answer('Dispositivo no encontrado', true);
      return;
    }
    await answer();
    await renderView({
      html: `🚗 <b>${esc(dev.name)}</b>\n${isEn ? 'Confirm action on garage?' : '¿Confirmas accionar el garaje?'}`,
      keyboard: [
        [
          { text: isEn ? '✅ Confirm' : '✅ Confirmar', callback_data: `vg:garage_go:${shortKey(dev.id)}` },
          { text: isEn ? '↩️ Cancel' : '↩️ Cancelar', callback_data: 'vg:casa' },
        ],
      ],
    });
    return;
  }
  if (data.startsWith('vg:garage_go:')) {
    const key = data.slice('vg:garage_go:'.length);
    const dev = findDeviceByKey(casaState(deps), key);
    if (!dev || dev.kind !== 'garage' || !deps.ha) {
      await answer('No disponible', true);
      return;
    }
    const svc = dev.state === 'closed' || dev.state === 'closing' ? 'open_cover' : 'close_cover';
    await deps.ha.callService(dev.id.split('.')[0], svc, {}, dev.id).catch(() => undefined);
    logAudit(deps.db, { userId: null, action: 'telegram.garage', target: dev.id, details: { service: svc, by } }, deps.clock);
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
      const rawText = parsed.map((l) => l.text).join('\n').trim();
      const text = rawText
        .replace(/(Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)\S+/gi, '$1***')
        .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***')
        .replace(/(https?:\/\/)([^:@\s/]+:[^@\s/]+)@/gi, '$1***@')
        .replace(/([?&](?:api_?key|token|secret|password|passwd|auth)=)([^&\s]+)/gi, '$1***')
        .replace(/([A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|AUTH)[A-Z0-9_]*\s*[=:]\s*)(\S+)/gi, '$1***');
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
