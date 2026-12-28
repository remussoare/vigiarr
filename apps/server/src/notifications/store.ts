import { eq } from 'drizzle-orm';
import { settings } from '../db/schema.js';
import type { Db } from '../db/index.js';
import { DEFAULT_MEDIA_ALERTS, NotificationSettingsSchema, type NotificationSettings } from '@vigiarr/shared';
import { decryptSecret, encryptSecret } from '../crypto/secrets.js';

const ENC = 'enc:';
const MASK = '••••';

/** Shows only the last characters of a secret (like the keys in Connections). */
export const maskSecret = (v?: string | null) => (v ? `${MASK}${v.slice(-4)}` : v ?? '');
const isMasked = (v?: string | null) => typeof v === 'string' && v.startsWith(MASK);

function open(v: string | undefined, key?: Buffer): string | undefined {
  if (!v || !v.startsWith(ENC)) return v;
  if (!key) return '';
  try {
    return decryptSecret(v.slice(ENC.length), key);
  } catch {
    return '';
  }
}
const seal = (v: string | undefined, key?: Buffer) => (v && key ? `${ENC}${encryptSecret(v, key)}` : v);

/** Copy with the tokens masked, to send to the browser. */
export function maskNotificationSettings(s: NotificationSettings): NotificationSettings {
  return {
    ...s,
    telegram: { ...s.telegram, botToken: maskSecret(s.telegram.botToken) },
    ntfy: { ...s.ntfy, ...(s.ntfy.token ? { token: maskSecret(s.ntfy.token) } : {}) },
  };
}

/** If a masked token arrives (the form returns it as is), the stored one is kept. */
export class EditedMaskError extends Error {}

function sameOrigin(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * If exactly the masked token arrives (the form returns it as is), the stored one is kept.
 * If "••••…" arrives with something more, someone typed over the mask: it is rejected instead of saving a partial value.
 * For ntfy, the stored token is only restored if the destination URL keeps the same origin (prevents token exfiltration).
 */
export function unmaskTokens<T extends { telegram?: { botToken?: string }; ntfy?: { url?: string; token?: string } }>(incoming: T, current: NotificationSettings): T {
  const out = { ...incoming };
  const restore = (v: string | undefined, real: string | undefined) => {
    if (!isMasked(v)) return v;
    if (v === maskSecret(real)) return real;
    throw new EditedMaskError();
  };
  if (out.telegram) out.telegram = { ...out.telegram, botToken: restore(out.telegram.botToken, current.telegram.botToken) };
  if (out.ntfy && out.ntfy.token !== undefined) {
    const originMatches = !out.ntfy.url || sameOrigin(out.ntfy.url, current.ntfy.url);
    out.ntfy = {
      ...out.ntfy,
      token: originMatches ? restore(out.ntfy.token, current.ntfy.token) : isMasked(out.ntfy.token) ? '' : out.ntfy.token,
    };
  }
  return out;
}

const NOTIFICATIONS_KEY = 'notifications.config';

const DEFAULTS: NotificationSettings = {
  ntfy: {
    enabled: false,
    url: 'https://ntfy.sh',
    topic: 'vigiarr',
    casaTopic: '',
    minLevel: 'grave',
  },
  telegram: {
    enabled: false,
    botToken: '',
    chatId: '',
    casaChatId: '',
    minLevel: 'grave',
  },
  categories: {
    seguridadCasa: true,
    mantenimientoCasa: false,
    docker: true,
    servidor: true,
    actualizaciones: false,
    multimedia: false,
  },
  overrides: {
    containers: {},
    devices: {},
    disks: {},
  },
  thresholds: {
    diskWarningPercent: 85,
    diskCriticalPercent: 95,
    batteryWarningPercent: 15,
    batteryCriticalPercent: 5,
    ramCriticalPercent: 95,
    cpuWarningPercent: 92,
  },
  gracePeriods: {
    containerDowntimeMinutes: 2,
    resourceSpikeMinutes: 3,
  },
  mediaAlerts: DEFAULT_MEDIA_ALERTS,
  dailySummary: {
    enabled: false,
    time: '21:00',
    includeEnergy: true,
    includeServer: true,
    includeDocker: true,
    includeCameras: true,
    includeUptime: true,
  },
  notifyResolution: true,
  quietHoursEnabled: false,
  quietHoursStart: '23:00',
  quietHoursEnd: '07:00',
  bypassQuietForCritical: true,
};

/**
 * Notification settings with the tokens in clear text. Tokens are stored encrypted with `key`
 * (VIGIARR_SECRET_KEY); without `key` only the ones that are still unencrypted can be read.
 */
export function getNotificationSettings(db: Db, key?: Buffer): NotificationSettings {
  try {
    const row = db.select().from(settings).where(eq(settings.key, NOTIFICATIONS_KEY)).get();
    if (row && row.value && typeof row.value === 'object') {
      const parsed = NotificationSettingsSchema.safeParse(row.value);
      if (parsed.success) {
        const d = parsed.data;
        return {
          ...d,
          telegram: { ...d.telegram, botToken: open(d.telegram.botToken, key) ?? '' },
          ntfy: { ...d.ntfy, ...(d.ntfy.token ? { token: open(d.ntfy.token, key) } : {}) },
        };
      }
    }
  } catch {
    /* fall back to default values */
  }
  return DEFAULTS;
}

export function saveNotificationSettings(db: Db, patch: Partial<NotificationSettings>, key?: Buffer): NotificationSettings {
  const current = getNotificationSettings(db, key);
  const updated = NotificationSettingsSchema.parse({
    ...current,
    ...patch,
    ntfy: patch.ntfy ? { ...current.ntfy, ...patch.ntfy } : current.ntfy,
    telegram: patch.telegram ? { ...current.telegram, ...patch.telegram } : current.telegram,
    categories: patch.categories ? { ...current.categories, ...patch.categories } : current.categories,
    overrides: patch.overrides ? {
      containers: patch.overrides.containers !== undefined ? patch.overrides.containers : current.overrides.containers,
      devices: patch.overrides.devices !== undefined ? patch.overrides.devices : current.overrides.devices,
      disks: patch.overrides.disks !== undefined ? patch.overrides.disks : current.overrides.disks,
    } : current.overrides,
    thresholds: patch.thresholds ? { ...current.thresholds, ...patch.thresholds } : current.thresholds,
    gracePeriods: patch.gracePeriods ? { ...current.gracePeriods, ...patch.gracePeriods } : current.gracePeriods,
    mediaAlerts: patch.mediaAlerts ? { ...current.mediaAlerts, ...patch.mediaAlerts } : current.mediaAlerts,
  });

  const stored = {
    ...updated,
    telegram: { ...updated.telegram, botToken: seal(updated.telegram.botToken, key) ?? '' },
    ntfy: { ...updated.ntfy, ...(updated.ntfy.token ? { token: seal(updated.ntfy.token, key) } : {}) },
  };
  db.insert(settings)
    .values({ key: NOTIFICATIONS_KEY, value: stored })
    .onConflictDoUpdate({ target: settings.key, set: { value: stored } })
    .run();

  return updated;
}

