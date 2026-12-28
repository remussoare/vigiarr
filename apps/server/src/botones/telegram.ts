import { eq } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import { settings } from '../db/schema.js';
import { getNotificationSettings } from '../notifications/store.js';
import { hhmmOf } from '../rules/labels.js';
import type { Photo } from './photo.js';
import { outcomeText, pressButton, type PressOutcome } from './press.js';
import { t } from '../i18n/index.js';
import { getButton, groupOf, liveOf, metaOf, type ButtonRow, type Link } from './store.js';
import { ensureBotCommandsRegistered, handleMenuCallback, handleMenuMessage, type TgMessage } from './menu.js';

const OFFSET_KEY = 'botones.telegram.offset';
/** Telegram allows up to 1024 characters in a photo caption. */
const CAPTION_MAX = 1024;

export const escapeHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

interface TgReply { ok: boolean; status: number; json: any }

/** Bot API call. Never throws: a network failure is `ok: false`. */
async function tg(deps: Pick<AppDeps, 'notificationsFetch'>, token: string, method: string, payload: Record<string, unknown> | FormData, signal?: AbortSignal): Promise<TgReply> {
  const f = deps.notificationsFetch ?? fetch;
  try {
    const res = await f(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      ...(payload instanceof FormData ? { body: payload } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
      ...(signal ? { signal } : {}),
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok && json?.ok !== false, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: null };
  }
}

/** Keyboard under the message: the single-use buttons (callback_data = their id), together if they fit in a row, and the links below. */
export function keyboardOf(rows: Pick<ButtonRow, 'id' | 'label'>[], links: Link[] = []) {
  const btns = rows.map((r) => ({ text: r.label, callback_data: r.id }));
  const short = rows.reduce((n, r) => n + r.label.length, 0) <= 32;
  const lines: unknown[][] = short ? (btns.length ? [btns] : []) : btns.map((b) => [b]);
  for (const l of links) lines.push([{ text: l.label, url: l.url }]);
  return { inline_keyboard: lines };
}

export interface RichSend {
  token: string;
  chatId: string;
  html: string;
  photo?: Photo | null;
  silent?: boolean;
  buttons?: Pick<ButtonRow, 'id' | 'label'>[];
  links?: Link[];
}

/**
 * Sends the message with a photo (sendPhoto with the bytes, not a URL) and buttons. If it does not fit as a caption,
 * the photo goes alone and the text with the buttons goes right below. If the photo fails to upload, the text goes out anyway.
 */
export async function sendRich(deps: Pick<AppDeps, 'notificationsFetch'>, m: RichSend): Promise<{ ok: boolean; messageId?: number; hasPhoto: boolean; error?: string }> {
  const keyboard = m.buttons?.length || m.links?.length ? keyboardOf(m.buttons ?? [], m.links) : undefined;
  const common = { chat_id: m.chatId, ...(m.silent ? { disable_notification: true } : {}) };
  if (m.photo) {
    const caption = m.html.length <= CAPTION_MAX;
    const form = new FormData();
    for (const [k, v] of Object.entries(common)) form.append(k, String(v));
    form.append('photo', new Blob([new Uint8Array(m.photo.body)], { type: m.photo.contentType }), `camara.${m.photo.contentType.includes('png') ? 'png' : 'jpg'}`);
    if (caption) {
      form.append('caption', m.html);
      form.append('parse_mode', 'HTML');
      if (keyboard) form.append('reply_markup', JSON.stringify(keyboard));
    }
    const r = await tg(deps, m.token, 'sendPhoto', form);
    if (r.ok && caption) return { ok: true, messageId: r.json?.result?.message_id, hasPhoto: true };
    if (r.ok) {
      const t = await tg(deps, m.token, 'sendMessage', { ...common, text: m.html, parse_mode: 'HTML', disable_web_page_preview: true, ...(keyboard ? { reply_markup: keyboard } : {}) });
      return { ok: t.ok, messageId: t.json?.result?.message_id, hasPhoto: false, error: t.json?.description };
    }
    // The photo could not be uploaded: the message goes out anyway.
  }
  const r = await tg(deps, m.token, 'sendMessage', { ...common, text: m.html, parse_mode: 'HTML', disable_web_page_preview: true, ...(keyboard ? { reply_markup: keyboard } : {}) });
  return { ok: r.ok, messageId: r.json?.result?.message_id, hasPhoto: false, error: r.json?.description };
}

/** Leaves the message with the given text and buttons (editMessageCaption if it has a photo). "Not modified" is not an error. */
async function editMessage(deps: AppDeps, token: string, row: ButtonRow, html: string, keyboard: { inline_keyboard: unknown[][] }): Promise<void> {
  if (row.messageId == null || !row.chatId) return;
  const photo = !!metaOf(row).hasPhoto;
  await tg(deps, token, photo ? 'editMessageCaption' : 'editMessageText', {
    chat_id: row.chatId,
    message_id: row.messageId,
    ...(photo ? { caption: html.slice(-CAPTION_MAX) } : { text: html, disable_web_page_preview: true }),
    parse_mode: 'HTML',
    reply_markup: keyboard,
  });
}

/** Message text with what was already done underneath (each line on its own row). */
export const withLog = (m: { text: string; log: string[] }, extra: string[] = []) => [m.text, ...[...m.log, ...extra].map(escapeHtml)].join('\n');

/** Chats allowed to press: those in Settings › Notifications (the Alerts one and the Home one). */
export function authorizedChats(deps: AppDeps): Set<string> {
  const t = getNotificationSettings(deps.db, deps.config.secretKey).telegram;
  return new Set([t?.chatId, t?.casaChatId].map((c) => c?.trim()).filter((c): c is string => !!c));
}

interface CallbackQuery { id: string; data?: string; from?: { first_name?: string; username?: string }; message?: { message_id: number; chat: { id: number | string } } }

/** A Telegram press: checks the chat, runs the action (single use), answers and edits the message. */
export async function handleCallback(deps: AppDeps, token: string, cb: CallbackQuery): Promise<void> {
  if (cb.data?.startsWith('vg:')) {
    await handleMenuCallback(deps, token, cb);
    return;
  }
  const answer = (text: string, alert = false) => tg(deps, token, 'answerCallbackQuery', { callback_query_id: cb.id, text, ...(alert ? { show_alert: true } : {}) });
  const chat = cb.message?.chat?.id !== undefined ? String(cb.message.chat.id) : '';
  if (!chat || !authorizedChats(deps).has(chat)) {
    await answer(t('buttons.outcome.unauthorized'), true);
    return;
  }
  const row = cb.data ? getButton(deps.db, cb.data) : undefined;
  if (!row || row.chatId !== chat) {
    await answer(t('buttons.outcome.unavailable'), true);
    return;
  }
  const by = cb.from?.first_name?.trim() || cb.from?.username || 'Telegram';
  const o = await pressButton(deps, row.id, { name: by, channel: 'telegram' });
  await answer(outcomeText(o), o.kind !== 'done');
  await afterPress(deps, token, o);
}

/** Edits the Telegram message according to what happened with the press. */
async function afterPress(deps: AppDeps, token: string, o: PressOutcome): Promise<void> {
  if (o.kind === 'done') {
    const m = metaOf(o.next ?? o.row);
    await editMessage(deps, token, o.row, withLog(m), keyboardOf(o.next ? [o.next] : [], m.links));
  } else if (o.kind === 'failed') {
    const rows = liveOf(groupOf(deps.db, o.row.groupId), (deps.clock ?? Date.now)());
    await editMessage(deps, token, o.row, withLog(metaOf(o.row), [o.line]), keyboardOf(rows, metaOf(o.row).links));
  } else if (o.kind === 'expired') {
    await closeExpired(deps, token, o.row);
  }
}

/** The buttons expired: they are removed from the message and the time is stated. */
export async function closeExpired(deps: AppDeps, token: string, row: ButtonRow): Promise<void> {
  const m = metaOf(row);
  await editMessage(deps, token, row, withLog(m, [t('buttons.outcome.expiredAtTg', { time: hhmmOf(row.expiresAt) })]), keyboardOf([], m.links));
}

export function readOffset(deps: AppDeps): number {
  const v = deps.db.select().from(settings).where(eq(settings.key, OFFSET_KEY)).get()?.value;
  return typeof v === 'number' ? v : 0;
}
const saveOffset = (deps: AppDeps, n: number) => deps.db.insert(settings).values({ key: OFFSET_KEY, value: n }).onConflictDoUpdate({ target: settings.key, set: { value: n } }).run();

export type PollResult = 'ok' | 'conflict' | 'error' | 'unset';

/**
 * One getUpdates round (long poll) and its presses. 409 = another program uses the bot or there is a webhook:
 * the caller stops polling and warns once.
 */
export async function pollOnce(deps: AppDeps, timeoutSec = 30, signal?: AbortSignal): Promise<PollResult> {
  const token = getNotificationSettings(deps.db, deps.config.secretKey).telegram?.botToken?.trim();
  if (!token) return 'unset';
  void ensureBotCommandsRegistered(deps, token).catch(() => undefined);
  const r = await tg(deps, token, 'getUpdates', { offset: readOffset(deps), timeout: timeoutSec, allowed_updates: ['callback_query', 'message'] }, signal);
  if (r.status === 409) return 'conflict';
  if (!r.ok || !Array.isArray(r.json?.result)) return 'error';
  let next = readOffset(deps);
  for (const u of r.json.result as { update_id: number; callback_query?: CallbackQuery; message?: TgMessage }[]) {
    next = Math.max(next, u.update_id + 1);
    saveOffset(deps, next);
    if (u.callback_query) await handleCallback(deps, token, u.callback_query).catch((e) => console.error('Telegram button:', (e as Error).message));
    if (u.message) await handleMenuMessage(deps, token, u.message).catch((e) => console.error('Telegram command:', (e as Error).message));
  }
  return 'ok';
}
