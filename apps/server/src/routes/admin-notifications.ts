import type { FastifyInstance } from 'fastify';
import { NotificationSettingsSchema, NtfyConfigSchema, TelegramConfigSchema } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { EditedMaskError, getNotificationSettings, maskNotificationSettings, saveNotificationSettings, unmaskTokens } from '../notifications/store.js';
import { testNtfy } from '../notifications/ntfy.js';
import { testTelegram } from '../notifications/telegram.js';
import { sendDailySummary } from '../notifications/daily-summary.js';
import { ensurePolling } from '../botones/service.js';
import { logAudit } from '../audit/log.js';
import { t } from '../i18n/index.js';

export async function adminNotificationRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db } = deps;
  const key = deps.config.secretKey;

  // A token typed over the "••••1234" mask is not valid: it must be cleared and typed in full.
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof EditedMaskError) return reply.code(400).send({ error: t('notifications.error.maskedToken') });
    throw err;
  });
  const clock = deps.clock ?? Date.now;

  // GET /api/admin/notifications
  app.get('/notifications', async () => {
    return maskNotificationSettings(getNotificationSettings(db, key));
  });

  // PUT /api/admin/notifications
  app.put('/notifications', async (req, reply) => {
    const parsed = NotificationSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_body', details: parsed.error.format() });
    }

    const updated = saveNotificationSettings(db, unmaskTokens(parsed.data, getNotificationSettings(db, key)), key);
    logAudit(db, {
      userId: req.user?.id ?? null,
      action: 'admin.notifications.update',
      target: 'notifications',
      details: { ntfyEnabled: updated.ntfy.enabled, telegramEnabled: updated.telegram.enabled },
    }, clock);

    // If ntfy or telegram are enabled, force an immediate evaluation and ensure Telegram bot polling is active
    if (updated.ntfy.enabled || updated.telegram.enabled) {
      deps.alertsRealtime?.trigger(true);
    }
    if (updated.telegram.enabled) {
      ensurePolling(deps);
    }

    return maskNotificationSettings(updated);
  });

  // POST /api/admin/notifications/test
  app.post('/notifications/test', async (req, reply) => {
    const current = getNotificationSettings(db, key);
    const body = unmaskTokens(req.body && typeof req.body === 'object' ? (req.body as any) : {}, current);
    const channel = body.channel || (body.telegram ? 'telegram' : 'ntfy');
    const target: 'casa' | 'server' = body.target === 'casa' ? 'casa' : 'server';

    if (channel === 'telegram') {
      const bodyConfig = body.telegram ? TelegramConfigSchema.safeParse(body.telegram) : null;
      const tgConfig = bodyConfig?.success ? bodyConfig.data : current.telegram;

      const targetChatId = target === 'casa' && tgConfig.casaChatId?.trim()
        ? tgConfig.casaChatId.trim()
        : tgConfig.chatId?.trim();

      if (!tgConfig.botToken || !targetChatId) {
        return reply.code(400).send({
          error: target === 'casa' ? 'telegram_missing_casa_chat_id' : 'telegram_missing_token_or_chat_id',
        });
      }

      const res = await testTelegram(tgConfig, {
        target,
        chatId: targetChatId,
        publicUrl: deps.config.publicUrl,
        fetchImpl: deps.notificationsFetch,
      });

      if (!res.ok) {
        return reply.code(502).send({ error: res.error || 'delivery_failed' });
      }

      return { ok: true, status: res.status };
    }

    const bodyConfig = body.ntfy ? NtfyConfigSchema.safeParse(body.ntfy) : null;
    const ntfyConfig = bodyConfig?.success ? bodyConfig.data : current.ntfy;

    const targetTopic = target === 'casa' && ntfyConfig.casaTopic?.trim()
      ? ntfyConfig.casaTopic.trim()
      : ntfyConfig.topic?.trim();

    if (!ntfyConfig.url || !targetTopic) {
      return reply.code(400).send({
        error: target === 'casa' ? 'ntfy_missing_casa_topic' : 'ntfy_missing_url_or_topic',
      });
    }

    const res = await testNtfy(ntfyConfig, {
      target,
      topic: targetTopic,
      publicUrl: deps.config.publicUrl,
      fetchImpl: deps.notificationsFetch,
    });

    if (!res.ok) {
      return reply.code(502).send({ error: res.error || 'delivery_failed' });
    }

    return { ok: true, status: res.status };
  });

  // POST /api/admin/notifications/daily-summary/test
  app.post('/notifications/daily-summary/test', async (_req, reply) => {
    const res = await sendDailySummary(deps);
    if (!res.ok) {
      return reply.code(res.error === 'no_channel_configured' ? 400 : 502).send({ error: res.error || 'delivery_failed' });
    }
    return { ok: true, channels: res.channels };
  });
}

