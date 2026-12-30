import type { CasaAction, RuleAction } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { logAudit } from '../audit/log.js';
import { resolveAction } from '../casa/actions.js';
import type { buildCatalog, Device } from '../casa/catalog.js';
import { setOnvifCamerasMotionAlerts } from '../casa/onvif-store.js';
import { casaState } from '../casa/service.js';
import { runAction } from '../server/docker/actions.js';
import { getWolDevice, sendWakeOnLan } from '../server/network/wol.js';
import { isBlockedAfterDns, isBlockedMonitorUrl } from '../server/uptime/monitor.js';
import { getNotificationSettings } from '../notifications/store.js';
import { sendTelegramDirect } from '../notifications/telegram.js';
import { casaInput, FALLEN_CONTAINER } from './support.js';
import { t } from '../i18n/index.js';
import { prepareAlertExtras, sendNtfyRich, sendTelegramRich } from '../botones/send.js';

export interface ActionContext {
  ruleId: string;
  ruleName: string;
  /** Variables {{x}} already computed for the message. */
  vars: Record<string, string>;
  /** Id of the alert this action generates (alert-type actions only): it carries its photo and buttons. */
  alertId?: string;
  /** The Media title that fired the rule (only its poster, which may carry a key: it never goes into a message). */
  media?: { poster?: string };
  /** For "Test": receives the reason (never the URL) when the message goes out without the requested image. */
  report?: (nota: string) => void;
  casa: ReturnType<typeof buildCatalog> | null;
}

/** ntfy priorities by name → number (1 min … 5 urgent). */
const NTFY_PRIORITY = { min: 1, low: 2, default: 3, high: 4, urgent: 5 } as const;

const escapeHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Substitutes {{var}}; with `html` it escapes the values (Telegram rejects the message if they contain < or &). */
export function interpolate(text: string, vars: Record<string, string>, html = false): string {
  const byName = new Map(Object.entries(vars).map(([k, v]) => [k.toLowerCase(), v]));
  return text.replace(/\{\{([^{}]+)\}\}/g, (m, k: string) => {
    const v = byName.get(k.toLowerCase());
    return v === undefined ? m : html ? escapeHtml(v) : v;
  });
}

export type CasaResult = { ok: true; dev?: Device } | { ok: false; reason: string };

/**
 * Performs a device action from the panel's closed list (resolveAction); the rule or button is already the confirmation,
 * so the garage asks for nothing more. If Home Assistant fails, it throws; other problems come back with their reason in Spanish.
 */
export async function runCasaAction(deps: AppDeps, casa: CasaAction, ctx: Pick<ActionContext, 'casa'>, audit: (target: string, details: Record<string, unknown>) => void): Promise<CasaResult> {
  if (!deps.ha && !deps.mqtt?.hasDevices()) return { ok: false, reason: t('rules.action.haNotConnected') };
  if (casa.action === 'lights_off') {
    const lights = Object.values(ctx.casa?.devices ?? {}).filter((d) => d.kind === 'light' && d.state === 'on');
    audit('casa:lights', { action: 'lights_off', count: lights.length });
    await Promise.all(
      lights.map((d) =>
        d.id.startsWith('mqtt:') && deps.mqtt
          ? deps.mqtt.executeAction(d.id, { action: 'off' }).catch(() => undefined)
          : deps.ha?.callService(d.id.split('.')[0], 'turn_off', {}, d.id).catch(() => undefined),
      ),
    );
    return { ok: true };
  }
  const dev = ctx.casa?.devices[casa.entityId];
  if (!dev) return { ok: false, reason: t('rules.action.deviceGone') };
  const call = casaCall(ctx, casa.entityId, casa);
  if (!call) return { ok: false, reason: t('rules.action.unsupportedAction', { name: dev.name }) };
  if (call.dev.id.startsWith('mqtt:')) {
    if (!deps.mqtt) return { ok: false, reason: t('rules.action.haNotConnected') };
    audit(`casa:${call.dev.id}`, { action: casa.action, ...(casa.value !== undefined ? { value: casa.value } : {}) });
    const exec = await deps.mqtt.executeAction(call.dev.id, casaInput(call.dev, casa));
    return exec.ok ? { ok: true, dev: call.dev } : { ok: false, reason: exec.error };
  }
  if (!deps.ha) return { ok: false, reason: t('rules.action.haNotConnected') };
  const extra = casa.action === 'mode' && casa.temperature !== undefined ? resolveAction(call.dev, { action: 'temperature', value: casa.temperature, confirm: true }) : null;
  if (extra && !extra.ok) return { ok: false, reason: t('rules.action.unsupportedTemperature', { name: dev.name }) }; // if the temperature is not valid, not even the mode is touched
  audit(`casa:${call.dev.id}`, { action: casa.action, ...(casa.value !== undefined ? { value: casa.value } : {}) });
  await deps.ha.callService(call.domain, call.service, call.data, call.dev.id);
  // "Set the AC to Cool at 24 °C": after the mode, the temperature (validated against the device's limits).
  if (extra?.ok) await deps.ha.callService(extra.domain, extra.service, extra.data, call.dev.id);
  return { ok: true, dev: call.dev };
}

/** Home action → the same closed list the panel uses (resolveAction). The rule is already the confirmation. */
function casaCall(ctx: Pick<ActionContext, 'casa'>, entityId: string, casa: CasaAction) {
  const dev = ctx.casa?.devices[entityId];
  if (!dev) return null;
  const r = resolveAction(dev, casaInput(dev, casa));
  return r.ok ? { dev, ...r } : null;
}

/** Runs a rule action. Returns false if it could not be done (it stays in the log). */
export async function runRuleAction(deps: AppDeps, action: RuleAction, ctx: ActionContext): Promise<boolean> {
  const audit = (target: string, details: Record<string, unknown>) =>
    logAudit(deps.db, { userId: null, action: 'rule.action', target, details: { rule: ctx.ruleId, ...details } }, deps.clock);

  switch (action.type) {
    case 'telegram': {
      const n = getNotificationSettings(deps.db, deps.config.secretKey);
      const token = n.telegram?.botToken?.trim();
      // Alerts chat (the normal one) or the Home one; if the Home one is not set in Settings, it goes to the normal one.
      const chatId = action.telegram?.chatId?.trim() || (action.telegram?.target === 'casa' ? n.telegram?.casaChatId?.trim() : '') || n.telegram?.chatId?.trim();
      if (!token || !chatId || !action.telegram) return false;
      const html = interpolate(action.telegram.message, ctx.vars, true);
      if (action.telegram.camera?.trim() || action.telegram.poster || action.telegram.buttons?.length) return sendTelegramRich(deps, action.telegram, ctx, token, chatId, html);
      const r = await sendTelegramDirect(token, chatId, html, deps.notificationsFetch, { silent: action.telegram.silent });
      return r.ok;
    }
    case 'ntfy': {
      const n = getNotificationSettings(deps.db, deps.config.secretKey).ntfy;
      const topic = (action.ntfy?.target === 'casa' ? n?.casaTopic?.trim() : '') || n?.topic?.trim();
      if (!action.ntfy || !n?.url || !topic) return false;
      if (action.ntfy.camera?.trim() || action.ntfy.poster || action.ntfy.buttons?.length) return sendNtfyRich(deps, action.ntfy, ctx, topic);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const tok = n.token?.trim();
      if (tok) headers.Authorization = tok.startsWith('Basic ') || tok.startsWith('Bearer ') ? tok : `Bearer ${tok}`;
      const res = await (deps.notificationsFetch ?? fetch)(n.url.replace(/\/+$/, ''), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          topic,
          ...(action.ntfy.title ? { title: interpolate(action.ntfy.title, ctx.vars) } : {}),
          message: interpolate(action.ntfy.message, ctx.vars),
          priority: NTFY_PRIORITY[action.ntfy.priority ?? 'default'],
          ...(action.ntfy.tags?.length ? { tags: action.ntfy.tags.map((tag) => interpolate(tag, ctx.vars).trim()).filter(Boolean).slice(0, 5) } : {}),
          ...(action.ntfy.click?.trim() ? { click: interpolate(action.ntfy.click, ctx.vars).trim() } : {}),
          ...(action.ntfy.icon?.trim() ? { icon: action.ntfy.icon.trim() } : {}),
          ...(action.ntfy.markdown ? { markdown: true } : {}),
        }),
      }).catch(() => null);
      return !!res?.ok;
    }
    case 'casa_action': {
      if (!action.casa) return false;
      return (await runCasaAction(deps, action.casa, ctx, audit)).ok;
    }
    case 'camera_motion': {
      const cfg = action.cameraMotion;
      if (!cfg) return false;
      if (cfg.scope === 'camera' && !cfg.cameraId?.trim()) return false;
      const now = (deps.clock ?? Date.now)();
      const res = setOnvifCamerasMotionAlerts(
        deps.db,
        { scope: cfg.scope, cameraId: cfg.cameraId?.trim(), enabled: cfg.enabled },
        now,
      );
      audit(`casa:cameras:${cfg.scope}`, {
        action: cfg.enabled ? 'motion_alerts_on' : 'motion_alerts_off',
        scope: cfg.scope,
        ...(cfg.cameraId ? { cameraId: cfg.cameraId } : {}),
        matched: res.matched,
        changed: res.changed,
      });
      if (res.changed > 0 && deps.hub?.hasSubscribers('casa.state')) {
        deps.hub.publish('casa.state', casaState(deps));
      }
      return res.matched > 0;
    }
    case 'docker_restart':
    case 'docker_start':
    case 'docker_stop': {
      if (!deps.docker) return false;
      const wanted = action.docker?.containerName?.trim();
      const name = !wanted || wanted === FALLEN_CONTAINER ? ctx.vars.container : wanted;
      if (!name) return false;
      const verb = action.type === 'docker_restart' ? 'restart' : action.type === 'docker_start' ? 'start' : 'stop';
      // Same protections as the panel: neither Vigiarr nor internal containers, respects operations in progress, leaves an audit entry.
      await runAction({ ...deps, docker: deps.docker }, null, name, verb);
      return true;
    }
    case 'media_pause_torrents':
    case 'media_resume_torrents': {
      if (!deps.mediaService) return false;
      const latest = deps.monitor?.latest();
      const knownMounts = latest?.glances.available ? latest.glances.snapshot.fs.map((f) => f.mount) : undefined;
      const mount = ctx.vars.mount || undefined;
      await deps.mediaService.toggleAllDownloads(action.type === 'media_pause_torrents', mount ? { mount, knownMounts } : undefined);
      audit('media:downloads', { action: action.type, ...(mount ? { mount } : {}) });
      return true;
    }
    case 'cleanup_run':
      // Cleanuparr offers no command to clean from outside: it is never pretended that it was done.
      throw new Error(t('rules.action.cleanupGone'));
    case 'delay': {
      const sec = action.seconds;
      if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 1 || sec > 3600) return false;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, sec * 1000);
        timer.unref?.();
      });
      return true;
    }
    case 'webhook': {
      const rawUrl = action.url?.trim();
      if (!rawUrl) return false;
      const targetUrl = interpolate(rawUrl, ctx.vars).trim();
      const blocked = deps.notificationsFetch
        ? isBlockedMonitorUrl(targetUrl)
        : await isBlockedAfterDns(targetUrl);
      if (blocked) {
        audit('webhook:blocked', { error: blocked });
        throw new Error(blocked);
      }
      const method = action.method ?? 'POST';
      const bodyStr = method !== 'GET' && action.body !== undefined ? interpolate(action.body, ctx.vars) : undefined;
      const headers: Record<string, string> = { 'User-Agent': 'Vigiarr-Webhook/1.0' };
      if (bodyStr !== undefined) {
        const trimmed = bodyStr.trim();
        headers['Content-Type'] =
          (trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))
            ? 'application/json'
            : 'text/plain; charset=utf-8';
      }
      const host = (() => {
        try { return new URL(targetUrl).host; } catch { return 'invalid'; }
      })();
      const res = await (deps.notificationsFetch ?? fetch)(targetUrl, {
        method,
        redirect: 'manual',
        headers,
        ...(bodyStr !== undefined ? { body: bodyStr } : {}),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      audit(`webhook:${host}`, { method, status: res?.status ?? null, ok: Boolean(res?.ok) });
      return Boolean(res?.ok);
    }
    case 'wol_wake': {
      const devId = action.deviceId?.trim();
      if (!devId) return false;
      const dev = getWolDevice(deps.db, devId);
      if (!dev) return false;
      await sendWakeOnLan(dev.mac, dev.broadcastIp || '255.255.255.255', dev.port || 9);
      audit(`wol:${dev.id}`, { name: dev.name, mac: dev.mac });
      return true;
    }
    case 'alert': {
      // The evaluator draws the alert; here its photo and buttons (if any) are stored.
      if (ctx.alertId && action.alert && (action.alert.camera?.trim() || action.alert.poster || action.alert.buttons?.length)) await prepareAlertExtras(deps, action.alert, ctx, ctx.alertId);
      return false;
    }
    default:
      return false;
  }
}
