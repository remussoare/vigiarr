import { eq } from 'drizzle-orm';
import type { ButtonDo, RuleAction } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { logAudit } from '../audit/log.js';
import { notificationButtons } from '../db/schema.js';
import { interpolate } from '../rules/actions.js';
import { startActivityRun } from '../server/activity/store.js';
import { getNotificationSettings } from '../notifications/store.js';
import { publishNtfy, ntfyButtonUrl } from './ntfy.js';
import { fetchPoster, savePhoto, takePhoto, type Photo } from './photo.js';
import { authorizedChats, sendRich } from './telegram.js';
import { cancelGroup, DEFAULT_TTL_MINUTES, registerGroup, type ButtonMeta, type ButtonRow, type Link } from './store.js';
import { ensurePolling } from './service.js';
import { t as tr } from '../i18n/index.js';

interface Ctx { ruleId: string; ruleName: string; vars: Record<string, string>; media?: { poster?: string }; /** Para «Probar»: recibe el motivo (sin URL) si no hay imagen. */ report?: (nota: string) => void }
type Extras = { camera?: string; poster?: boolean; buttons?: NonNullable<NonNullable<RuleAction['telegram']>['buttons']>; buttonTtlMinutes?: number };

const NTFY_PRIORITY = { min: 1, low: 2, default: 3, high: 4, urgent: 5 } as const;

/**
 * The action's buttons with their texts filled in ({{variables}}): those that do something (single use) and the links.
 * An empty link uses Vigiarr's public address; without it, or if it is not http(s), it is omitted.
 */
function buttonsOf(deps: AppDeps, x: Extras, ctx: Ctx) {
  const callbacks: Array<{ label: string; do: Exclude<ButtonDo, { kind: 'link' }>; then?: { label: string; do: ButtonDo } }> = [];
  const links: Link[] = [];
  for (const b of x.buttons ?? []) {
    const label = interpolate(b.label, ctx.vars).trim();
    if (!label) continue;
    if (b.do.kind === 'link') {
      // Empty on purpose = Vigiarr's address; if the variable ({{enlace}}) ends up empty, the button is omitted.
      const url = b.do.url.trim() ? interpolate(b.do.url, ctx.vars).trim() : deps.config.publicUrl || '';
      if (/^https?:\/\/\S+$/i.test(url)) links.push({ label, url });
    } else {
      callbacks.push({ label, do: b.do, ...(b.then ? { then: { label: interpolate(b.then.label, ctx.vars).trim(), do: b.then.do } } : {}) });
    }
  }
  return { callbacks, links };
}

const audit = (deps: AppDeps, ctx: Ctx, action: string, details: Record<string, unknown>) =>
  logAudit(deps.db, { userId: null, action, target: `rule:${ctx.ruleId}`, details }, deps.clock);

/**
 * The message image: the poster of the title that triggered the rule (downloaded here, its URL may carry a key and never leaves
 * this module) or the camera photo. If there is none or it fails, the message goes out without an image and the audit log says why (without the URL).
 */
export async function imageOf(deps: AppDeps, a: Pick<Extras, 'camera' | 'poster'>, ctx: Ctx): Promise<Photo | null> {
  if (!a.poster) return takePhoto(deps, a.camera);
  if (!ctx.media?.poster?.trim()) {
    audit(deps, ctx, 'rule.poster_skipped', { motivo: tr('buttons.skippedNoPoster') });
    ctx.report?.(tr('buttons.triggerNoPoster'));
    return null;
  }
  const r = await fetchPoster(deps, ctx.media.poster);
  if (r.ok) return r.photo;
  audit(deps, ctx, 'rule.poster_skipped', { motivo: tr('buttons.skippedWith', { reason: r.reason }) });
  ctx.report?.(r.reason);
  return null;
}

/** Sending with buttons or a photo is recorded in Activity: "Telegram con 2 botones · regla …". */
function logSent(deps: AppDeps, ctx: Ctx, canal: string, n: number, photo: boolean) {
  const parts = [photo ? tr('buttons.sent.photo') : '', n ? tr('buttons.count.buttons', { count: n }) : ''].filter(Boolean);
  const con = parts.length === 2 ? tr('buttons.sent.and', { a: parts[0], b: parts[1] }) : parts[0] ?? '';
  const sub = con ? tr('buttons.sent.with', { channel: canal, what: con, rule: ctx.ruleName }) : tr('buttons.sent.plain', { channel: canal, rule: ctx.ruleName });
  startActivityRun(deps, { kind: 'casa', target: `boton:${ctx.ruleId}`, userId: null, by: null, details: { title: ctx.ruleName, sub, icon: 'send' } }).done();
}

/** Telegram with an image (camera or poster) and/or buttons: registers the buttons before sending (the id goes in the callback) and activates them once sent. */
export async function sendTelegramRich(deps: AppDeps, a: NonNullable<RuleAction['telegram']>, ctx: Ctx, token: string, chatId: string, html: string): Promise<boolean> {
  const now = (deps.clock ?? Date.now)();
  const { callbacks, links } = buttonsOf(deps, a, ctx);
  let buttons = callbacks;
  if (buttons.length && !authorizedChats(deps).has(chatId)) {
    audit(deps, ctx, 'rule.buttons_skipped', { canal: 'telegram', motivo: tr('buttons.chatNotListed') });
    buttons = [];
  }
  const rows: ButtonRow[] = buttons.length
    ? registerGroup(deps.db, now, { ruleId: ctx.ruleId, ruleName: ctx.ruleName, channel: 'telegram', chatId, ttlMinutes: a.buttonTtlMinutes ?? DEFAULT_TTL_MINUTES, meta: { text: html, log: [], links } }, buttons)
    : [];
  const photo = await imageOf(deps, a, ctx);
  const r = await sendRich(deps, { token, chatId, html, photo, silent: a.silent, buttons: rows, links });
  if (!r.ok) {
    if (rows.length) cancelGroup(deps.db, rows[0].groupId);
    return false;
  }
  if (rows.length) {
    deps.db.update(notificationButtons).set({ messageId: r.messageId ?? null, meta: { text: html, log: [], links, hasPhoto: r.hasPhoto } satisfies ButtonMeta }).where(eq(notificationButtons.groupId, rows[0].groupId)).run();
    ensurePolling(deps);
  }
  if (rows.length || r.hasPhoto) logSent(deps, ctx, 'Telegram', rows.length + links.length, r.hasPhoto);
  return true;
}

/** ntfy with a photo and/or buttons. Without a public address the buttons cannot call Vigiarr: it is sent without them and that is noted. */
export async function sendNtfyRich(deps: AppDeps, a: NonNullable<RuleAction['ntfy']>, ctx: Ctx, topic: string): Promise<boolean> {
  const n = getNotificationSettings(deps.db, deps.config.secretKey).ntfy;
  if (!n?.url) return false;
  const now = (deps.clock ?? Date.now)();
  const { callbacks, links } = buttonsOf(deps, a, ctx);
  let buttons = callbacks;
  if (buttons.length && !deps.config.publicUrl) {
    audit(deps, ctx, 'rule.buttons_skipped', { canal: 'ntfy', motivo: tr('buttons.noPublicUrl') });
    console.warn(`Regla «${ctx.ruleName}»: ntfy sin botones porque falta VIGIARR_PUBLIC_URL.`);
    buttons = [];
  }
  const title = a.title ? interpolate(a.title, ctx.vars) : ctx.ruleName;
  const message = interpolate(a.message, ctx.vars);
  const tags = a.tags?.map((t) => interpolate(t, ctx.vars).trim()).filter(Boolean).slice(0, 5);
  const priority = NTFY_PRIORITY[a.priority ?? 'default'];
  const rows = buttons.length
    ? registerGroup(deps.db, now, { ruleId: ctx.ruleId, ruleName: ctx.ruleName, channel: 'ntfy', topic, ttlMinutes: a.buttonTtlMinutes ?? DEFAULT_TTL_MINUTES, meta: { text: message, title, log: [], ntfy: { priority, tags, icon: a.icon?.trim() || undefined } } }, buttons)
    : [];
  const photo = await imageOf(deps, a, ctx);
  const r = await publishNtfy(deps, {
    url: n.url,
    token: n.token,
    topic,
    title: a.title ? title : undefined,
    message,
    priority,
    tags,
    click: a.click?.trim() ? interpolate(a.click, ctx.vars).trim() : undefined,
    icon: a.icon?.trim() || undefined,
    markdown: a.markdown,
    photo,
    buttons: [...rows.map((b) => ({ label: b.label, url: ntfyButtonUrl(deps, b.id) })), ...links.map((l) => ({ ...l, view: true }))],
  });
  if (!r.ok) {
    if (rows.length) cancelGroup(deps.db, rows[0].groupId);
    return false;
  }
  if (rows.length || r.photo) logSent(deps, ctx, 'ntfy', rows.length + links.length, r.photo);
  return true;
}

/** Alert in Vigiarr with a photo and/or buttons: the photo goes to disk and the buttons to the table; the evaluator reads them when rendering the alert. */
export async function prepareAlertExtras(deps: AppDeps, a: NonNullable<RuleAction['alert']>, ctx: Ctx, alertId: string): Promise<void> {
  const now = (deps.clock ?? Date.now)();
  const photo = await imageOf(deps, a, ctx);
  if (photo) {
    try {
      const meta = a.poster
        ? ({ kind: 'poster' } as const)
        : a.camera?.trim()
          ? ({ kind: 'camera', cameraId: a.camera.trim() } as const)
          : undefined;
      savePhoto(deps, alertId, photo, meta);
    } catch (e) {
      console.error('Foto del aviso:', (e as Error).message);
    }
  }
  const { callbacks: buttons, links } = buttonsOf(deps, a, ctx);
  const base = { ruleId: ctx.ruleId, ruleName: ctx.ruleName, channel: 'alert' as const, alertId, ttlMinutes: a.buttonTtlMinutes ?? DEFAULT_TTL_MINUTES, meta: { text: '', log: [], links } };
  if (buttons.length) registerGroup(deps.db, now, base, buttons);
  // Links only: a separate row (state "link") that stores the alert's links; it is neither pressed nor expires.
  else if (links.length) {
    const [row] = registerGroup(deps.db, now, base, [{ label: '', do: { kind: 'dismiss' } }]);
    deps.db.update(notificationButtons).set({ state: 'link', cleaned: 1 }).where(eq(notificationButtons.id, row.id)).run();
  }
  if (buttons.length || links.length || photo) logSent(deps, ctx, tr('buttons.press.channel.alert'), buttons.length + links.length, !!photo);
}
