import type { AutomationRule } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { buildCatalog, type Device, type Kind } from '../casa/catalog.js';
import { loadOverrides } from '../casa/overrides.js';
import { listConnections } from '../connections/store.js';
import { getNotificationSettings } from '../notifications/store.js';
import { listRules } from './store.js';
import { resolveAction } from '../casa/actions.js';
import { casaInput, FALLEN_CONTAINER } from './support.js';
import { t } from '../i18n/index.js';

/** What the AI knows about the app when creating a rule, and what actually exists to check its answer. */
export interface AiContext {
  text: string;
  devices: Map<string, Device>;
  containers: Set<string>;
  mounts: Set<string>;
  /** Cleanuparr connected (without it its triggers are not valid). */
  cleanuparr: boolean;
}

const MAX_DEVICES = 120;
const plain = (t: string) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const STOP = new Set(['cuando', 'avisa', 'avisame', 'avisanos', 'casa', 'que', 'del', 'las', 'los', 'una', 'uno', 'para', 'con', 'por', 'este', 'esta', 'mensaje', 'telegram', 'notifica', 'notificacion', 'crea', 'regla', 'haya', 'algo', 'cada', 'pasa', 'pase']);

/** Words that point to a type of device (to give the AI the relevant ones). */
const KIND_WORDS: [RegExp, Kind][] = [
  [/luz|luces|lampara|bombilla|foco/, 'light'],
  [/persiana|toldo|estor/, 'blind'],
  [/garaje|porton/, 'garage'],
  [/clima|calefacc|aire|termostato|temperatura|frio|calor/, 'climate'],
  [/tele|television|musica|altavoz|reproductor/, 'media'],
  [/enchufe|termo|depuradora|aparato|interruptor/, 'appliance'],
  [/escena|modo/, 'scene'],
  [/camara/, 'camera'],
  [/puerta|ventana|movimiento|sensor|humo|agua|fuga|presencia|bateria/, 'sensor'],
];
const CONTROLLABLE: Kind[] = ['light', 'blind', 'garage', 'climate', 'appliance', 'scene', 'media'];

/** Relevant devices: the ones named, those in the named zones and those of the named type. */
function relevantDevices(prompt: string, devices: Device[], zoneName: (id: string | null) => string): Device[] {
  const p = plain(prompt);
  const words = p.split(/[^a-z0-9_.]+/).filter((w) => w.length >= 3 && !STOP.has(w));
  const kinds = new Set(KIND_WORDS.filter(([re]) => re.test(p)).map(([, k]) => k));
  const score = (d: Device) => {
    const name = plain(d.name);
    const zone = plain(zoneName(d.zone));
    let s = 0;
    if (p.includes(d.id.toLowerCase())) s += 10;
    for (const w of words) {
      if (name.includes(w)) s += 3;
      if (zone.includes(w)) s += 2;
    }
    if (kinds.has(d.kind)) s += 2;
    return s;
  };
  const scored = devices.map((d) => ({ d, s: score(d) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  const picked = scored.slice(0, MAX_DEVICES).map((x) => x.d);
  if (picked.length >= 15) return picked;
  // Few matches: completed with what can be controlled and the security sensors.
  const rest = devices.filter((d) => !picked.includes(d) && (CONTROLLABLE.includes(d.kind) || ['door', 'window', 'motion', 'garage_door', 'opening', 'moisture', 'smoke'].includes(d.attrs.deviceClass ?? '')));
  return [...picked, ...rest].slice(0, MAX_DEVICES);
}

export async function buildAiContext(deps: AppDeps, prompt: string): Promise<AiContext> {
  const lines: string[] = [];
  const devices = new Map<string, Device>();

  if (deps.ha && deps.ha.status() !== 'unset') {
    try {
      const cat = buildCatalog(deps.ha.snapshot(), loadOverrides(deps.db), deps.ha.status());
      for (const d of Object.values(cat.devices)) devices.set(d.id, d);
      const zones = new Map(cat.floors.flatMap((f) => f.zones.map((z) => [z.id, z.name] as const)));
      const zoneName = (id: string | null) => (id ? (zones.get(id) ?? '') : '');
      lines.push('Floors and zones of the house:');
      for (const f of cat.floors) {
        const zs = f.zones.filter((z) => z.devices.length).map((z) => z.name);
        if (zs.length) lines.push(`- ${f.name}${f.outdoor ? ' (outdoor)' : ''}: ${zs.join(', ')}`);
      }
      lines.push('', 'People (presence):');
      lines.push(...(cat.people.length ? cat.people.map((p) => `- ${p.name}: ${p.home === true ? 'home' : p.home === false ? 'away' : 'unknown'}`) : ['(none)']));
      const rel = relevantDevices(prompt, [...devices.values()], zoneName);
      lines.push('', `Relevant Home Assistant devices (${rel.length} of ${devices.size}; use only these ids):`);
      for (const d of rel) {
        const extra = [d.attrs.deviceClass ? `class: ${d.attrs.deviceClass}` : '', zoneName(d.zone) ? `zone: ${zoneName(d.zone)}` : '',
          ...(d.kind === 'climate' ? [['modes', d.caps.hvacModes], ['fan', d.caps.fanModes], ['swing', d.caps.swingModes], ['presets', d.caps.presetModes]].map(([n, l]) => ((l as string[] | undefined)?.length ? `${n}: ${(l as string[]).join('/')}` : '')) : []),
        ].filter(Boolean).join(', ');
        lines.push(`- ${d.id}: "${d.name}" (type: ${d.kind}, state: ${d.state}${extra ? `, ${extra}` : ''})`);
      }
    } catch {
      lines.push('Home Assistant: not available right now.');
    }
  } else {
    lines.push('Home Assistant: not connected (no home devices).');
  }

  const mounts = new Set<string>();
  const srv = deps.monitor?.latest();
  if (srv?.glances?.available) {
    const fs = srv.glances.snapshot.fs ?? [];
    for (const f of fs) mounts.add(f.mount);
    lines.push('', 'Disks (mount point and usage):', ...(fs.length ? fs.map((f) => `- ${f.mount}: ${f.percent}%`) : ['(none)']));
  }

  const containers = new Set<string>();
  if (deps.docker) {
    const list = await deps.docker.listContainers().catch(() => []);
    for (const c of list) containers.add(c.Names?.[0]?.replace(/^\//, '') ?? c.Id.slice(0, 12));
    const states = new Map(list.map((c) => [c.Names?.[0]?.replace(/^\//, '') ?? c.Id.slice(0, 12), c.State]));
    lines.push('', 'Docker containers:', ...(containers.size ? [...containers].slice(0, 80).map((n) => `- ${n} (${states.get(n) ?? '?'})`) : ['(none)']));
  }

  const media = listConnections(deps.db, deps.config.secretKey)
    .filter((c) => ['radarr', 'sonarr', 'jellyfin', 'plex', 'seerr', 'transmission', 'cleanuparr'].includes(c.service) && c.url)
    .map((c) => c.service);
  lines.push('', `Connected media services: ${media.length ? media.join(', ') : '(none)'}`);

  const n = getNotificationSettings(deps.db, deps.config.secretKey);
  lines.push(`Notification channels: Telegram: ${n.telegram.enabled && n.telegram.botToken ? 'on' : 'off'}; ntfy: ${n.ntfy.enabled ? 'on' : 'off'}.`);

  const rules = listRules(deps.db);
  lines.push('', 'Existing rules (do not duplicate them):', ...(rules.length ? rules.slice(0, 30).map((r) => `- ${r.name} (${r.enabled ? 'enabled' : 'disabled'}): ${r.triggers.map((tr) => `${tr.domain}/${tr.event}${tr.entityId ? ` ${tr.entityId}` : ''}`).join(' or ')}`) : ['(none)']));

  return { text: lines.join('\n'), devices, containers, mounts, cleanuparr: media.includes('cleanuparr') };
}

/** Rule references that do not exist in this installation (devices, containers, disks) and actions the device does not support. */
export function referenceProblems(rule: AutomationRule, ctx: AiContext): string[] {
  const out: string[] = [];
  const dev = (id?: string) => {
    if (id && !ctx.devices.has(id)) out.push(t('ai.ref.deviceMissing', { id }));
  };
  const cont = (name?: string) => {
    if (name && name !== FALLEN_CONTAINER && ctx.containers.size && !ctx.containers.has(name)) out.push(t('ai.ref.containerMissing', { name }));
  };
  for (const trg of rule.triggers) {
    dev(trg.entityId);
    cont(trg.containerName);
    if (trg.mount && ctx.mounts.size && !ctx.mounts.has(trg.mount)) out.push(t('ai.ref.diskMissing', { mount: trg.mount }));
  }
  for (const c of rule.conditions) if (c.type === 'device_state') dev(c.target);
  for (const a of rule.actions) {
    if (a.casa && a.casa.action !== 'lights_off') {
      dev(a.casa.entityId);
      const d = ctx.devices.get(a.casa.entityId);
      if (d) {
        const r = resolveAction(d, casaInput(d, a.casa));
        if (!r.ok) out.push(t('ai.ref.unsupported', { name: d.name, action: a.casa.action, withValue: a.casa.value !== undefined ? t('ai.ref.withValue', { value: String(a.casa.value) }) : '' }));
      }
    }
    cont(a.docker?.containerName);
    // Notification photo and buttons: the camera and each button's devices must exist and support the action.
    const n = a.telegram ?? a.ntfy ?? a.alert;
    if (n?.camera?.trim()) dev(n.camera.trim());
    for (const b of n?.buttons ?? []) {
      for (const h of [b.do, b.then?.do]) {
        if (!h || h.kind !== 'casa' || h.action === 'lights_off') continue;
        dev(h.entityId);
        const d = ctx.devices.get(h.entityId);
        if (d && !resolveAction(d, casaInput(d, h)).ok) out.push(t('ai.ref.unsupportedButton', { name: d.name, action: h.action, label: b.label }));
      }
    }
  }
  return out;
}

/** Does the rule actually move things? (it is saved disabled so the user reviews it first). */
export function hasPhysicalActions(rule: Pick<AutomationRule, 'actions'>): boolean {
  return rule.actions.some((a) => a.type === 'casa_action' || a.type.startsWith('docker_') || a.type === 'media_pause_torrents');
}
