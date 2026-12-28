import type { AlertItem, TelegramConfig } from '@vigiarr/shared';
import { t as tr, type MessageKey } from '../i18n/index.js';

/** "Origen: casa" with the source translated if it is a known one. */
const sourceLine = (source: string) => {
  const key = `notifications.source.${source}` as MessageKey;
  const label = tr(key);
  return tr('notifications.source', { source: label === key ? source : label });
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const levelPrefix = (level: string): string | undefined => {
  switch (level) {
    case 'critico': return `🚨 <b>[${tr('notifications.level.critical')}]</b>`;
    case 'grave': return `⚠️ <b>[${tr('notifications.level.severe')}]</b>`;
    case 'aviso': return `🔔 <b>[${tr('notifications.level.warning')}]</b>`;
    case 'info': return `ℹ️ <b>[${tr('notifications.level.info')}]</b>`;
    default: return undefined;
  }
};

export async function sendTelegram(
  config: TelegramConfig,
  alert: AlertItem,
  opts: { chatId?: string; publicUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const token = config.botToken?.trim();
  const chatId = opts.chatId?.trim() || config.chatId?.trim();
  if (!config.enabled || !token || !chatId) {
    return { ok: false, error: 'telegram_not_configured' };
  }

  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const targetUrl = `https://api.telegram.org/bot${token}/sendMessage`;

  const isCasaEmergency = alert.source === 'casa' && alert.level === 'critico';
  const prefix = isCasaEmergency
    ? `🚨🚨 <b>[${tr('notifications.emergency')}]</b>`
    : levelPrefix(alert.level) || '🔔';
  const text = `${prefix} <b>${escapeHtml(alert.title)}</b>\n\n${escapeHtml(alert.detail)}\n\n<i>${escapeHtml(sourceLine(alert.source))}</i>`;

  const payload: Record<string, any> = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };

  // Deep link button first (if public URL is configured), followed by contextual interactive action buttons
  const rows: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [];
  if (alert.href && opts.publicUrl) {
    const fullHref = `${opts.publicUrl.replace(/\/+$/, '')}${alert.href.startsWith('/') ? alert.href : `/${alert.href}`}`;
    rows.push([{ text: alert.actionLabel || tr('notifications.viewInApp'), url: fullHref }]);
  }

  const cbFits = (s: string) => Buffer.byteLength(s, 'utf8') <= 64;
  const actionRow: Array<{ text: string; callback_data?: string }> = [];
  const dockerMatch = alert.id.match(/^docker:container:(?:exited|restart|unhealthy):([^:]+)$/);
  if (dockerMatch && dockerMatch[1] && dockerMatch[1] !== 'vigiarr' && cbFits(`vg:restart:${dockerMatch[1]}`)) {
    actionRow.push({ text: '🔄 Reiniciar', callback_data: `vg:restart:${dockerMatch[1]}` });
  } else if (alert.id.startsWith('uptime:down:') && cbFits(`vg:mon:${alert.id.slice('uptime:down:'.length)}`)) {
    actionRow.push({ text: '🔄 Comprobar ahora', callback_data: `vg:mon:${alert.id.slice('uptime:down:'.length)}` });
  }
  if (!alert.id.startsWith('test:') && cbFits(`vg:dismiss:${alert.id}`)) {
    actionRow.push({ text: '🔇 Descartar', callback_data: `vg:dismiss:${alert.id}` });
  }
  if (actionRow.length > 0) rows.push(actionRow);

  if (rows.length > 0) {
    payload.reply_markup = { inline_keyboard: rows };
  }

  try {
    const res = await fetchFn(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => null);
      const desc = data?.description || (await res.text().catch(() => ''));
      return { ok: false, status: res.status, error: desc || `HTTP ${res.status}` };
    }

    return { ok: true, status: res.status };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Sends an alert to Telegram as a JPEG photo with HTML caption (e.g. camera motion snapshot). */
export async function sendTelegramPhoto(
  config: TelegramConfig,
  alert: AlertItem,
  photo: { body: Buffer; contentType?: string },
  opts: { chatId?: string; publicUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const token = config.botToken?.trim();
  const chatId = opts.chatId?.trim() || config.chatId?.trim();
  if (!config.enabled || !token || !chatId) {
    return { ok: false, error: 'telegram_not_configured' };
  }

  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const targetUrl = `https://api.telegram.org/bot${token}/sendPhoto`;

  const prefix = levelPrefix(alert.level) || '🔔';
  const caption = `${prefix} <b>${escapeHtml(alert.title)}</b>\n\n${escapeHtml(alert.detail)}\n\n<i>${escapeHtml(sourceLine(alert.source))}</i>`;

  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('caption', caption);
  form.append('parse_mode', 'HTML');
  form.append('photo', new Blob([new Uint8Array(photo.body)], { type: photo.contentType || 'image/jpeg' }), 'snapshot.jpg');

  const photoRows: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [];
  const camId = alert.entityId || (alert.id.startsWith('casa:onvif:motion:') ? alert.id.slice('casa:onvif:motion:'.length) : '');
  if (camId && Buffer.byteLength(`vg:mute_cam:${camId}`, 'utf8') <= 64) {
    photoRows.push([
      { text: '📸 Nueva foto', callback_data: `vg:cam:${camId}` },
      { text: '🔇 Silenciar 30m', callback_data: `vg:mute_cam:${camId}` },
    ]);
  }
  if (alert.href && opts.publicUrl) {
    const fullHref = `${opts.publicUrl.replace(/\/+$/, '')}${alert.href.startsWith('/') ? alert.href : `/${alert.href}`}`;
    photoRows.push([{ text: alert.actionLabel || tr('notifications.viewInApp'), url: fullHref }]);
  }
  if (photoRows.length > 0) {
    form.append('reply_markup', JSON.stringify({ inline_keyboard: photoRows }));
  }

  try {
    const res = await fetchFn(targetUrl, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      const desc = data?.description || (await res.text().catch(() => ''));
      return { ok: false, status: res.status, error: desc || `HTTP ${res.status}` };
    }
    return { ok: true, status: res.status };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function sendTelegramResolution(
  config: TelegramConfig,
  alert: AlertItem,
  opts: { chatId?: string; publicUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const token = config.botToken?.trim();
  const chatId = opts.chatId?.trim() || config.chatId?.trim();
  if (!config.enabled || !token || !chatId) {
    return { ok: false, error: 'telegram_not_configured' };
  }

  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const targetUrl = `https://api.telegram.org/bot${token}/sendMessage`;

  const text = `✅ <b>[${tr('notifications.resolved.tag')}] ${escapeHtml(alert.title)}</b>\n\n${tr('notifications.resolved.detail')}\n\n<i>${escapeHtml(sourceLine(alert.source))}</i>`;

  const payload: Record<string, any> = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };

  try {
    const res = await fetchFn(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function testTelegram(
  config: TelegramConfig,
  opts: { chatId?: string; target?: 'casa' | 'server'; publicUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const isCasa = opts.target === 'casa';
  const targetChatId = opts.chatId || (isCasa && config.casaChatId?.trim() ? config.casaChatId.trim() : config.chatId);
  const dummyAlert: AlertItem = {
    id: isCasa ? 'test-telegram-casa' : 'test-telegram-server',
    level: 'aviso',
    source: isCasa ? 'casa' : 'servidor',
    title: tr(isCasa ? 'notifications.test.telegram.home.title' : 'notifications.test.telegram.server.title'),
    detail: tr(isCasa ? 'notifications.test.telegram.home.detail' : 'notifications.test.telegram.server.detail'),
    timestamp: Date.now(),
    icon: isCasa ? 'home' : 'dns',
    href: '/avisos',
    actionLabel: tr('notifications.test.openAlerts'),
  };

  return sendTelegram(
    { ...config, enabled: true },
    dummyAlert,
    { ...opts, chatId: targetChatId },
  );
}

export async function sendTelegramDirect(
  token: string,
  chatId: string,
  message: string,
  fetchFn: typeof fetch = globalThis.fetch,
  extra: { silent?: boolean; replyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> } } = {},
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const cleanToken = token.trim();
  const cleanChatId = chatId.trim();
  if (!cleanToken || !cleanChatId) {
    return { ok: false, error: 'telegram_not_configured' };
  }

  const targetUrl = `https://api.telegram.org/bot${cleanToken}/sendMessage`;
  try {
    const res = await fetchFn(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: cleanChatId,
        text: message,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(extra.silent ? { disable_notification: true } : {}),
        ...(extra.replyMarkup ? { reply_markup: extra.replyMarkup } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      const desc = data?.description || (await res.text().catch(() => ''));
      return { ok: false, status: res.status, error: desc || `HTTP ${res.status}` };
    }
    return { ok: true, status: res.status };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

