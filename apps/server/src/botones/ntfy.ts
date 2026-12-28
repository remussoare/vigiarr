import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app.js';
import { getNotificationSettings } from '../notifications/store.js';
import type { Photo } from './photo.js';
import { pressButton, outcomeText } from './press.js';
import { buttonToken, getButton, metaOf, validToken, type ButtonRow } from './store.js';

export interface NtfyMessage {
  url: string;
  token?: string;
  topic: string;
  title?: string;
  message: string;
  /** 1 (minimum) … 5 (urgent). */
  priority?: number;
  tags?: string[];
  click?: string;
  icon?: string;
  markdown?: boolean;
  photo?: Photo | null;
  /** `view`: opens a link; otherwise it calls Vigiarr (POST) and dismisses the notification. */
  buttons?: { label: string; url: string; view?: boolean }[];
}

/** HTTP headers only allow Latin-1: the rest (emojis, unusual accents) is encoded as ntfy expects (RFC 2047). */
const hdr = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`);

/** `X-Actions`: "http, label, url, method=POST, clear=true; …". Quotes and separators in the label are stripped. */
const actionsHeader = (buttons: NonNullable<NtfyMessage['buttons']>) =>
  buttons.map((b) => `${b.view ? 'view' : 'http'}, '${b.label.replace(/['";]/g, ' ').replace(/\s+/g, ' ').trim()}', ${b.url}${b.view ? '' : ', method=POST, clear=true'}`).join('; ');

/**
 * Publishes to ntfy. With a photo it goes as an attachment (the body is the image and the text travels in X-Message);
 * without one, as JSON, with the buttons as `http` actions.
 */
export async function publishNtfy(deps: Pick<AppDeps, 'notificationsFetch'>, m: NtfyMessage): Promise<{ ok: boolean; photo: boolean }> {
  const f = deps.notificationsFetch ?? fetch;
  const base = m.url.replace(/\/+$/, '');
  const auth = m.token?.trim();
  const authorization = auth ? (auth.startsWith('Basic ') || auth.startsWith('Bearer ') ? auth : `Bearer ${auth}`) : undefined;
  const tags = (m.tags ?? []).filter(Boolean).slice(0, 5);
  try {
    if (m.photo) {
      const headers: Record<string, string> = {
        'Content-Type': m.photo.contentType,
        Filename: `camara.${m.photo.contentType.includes('png') ? 'png' : 'jpg'}`,
        'X-Message': hdr(m.message.replace(/\s*\n+\s*/g, ' ')),
        ...(m.title ? { 'X-Title': hdr(m.title) } : {}),
        ...(m.priority ? { 'X-Priority': String(m.priority) } : {}),
        ...(tags.length ? { 'X-Tags': hdr(tags.join(',')) } : {}),
        ...(m.click ? { 'X-Click': m.click } : {}),
        ...(m.icon ? { 'X-Icon': m.icon } : {}),
        ...(m.markdown ? { 'X-Markdown': 'yes' } : {}),
        ...(m.buttons?.length ? { 'X-Actions': hdr(actionsHeader(m.buttons)) } : {}),
        ...(authorization ? { Authorization: authorization } : {}),
      };
      const res = await f(`${base}/${encodeURIComponent(m.topic)}`, { method: 'PUT', headers, body: new Uint8Array(m.photo.body) });
      if (res.ok) return { ok: true, photo: true };
      // The server does not support attachments: the message goes out anyway, without the photo.
    }
    const res = await f(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) },
      body: JSON.stringify({
        topic: m.topic,
        ...(m.title ? { title: m.title } : {}),
        message: m.message,
        ...(m.priority ? { priority: m.priority } : {}),
        ...(tags.length ? { tags } : {}),
        ...(m.click ? { click: m.click } : {}),
        ...(m.icon ? { icon: m.icon } : {}),
        ...(m.markdown ? { markdown: true } : {}),
        ...(m.buttons?.length ? { actions: m.buttons.map((b) => (b.view ? { action: 'view', label: b.label, url: b.url } : { action: 'http', label: b.label, url: b.url, method: 'POST', clear: true })) } : {}),
      }),
    });
    return { ok: res.ok, photo: false };
  } catch {
    return { ok: false, photo: false };
  }
}

/** Signed link that calls Vigiarr when the ntfy button is pressed. */
export const ntfyButtonUrl = (deps: Pick<AppDeps, 'config'>, id: string): string =>
  `${deps.config.publicUrl!.replace(/\/+$/, '')}/api/hooks/boton/${id}?t=${buttonToken(deps.config.secretKey, id)}`;

/** New notification (ntfy does not let you edit the previous one): the next button, or the failure reason with the same button. */
async function followUp(deps: AppDeps, row: ButtonRow, message: string, buttons: ButtonRow[]): Promise<void> {
  const n = getNotificationSettings(deps.db, deps.config.secretKey).ntfy;
  if (!n?.url || !row.topic) return;
  const m = metaOf(row);
  await publishNtfy(deps, {
    url: n.url,
    token: n.token,
    topic: row.topic,
    title: m.title,
    message,
    priority: m.ntfy?.priority,
    tags: m.ntfy?.tags,
    icon: m.ntfy?.icon,
    buttons: deps.config.publicUrl ? buttons.map((b) => ({ label: b.label, url: ntfyButtonUrl(deps, b.id) })) : undefined,
  });
}

const hits = new Map<string, number[]>();
const RATE_PER_MIN = 30;
/** Rate-limits per address: the endpoint is public (only valid with the signed token). */
function limited(ip: string, now: number): boolean {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 500) for (const [k, v] of hits) if (!v.some((t) => now - t < 60_000)) hits.delete(k);
  return recent.length > RATE_PER_MIN;
}

/** POST /api/hooks/boton/:id?t=<signature>: public (called by the ntfy app), but only accepts that button's signature. */
export async function ntfyHookRoutes(app: FastifyInstance, deps: AppDeps) {
  const clock = deps.clock ?? Date.now;
  app.post('/hooks/boton/:id', async (req, reply) => {
    if (limited(req.ip, clock())) return reply.code(429).send({ error: 'rate_limited' });
    const { id } = req.params as { id: string };
    const { t } = req.query as { t?: string };
    if (!validToken(deps.config.secretKey, id, t)) return reply.code(403).send({ error: 'invalid_token' });
    const o = await pressButton(deps, id, { name: 'ntfy', channel: 'ntfy' });
    if (o.kind === 'unknown') return reply.code(404).send({ error: 'not_found' });
    if (o.kind === 'expired') return reply.code(410).send({ error: 'expired', text: outcomeText(o) });
    if (o.kind === 'already') return reply.code(409).send({ error: 'already', text: outcomeText(o) });
    if (o.kind === 'failed') {
      await followUp(deps, o.row, o.line, [getButton(deps.db, o.row.id)!]);
      return reply.code(502).send({ error: 'failed', text: o.line });
    }
    if (o.next) await followUp(deps, o.next, o.line, [o.next]);
    return { ok: true, text: o.line };
  });
}
