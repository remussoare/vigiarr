import type { AlertItem, AlertLevel, NotificationCategories } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { getNotificationSettings } from './store.js';
import { sendNtfy, sendNtfyResolution } from './ntfy.js';
import { sendTelegram, sendTelegramPhoto, sendTelegramResolution } from './telegram.js';
import { dispatchWebPushAlert } from './webpush.js';
import { isCameraAlertMuted } from '../botones/menu.js';
import { getOnvifCamera } from '../casa/onvif-store.js';
import { fetchOnvifSnapshot } from '../casa/onvif-client.js';
import { go2rtcStreamName } from '../casa/go2rtc.js';
import { casaState } from '../casa/service.js';
import { t as tr } from '../i18n/index.js';

const LEVEL_RANK: Record<AlertLevel, number> = {
  info: 0,
  aviso: 1,
  grave: 2,
  critico: 3,
};

/** Time an alert must go without appearing to be considered resolved (avoids flickering "resolved" notices). */
export const RESOLVE_AFTER_MS = 60 * 1000;

interface SentRecord {
  lastSentAt: number;
  firstSentAt: number;
  count: number;
  level: AlertLevel;
  alert: AlertItem;
  /** Channels that received the alert (the "resolved" notice goes only through them). */
  telegramChatId?: string;
  ntfyTopic?: string;
  webPush?: boolean;
}

interface Tracked {
  firstSeen: number;
  lastSeen: number;
  sent?: SentRecord;
}

// In-memory tracking of each alert: when it appeared, when it was last seen and what was sent.
const tracked = new Map<string, Tracked>();
// Dispatches run one at a time: two simultaneous evaluations must not duplicate messages.
let chain: Promise<void> = Promise.resolve();

/** Event alerts from a rule (premiere, interval…) or motion pulse: sent without reminders or "resolved" notice. */
const isEvent = (id: string) => id.startsWith('rule:event:') || id.startsWith('media:event:') || id.startsWith('casa:onvif:motion:');

/** Returns which external channels (Telegram / ntfy) have already received this alert. */
export function getNotifiedChannels(alertId: string): Array<'telegram' | 'ntfy'> {
  const out: Array<'telegram' | 'ntfy'> = [];
  if (isEvent(alertId) && alertId.endsWith(':telegram')) {
    out.push('telegram');
  }
  const sent = tracked.get(alertId)?.sent;
  if (sent?.telegramChatId && !out.includes('telegram')) out.push('telegram');
  if (sent?.ntfyTopic && !out.includes('ntfy')) out.push('ntfy');
  return out;
}

/**
 * Determines the functional scope of an alert to filter by user preferences.
 */
export function categoryOfAlert(alert: AlertItem): keyof NotificationCategories {
  if (alert.source === 'casa') {
    if (alert.id.startsWith('casa:battery:') || alert.id.startsWith('casa:unavailable:')) {
      return 'mantenimientoCasa';
    }
    return 'seguridadCasa';
  }
  if (alert.source === 'docker') {
    if (alert.id.startsWith('docker:container:update:') || alert.id === 'docker:volumes:dangling') {
      return 'actualizaciones';
    }
    return 'docker';
  }
  if (alert.source === 'servidor') {
    return 'servidor';
  }
  if (alert.source === 'media') {
    return 'multimedia';
  }
  return 'servidor';
}

/**
 * Checks whether the current time falls within the quiet-hours interval (e.g. 23:00 - 07:00).
 */
export function isInQuietHours(startStr: string, endStr: string, date: Date = new Date()): boolean {
  try {
    const [startH, startM] = startStr.split(':').map(Number);
    const [endH, endM] = endStr.split(':').map(Number);

    const nowMinutes = date.getHours() * 60 + date.getMinutes();
    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    if (startMinutes <= endMinutes) {
      // Same day (e.g. 14:00 to 16:00)
      return nowMinutes >= startMinutes && nowMinutes < endMinutes;
    } else {
      // Crosses midnight (e.g. 23:00 to 07:00)
      return nowMinutes >= startMinutes || nowMinutes < endMinutes;
    }
  } catch {
    return false;
  }
}

/**
 * Dispatches active alerts to the configured external channels (ntfy, Telegram),
 * applying category filters, minimum severity, quiet hours, dual routing
 * (home vs infrastructure), grace periods and resolution notifications.
 * `silenced`: alerts that are still active but the user dismissed (neither sent nor considered resolved).
 */
export function dispatchAlerts(deps: AppDeps, currentAlerts: AlertItem[], opts: { silenced?: Set<string> } = {}): Promise<void> {
  const run = chain.then(() => dispatchNow(deps, currentAlerts, opts.silenced ?? new Set()));
  chain = run.catch(() => undefined);
  return run;
}

async function dispatchNow(deps: AppDeps, currentAlerts: AlertItem[], silenced: Set<string>): Promise<void> {
  const settings = getNotificationSettings(deps.db, deps.config.secretKey);
  const now = (deps.clock ?? Date.now)();
  const quietActive = settings.quietHoursEnabled && isInQuietHours(settings.quietHoursStart, settings.quietHoursEnd);

  for (const alert of currentAlerts) {
    const t = tracked.get(alert.id);
    if (t) t.lastSeen = now;
    else tracked.set(alert.id, { firstSeen: now, lastSeen: now });
  }

  // 1. Resolution: only when the alert has gone RESOLVE_AFTER_MS without appearing, and only through the channels that received it.
  const present = new Set(currentAlerts.map((a) => a.id));
  for (const [id, t] of tracked) {
    if (present.has(id) || now - t.lastSeen < RESOLVE_AFTER_MS) continue;
    tracked.delete(id);
    const prev = t.sent;
    if (!prev || isEvent(id) || silenced.has(id) || !settings.notifyResolution || prev.level === 'info' || quietActive) continue;
    if (settings.ntfy.enabled && prev.ntfyTopic) {
      await sendNtfyResolution(settings.ntfy, prev.alert, { topic: prev.ntfyTopic, publicUrl: deps.config.publicUrl, fetchImpl: deps.notificationsFetch }).catch(() => undefined);
    }
    if (settings.telegram?.enabled && settings.telegram.botToken && prev.telegramChatId) {
      await sendTelegramResolution(settings.telegram, prev.alert, { chatId: prev.telegramChatId, publicUrl: deps.config.publicUrl, fetchImpl: deps.notificationsFetch }).catch(() => undefined);
    }
    if (prev.webPush) {
      await dispatchWebPushAlert(deps.db, deps.config.secretKey, prev.alert, {
        fetchImpl: deps.notificationsFetch,
        resolution: true,
        casaDevices: casaState(deps).devices,
      }).catch(() => undefined);
    }
  }

  for (const alert of currentAlerts) {
    // If the user silenced this item or dismissed the alert, do not emit push/mobile messages
    // An alert that only reflects a Telegram message the rule already sent is not resent.
    if (alert.priorityOverride === 'silenciado' || silenced.has(alert.id) || (isEvent(alert.id) && alert.id.endsWith(':telegram'))) {
      continue;
    }

    const isVital = alert.priorityOverride === 'vital';
    const isCritical = alert.level === 'critico' || isVital;
    const isCasa = alert.source === 'casa';
    const category = categoryOfAlert(alert);
    const track = tracked.get(alert.id)!;
    const firstSeen = track.firstSeen;

    // 2. User category filter (Cleanuparr and failed-download alerts already have their own switch in Notifications)
    const ownSwitch = alert.id.startsWith('media:event:') || alert.id.startsWith('media:cleanuparr:unhealthy:');
    if (!ownSwitch && settings.categories && settings.categories[category] === false) {
      continue;
    }

    // 3. Grace periods (anti-noise for normal restarts or transient spikes)
    // Items marked as "Vital" skip the grace period to alert immediately
    if (!isVital) {
      // Container and Home Assistant outages: a normal restart or reconnection does not alert.
      if (
        alert.id.startsWith('docker:container:exited:') ||
        alert.id.startsWith('docker:container:restart:') ||
        alert.id.startsWith('uptime:down:') ||
        alert.id === 'casa:ha:down'
      ) {
        const graceMs = (settings.gracePeriods?.containerDowntimeMinutes ?? 2) * 60 * 1000;
        if (graceMs > 0 && now - firstSeen < graceMs) {
          continue; // Waiting for the grace period to expire
        }
      }

      if (alert.id === 'servidor:cpu:alto' || alert.id === 'servidor:mem:critico') {
        const spikeMs = (settings.gracePeriods?.resourceSpikeMinutes ?? 3) * 60 * 1000;
        if (spikeMs > 0 && now - firstSeen < spikeMs) {
          continue; // Waiting to verify whether the spike is transient
        }
      }
    }

    // 4. Quiet hours (critical home or server emergencies may skip them)
    if (quietActive) {
      if (!isCritical || !settings.bypassQuietForCritical) {
        continue;
      }
    }

    // 5. Smart anti-flooding: spaced reminders with an anti-spam cap
    const prev = track.sent;
    let isReminder = false;
    let reminderText = '';

    if (prev) {
      // An event (premiere, interval…) is sent only once.
      if (isEvent(alert.id)) continue;
      const elapsed = now - prev.lastSentAt;
      const escalated = LEVEL_RANK[alert.level] > LEVEL_RANK[prev.level];

      if (!escalated) {
        // Spaced reminder policy to avoid spam:
        // - Alert 1: sent after the initial grace period runs out
        // - Reminder 1 (alert 2): after 1 hour of persistence
        // - Reminder 2 (alert 3): after 4 additional hours
        // - After that: one per day while it stays active
        const requiredInterval =
          prev.count === 1
            ? 60 * 60 * 1000 // 1 hour
            : prev.count === 2
            ? 4 * 60 * 60 * 1000 // 4 hours
            : 24 * 60 * 60 * 1000; // 24 hours

        if (elapsed < requiredInterval) {
          continue;
        }

        isReminder = true;
        reminderText = tr(prev.count === 1 ? 'notifications.reminder.first' : prev.count === 2 ? 'notifications.reminder.last' : 'notifications.reminder.daily');
      }
    }

    const alertToSend: AlertItem = isReminder && reminderText
      ? {
          ...alert,
          title: `${alert.title}${reminderText}`,
        }
      : alert;

    // Determine destination (smart routing: if there is a specific Home channel, use it)
    const targetTopic = isCasa && settings.ntfy.casaTopic?.trim()
      ? settings.ntfy.casaTopic.trim()
      : settings.ntfy.topic;
    const targetChatId = isCasa && settings.telegram.casaChatId?.trim()
      ? settings.telegram.casaChatId.trim()
      : settings.telegram.chatId;

    let ntfyTopic: string | undefined;
    let telegramChatId: string | undefined;
    let webPushSent = 0;

    // Dispatch to NTFY
    if (settings.ntfy.enabled && targetTopic) {
      const minRank = LEVEL_RANK[settings.ntfy.minLevel] ?? 2;
      const alertRank = LEVEL_RANK[alert.level] ?? 1;
      const camMuted = alert.id.startsWith('casa:onvif:motion:') && alert.entityId && isCameraAlertMuted(alert.entityId, now);

      if ((alertRank >= minRank || isVital) && !camMuted) {
        const res = await sendNtfy(settings.ntfy, alertToSend, {
          topic: targetTopic,
          publicUrl: deps.config.publicUrl,
          fetchImpl: deps.notificationsFetch,
        }).catch((err) => ({ ok: false, error: (err as Error).message }));

        if (res.ok) ntfyTopic = targetTopic;
      }
    }

    // Dispatch to Telegram
    if (settings.telegram?.enabled && settings.telegram.botToken && targetChatId) {
      const minRank = LEVEL_RANK[settings.telegram.minLevel] ?? 2;
      const alertRank = LEVEL_RANK[alert.level] ?? 1;
      const camMuted = alert.id.startsWith('casa:onvif:motion:') && alert.entityId && isCameraAlertMuted(alert.entityId, now);

      if ((alertRank >= minRank || isVital) && !camMuted) {
        let photo: { body: Buffer; contentType: string } | null = null;
        if (alert.id.startsWith('casa:onvif:motion:') && alert.entityId) {
          const cam = getOnvifCamera(deps.db, deps.config.secretKey, alert.entityId);
          if (cam && cam.enabled) {
            if (cam.snapshotUri) {
              photo = await fetchOnvifSnapshot(cam.snapshotUri, cam.username, cam.password, deps.onvifFetch).catch(() => null);
            }
            if (!photo && deps.go2rtc && cam.rtspMain) {
              photo = await deps.go2rtc
                .ensureCameraSynced(cam)
                .then(() => deps.go2rtc!.fetchFrame(go2rtcStreamName(cam.id, false)))
                .catch(() => null);
            }
          }
        }

        const res = photo
          ? await sendTelegramPhoto(settings.telegram, alertToSend, photo, {
              chatId: targetChatId,
              publicUrl: deps.config.publicUrl,
              fetchImpl: deps.notificationsFetch,
            }).catch((err) => ({ ok: false, error: (err as Error).message }))
          : await sendTelegram(settings.telegram, alertToSend, {
              chatId: targetChatId,
              publicUrl: deps.config.publicUrl,
              fetchImpl: deps.notificationsFetch,
            }).catch((err) => ({ ok: false, error: (err as Error).message }));

        if (res.ok) telegramChatId = targetChatId;
      }
    }

    // Dispatch to native Web Push subscriptions (role-filtered & quiet-hours already enforced above)
    {
      const camMuted = alert.id.startsWith('casa:onvif:motion:') && alert.entityId && isCameraAlertMuted(alert.entityId, now);
      if (!camMuted && (LEVEL_RANK[alert.level] >= LEVEL_RANK.aviso || isVital)) {
        webPushSent = await dispatchWebPushAlert(deps.db, deps.config.secretKey, alertToSend, {
          fetchImpl: deps.notificationsFetch,
          casaDevices: casaState(deps).devices,
        }).catch(() => 0);
      }
    }

    if (ntfyTopic || telegramChatId || webPushSent > 0) {
      track.sent = {
        lastSentAt: now,
        firstSentAt: prev?.firstSentAt ?? now,
        count: (prev?.count ?? 0) + 1,
        level: alert.level,
        alert,
        ntfyTopic: ntfyTopic ?? prev?.ntfyTopic,
        telegramChatId: telegramChatId ?? prev?.telegramChatId,
        webPush: webPushSent > 0 || prev?.webPush,
      };
    }
  }
}

/** Tests only */
export function resetSentHistory(): void {
  tracked.clear();
}

