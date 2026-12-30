import { z } from 'zod';

export const ROLES = ['admin', 'family'] as const;
export type Role = (typeof ROLES)[number];

/** Activity categories that the administrator can open or close to family members (Settings › Users). */
export const ACTIVITY_CATEGORIES = ['casa', 'multimedia', 'docker', 'proyectos', 'servidor'] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export const THEMES = ['auto', 'nordic', 'soft-ui', 'noche', 'ambar', 'tesla-negro', 'grafito'] as const;
export type ThemeId = (typeof THEMES)[number];

/** Panel languages (a single one for the whole installation, chosen by the administrator). The first one is that of a new installation. */
export const LANGUAGES = ['en', 'es'] as const;
export type Language = (typeof LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = 'en';

export const AI_SERVICES = ['ollama', 'openai', 'claude', 'gemini', 'openrouter', 'opencode'] as const;
export type AiServiceId = (typeof AI_SERVICES)[number];

export const AI_PROVIDERS = ['auto', 'ollama', 'openai', 'claude', 'gemini', 'openrouter', 'opencode', 'offline'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** What an AI generation consumes (sum of all its calls). */
export interface AiUsage {
  /** What was sent: context + request (sum of the calls). */
  contextTokens: number;
  /** The answer only, without the reasoning. */
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  calls: number;
  seconds: number;
  /** Only where it is reliable (OpenRouter). */
  costUsd?: number;
  costNote?: string;
  /** Some figure is estimated (the provider did not supply it): it is rendered with “≈”. */
  estimated?: boolean;
}

export const SERVICES = [
  'seerr',
  'radarr',
  'sonarr',
  'prowlarr',
  'cleanuparr',
  'jellyfin',
  'plex',
  'glances',
  'docker',
  'transmission',
  'qbittorrent',
  'sabnzbd',
  'homeassistant',
  'mqtt',
  'adguard',
  'pihole',
  'wg_easy',
  'tailscale',
  'ollama',
  'openai',
  'claude',
  'gemini',
  'openrouter',
  /** OpenCode Go: subscription to open models with an OpenAI-compatible API. */
  'opencode',
] as const;
export type ServiceId = (typeof SERVICES)[number];

export const WolDeviceSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  mac: z.string().trim().regex(/^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i, 'invalid_mac'),
  broadcastIp: z.string().trim().max(64).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  hostToCheck: z.string().trim().max(128).optional(),
});
export type WolDevice = z.infer<typeof WolDeviceSchema>;

export const AiConfigSchema = z.object({
  provider: z.enum(AI_PROVIDERS).default('auto'),
  model: z.string().default(''),
});
export type AiConfig = z.infer<typeof AiConfigSchema>;

export const USER_MODULES = ['docker', 'servidor', 'multimedia', 'casa'] as const;
export type UserModule = (typeof USER_MODULES)[number];

export const UserPermissionsSchema = z.object({
  modules: z.array(z.enum(USER_MODULES)).optional(),
  canControlDocker: z.boolean().optional(),
  canManageDownloads: z.boolean().optional(),
  allowedZones: z.array(z.string()).nullable().optional(),
  allowedCameras: z.array(z.string()).nullable().optional(),
});
export type UserPermissions = z.infer<typeof UserPermissionsSchema>;

export interface PublicUser {
  id: number;
  username: string;
  role: Role;
  theme: ThemeId;
  totpEnabled: boolean;
  seerrUserId: number | null;
  permissions?: UserPermissions | null;
}

export const MIN_PASSWORD_LENGTH = 10;

// ========================================================
// MULTIMEDIA MODULE SCHEMAS & TYPES
// ========================================================

export const DownloadPrioritySchema = z.enum(['high', 'normal', 'low']);
export type DownloadPriority = z.infer<typeof DownloadPrioritySchema>;

export const DownloadStatusSchema = z.enum(['downloading', 'paused', 'queued', 'seeding', 'completed']);
export type DownloadStatus = z.infer<typeof DownloadStatusSchema>;

export const DownloadItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  client: z.enum(['radarr', 'sonarr', 'transmission', 'qbittorrent', 'sabnzbd']),
  progress: z.number().min(0).max(100),
  speedBytesPerSec: z.number().min(0),
  etaSeconds: z.number().min(0),
  status: DownloadStatusSchema,
  priority: DownloadPrioritySchema,
  protocol: z.enum(['torrent', 'usenet']).optional(),
  sizeFormatted: z.string().optional(),
  downloadedFormatted: z.string().optional(),
  downloadedBytes: z.number().min(0).optional(),
  totalBytes: z.number().min(0).optional(),
  rawTitle: z.string().optional(),
  downloadId: z.string().optional(),
  /** Radarr or Sonarr flag it with a warning or error (blocked import, failed download…), with the reason in Spanish. */
  problem: z.object({ level: z.enum(['warning', 'error']), message: z.string(), /** Who flags it (with Transmission in between, it cannot be known from the client). */ source: z.enum(['radarr', 'sonarr']).optional() }).optional(),
});
export type DownloadItem = z.infer<typeof DownloadItemSchema>;

export const CalendarItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  episodeInfo: z.string(),
  airDate: z.string(),
  dayLabel: z.string(),
  /** Airs today (structured, so the UI does not parse `dayLabel`). */
  isToday: z.boolean().optional(),
  thumb: z.string(),
  client: z.enum(['radarr', 'sonarr']),
  inLibrary: z.boolean(),
});
export type CalendarItem = z.infer<typeof CalendarItemSchema>;

export const MediaItemSpecsSchema = z.object({
  resolution: z.string(),
  codec: z.string(),
  audio: z.string(),
  size: z.string(),
});
export type MediaItemSpecs = z.infer<typeof MediaItemSpecsSchema>;

export const MediaItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  year: z.number(),
  type: z.enum(['movie', 'tv']),
  poster: z.string(),
  rating: z.number(),
  isWatched: z.boolean().optional(),
  episodesCount: z.number().optional(),
  specs: MediaItemSpecsSchema.optional(),
  trailerKey: z.string().optional(),
  trailerKeys: z.array(z.string()).optional(),
  overview: z.string().optional(),
  addedAt: z.string().optional(),
  addedLabel: z.string().optional(),
  releaseDate: z.string().optional(),
  releaseLabel: z.string().optional(),
  webUrl: z.string().optional(),
  streamUrl: z.string().optional(),
  mediaSource: z.enum(['jellyfin', 'plex', 'radarr', 'sonarr']).optional(),
  tmdbId: z.number().optional(),
  jellyfinUrl: z.string().optional(),
  plexUrl: z.string().optional(),
  radarrUrl: z.string().optional(),
  sonarrUrl: z.string().optional(),
  seerrUrl: z.string().optional(),
  genres: z.array(z.string()).optional(),
  hasFile: z.boolean().optional(),
});
export type MediaItem = z.infer<typeof MediaItemSchema>;

export const SeerrDiscoverItemSchema = z.object({
  id: z.string(),
  tmdbId: z.number(),
  title: z.string(),
  year: z.number(),
  type: z.enum(['movie', 'tv']),
  poster: z.string(),
  overview: z.string(),
  status: z.enum(['available', 'requested', 'not_requested']),
  trailerKey: z.string().optional(),
  trailerKeys: z.array(z.string()).optional(),
  releaseDate: z.string().optional(),
  releaseLabel: z.string().optional(),
  /** Already released (structured, next to `releaseLabel`). */
  released: z.boolean().optional(),
  rating: z.number().optional(),
  libraryItemId: z.string().optional(),
  seerrUrl: z.string().optional(),
  genres: z.array(z.string()).optional(),
});
export type SeerrDiscoverItem = z.infer<typeof SeerrDiscoverItemSchema>;

/** A broken-down Cleanuparr counter: total and how many for each reason (`label` already in Spanish). */
export const CleanuparrBreakdownSchema = z.object({
  total: z.number(),
  items: z.array(z.object({ key: z.string(), label: z.string(), count: z.number() })),
});
export type CleanuparrBreakdown = z.infer<typeof CleanuparrBreakdownSchema>;

/** A scheduled Cleanuparr job (queue cleaner, malware blocker…). */
export const CleanuparrJobSchema = z.object({
  id: z.string(),
  /** Name in Spanish. */
  label: z.string(),
  total: z.number(),
  completed: z.number(),
  failed: z.number(),
  lastRunAt: z.string().nullable().optional(),
  nextRunAt: z.string().nullable().optional(),
});
export type CleanuparrJob = z.infer<typeof CleanuparrJobSchema>;

/** Health of a download client or an Arr instance according to Cleanuparr. */
export const CleanuparrHealthItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  kind: z.enum(['download', 'arr']),
  isHealthy: z.boolean(),
  errorMessage: z.string().nullable().optional(),
  lastChecked: z.string().nullable().optional(),
});
export type CleanuparrHealthItem = z.infer<typeof CleanuparrHealthItemSchema>;

/**
 * What we know about Cleanuparr. `orphanCount`, `lastMessage` and `lastRunAt` are the usual ones; the rest (`live`,
 * `removals`…) only comes if real data was read from `/api/v2/stats`. No titles: Cleanuparr only provides counters.
 */
export const CleanuparrNoticeSchema = z.object({
  orphanCount: z.number(),
  lastMessage: z.string(),
  lastRunAt: z.number().optional(),
  /** Real Cleanuparr data (not sample data). */
  live: z.boolean().optional(),
  /** Configured but could not be read (no key, down…): the reason, in Spanish. */
  error: z.string().optional(),
  /** Counter window in hours (sliding: counters can go down as events expire). */
  timeframeHours: z.number().optional(),
  removals: CleanuparrBreakdownSchema.optional(),
  cleaned: CleanuparrBreakdownSchema.optional(),
  strikes: CleanuparrBreakdownSchema.extend({ recovered: z.number().optional() }).optional(),
  jobs: z.array(CleanuparrJobSchema).optional(),
  health: z.array(CleanuparrHealthItemSchema).optional(),
});
export type CleanuparrNotice = z.infer<typeof CleanuparrNoticeSchema>;

/** A download that Radarr or Sonarr discarded (`downloadFailed` event in their history). */
export const DownloadFailureSchema = z.object({
  /** Unique per source: “radarr:123”. */
  id: z.string(),
  title: z.string(),
  reason: z.string(),
  source: z.enum(['Radarr', 'Sonarr']),
  at: z.number(),
});
export type DownloadFailure = z.infer<typeof DownloadFailureSchema>;

export const MediaOverviewResponseSchema = z.object({
  downloads: z.array(DownloadItemSchema),
  calendar: z.array(CalendarItemSchema),
  recentlyAdded: z.array(MediaItemSchema),
  trending: z.array(SeerrDiscoverItemSchema),
  popular: z.array(SeerrDiscoverItemSchema),
  upcomingMovies: z.array(SeerrDiscoverItemSchema),
  upcomingSeries: z.array(SeerrDiscoverItemSchema),
  cleanuparr: CleanuparrNoticeSchema,
  /** Discarded downloads according to the Radarr and Sonarr history (the 50 most recent). */
  failures: z.array(DownloadFailureSchema).optional(),
  seerrUrl: z.string().optional(),
  jellyfinUrl: z.string().optional(),
  plexUrl: z.string().optional(),
  radarrUrl: z.string().optional(),
  sonarrUrl: z.string().optional(),
  transmissionUrl: z.string().optional(),
  qbittorrentUrl: z.string().optional(),
  sabnzbdUrl: z.string().optional(),
  prowlarrUrl: z.string().optional(),
});
export type MediaOverviewResponse = z.infer<typeof MediaOverviewResponseSchema>;

export const SeerrUserSchema = z.object({
  id: z.number(),
  displayName: z.string(),
  email: z.string().optional(),
  avatar: z.string().optional(),
});
export type SeerrUser = z.infer<typeof SeerrUserSchema>;

export const SeerrRequestItemSchema = z.object({
  id: z.number(),
  status: z.number(),
  mediaType: z.enum(['movie', 'tv']),
  tmdbId: z.number(),
  title: z.string(),
  poster: z.string().optional(),
  year: z.number().optional(),
  requestedBy: z.object({
    id: z.number(),
    displayName: z.string(),
  }),
  createdAt: z.string(),
  canCancel: z.boolean().optional(),
  canModerate: z.boolean().optional(),
});
export type SeerrRequestItem = z.infer<typeof SeerrRequestItemSchema>;

export const MediaSearchResponseSchema = z.object({
  library: z.array(MediaItemSchema),
  seerr: z.array(SeerrDiscoverItemSchema),
});
export type MediaSearchResponse = z.infer<typeof MediaSearchResponseSchema>;

// ========================================================
// ALERTS MODULE SCHEMAS & TYPES
// ========================================================

export const AlertLevelSchema = z.enum(['critico', 'grave', 'aviso', 'info']);
export type AlertLevel = z.infer<typeof AlertLevelSchema>;

export const AlertSourceSchema = z.enum(['casa', 'servidor', 'docker', 'media']);
export type AlertSource = z.infer<typeof AlertSourceSchema>;

export const AlertQuickActionSchema = z.object({
  label: z.string(),
  icon: z.string().optional(),
  endpoint: z.string(),
  method: z.enum(['POST', 'PUT', 'DELETE']).default('POST'),
  body: z.any().optional(),
  confirmTitle: z.string().optional(),
});
export type AlertQuickAction = z.infer<typeof AlertQuickActionSchema>;

export const PriorityLevelSchema = z.enum(['vital', 'estandar', 'silenciado']);
export type PriorityLevel = z.infer<typeof PriorityLevelSchema>;

export const NotificationOverridesSchema = z.object({
  containers: z.record(z.string(), PriorityLevelSchema).default({}),
  devices: z.record(z.string(), PriorityLevelSchema).default({}),
  disks: z.record(z.string(), PriorityLevelSchema).default({}),
});
export type NotificationOverrides = z.infer<typeof NotificationOverridesSchema>;

export const NotificationThresholdsSchema = z.object({
  diskWarningPercent: z.number().min(50).max(99).default(85),
  diskCriticalPercent: z.number().min(60).max(100).default(95),
  batteryWarningPercent: z.number().min(1).max(50).default(15),
  batteryCriticalPercent: z.number().min(1).max(20).default(5),
  ramCriticalPercent: z.number().min(70).max(99).default(95),
  cpuWarningPercent: z.number().min(50).max(99).default(92),
});
export type NotificationThresholds = z.infer<typeof NotificationThresholdsSchema>;

export const NotificationGracePeriodsSchema = z.object({
  containerDowntimeMinutes: z.number().min(0).max(30).default(2),
  resourceSpikeMinutes: z.number().min(0).max(30).default(3),
});
export type NotificationGracePeriods = z.infer<typeof NotificationGracePeriodsSchema>;

export const AlertItemSchema = z.object({
  id: z.string(),
  level: AlertLevelSchema,
  source: AlertSourceSchema,
  title: z.string(),
  detail: z.string(),
  timestamp: z.number(),
  icon: z.string(),
  href: z.string().optional(),
  actionLabel: z.string().optional(),
  entityId: z.string().optional(),
  priorityOverride: PriorityLevelSchema.optional(),
  dismissible: z.boolean().optional(),
  quickAction: AlertQuickActionSchema.optional(),
  /** Camera snapshot of the alert (authenticated route). */
  photoUrl: z.string().optional(),
  /** Single-use buttons of the alert (those still pending). */
  buttons: z.array(z.object({ id: z.string(), label: z.string(), icon: z.string().optional() })).optional(),
  /** When the pending buttons expire. */
  buttonsExpireAt: z.number().optional(),
  /** What was done with the buttons (“Opened by Carlos at 18:03”) or that they expired. */
  buttonsNote: z.string().optional(),
  /** true if the last line of `buttonsNote` is “the buttons expired” (the web app renders it dimmed). */
  buttonsExpired: z.boolean().optional(),
  /** Name of the device or container the alert refers to (to group alerts of the same kind without touching the title). */
  subject: z.string().optional(),
  /** Link buttons of the alert (they do not expire). */
  links: z.array(z.object({ label: z.string(), url: z.string() })).optional(),
  /** External channels that received this alert (e.g. Telegram, ntfy). */
  notifiedChannels: z.array(z.enum(['telegram', 'ntfy'])).optional(),
});
export type AlertItem = z.infer<typeof AlertItemSchema>;

export const AlertsSummarySchema = z.object({
  total: z.number(),
  criticos: z.number(),
  graves: z.number(),
  avisos: z.number(),
  info: z.number(),
  alerts: z.array(AlertItemSchema),
});
export type AlertsSummary = z.infer<typeof AlertsSummarySchema>;

// ========================================================
// NOTIFICATIONS MODULE SCHEMAS & TYPES
// ========================================================

export const NotificationCategoriesSchema = z.object({
  seguridadCasa: z.boolean().default(true),
  mantenimientoCasa: z.boolean().default(false),
  docker: z.boolean().default(true),
  servidor: z.boolean().default(true),
  actualizaciones: z.boolean().default(false),
  multimedia: z.boolean().default(false),
});
export type NotificationCategories = z.infer<typeof NotificationCategoriesSchema>;

/** A media alert type: it can be turned off and carries its priority level. */
export const MediaAlertRuleSchema = z.object({
  enabled: z.boolean(),
  level: PriorityLevelSchema,
});
export type MediaAlertRule = z.infer<typeof MediaAlertRuleSchema>;

export const MEDIA_ALERT_TYPES = ['removed', 'cleaned', 'strikes', 'failed', 'unhealthy', 'job', 'orphans'] as const;
export type MediaAlertType = (typeof MEDIA_ALERT_TYPES)[number];

/** Factory defaults for the Cleanuparr and failed-download alerts (Settings › Notifications). */
export const DEFAULT_MEDIA_ALERTS: Record<MediaAlertType, MediaAlertRule> = {
  removed: { enabled: true, level: 'estandar' },
  cleaned: { enabled: true, level: 'silenciado' },
  strikes: { enabled: true, level: 'silenciado' },
  failed: { enabled: true, level: 'vital' },
  unhealthy: { enabled: true, level: 'vital' },
  job: { enabled: true, level: 'estandar' },
  orphans: { enabled: true, level: 'estandar' },
};

export const MediaAlertsSchema = z.object({
  removed: MediaAlertRuleSchema.default(DEFAULT_MEDIA_ALERTS.removed),
  cleaned: MediaAlertRuleSchema.default(DEFAULT_MEDIA_ALERTS.cleaned),
  strikes: MediaAlertRuleSchema.default(DEFAULT_MEDIA_ALERTS.strikes),
  failed: MediaAlertRuleSchema.default(DEFAULT_MEDIA_ALERTS.failed),
  unhealthy: MediaAlertRuleSchema.default(DEFAULT_MEDIA_ALERTS.unhealthy),
  job: MediaAlertRuleSchema.default(DEFAULT_MEDIA_ALERTS.job),
  orphans: MediaAlertRuleSchema.default(DEFAULT_MEDIA_ALERTS.orphans),
});
export type MediaAlerts = z.infer<typeof MediaAlertsSchema>;

export const NtfyConfigSchema = z.object({
  enabled: z.boolean().default(false),
  url: z.string().default('https://ntfy.sh'),
  topic: z.string().default('vigiarr'),
  casaTopic: z.string().optional(),
  token: z.string().optional(),
  minLevel: AlertLevelSchema.default('grave'),
});
export type NtfyConfig = z.infer<typeof NtfyConfigSchema>;

export const TelegramConfigSchema = z.object({
  enabled: z.boolean().default(false),
  botToken: z.string().default(''),
  chatId: z.string().default(''),
  casaChatId: z.string().optional(),
  minLevel: AlertLevelSchema.default('grave'),
});
export type TelegramConfig = z.infer<typeof TelegramConfigSchema>;

export const DailySummaryConfigSchema = z.object({
  enabled: z.boolean().default(false),
  time: z.string().regex(/^\d{2}:\d{2}$/).default('21:00'),
  includeEnergy: z.boolean().default(true),
  includeServer: z.boolean().default(true),
  includeDocker: z.boolean().default(true),
  includeCameras: z.boolean().default(true),
  includeUptime: z.boolean().default(true),
});
export type DailySummaryConfig = z.infer<typeof DailySummaryConfigSchema>;

export const NotificationSettingsSchema = z.object({
  ntfy: NtfyConfigSchema.default({
    enabled: false,
    url: 'https://ntfy.sh',
    topic: 'vigiarr',
    minLevel: 'grave',
  }),
  telegram: TelegramConfigSchema.default({
    enabled: false,
    botToken: '',
    chatId: '',
    minLevel: 'grave',
  }),
  categories: NotificationCategoriesSchema.default({
    seguridadCasa: true,
    mantenimientoCasa: false,
    docker: true,
    servidor: true,
    actualizaciones: false,
    multimedia: false,
  }),
  overrides: NotificationOverridesSchema.default({
    containers: {},
    devices: {},
    disks: {},
  }),
  thresholds: NotificationThresholdsSchema.default({
    diskWarningPercent: 85,
    diskCriticalPercent: 95,
    batteryWarningPercent: 15,
    batteryCriticalPercent: 5,
    ramCriticalPercent: 95,
    cpuWarningPercent: 92,
  }),
  gracePeriods: NotificationGracePeriodsSchema.default({
    containerDowntimeMinutes: 2,
    resourceSpikeMinutes: 3,
  }),
  /** Cleanuparr and failed-download alerts: switch and level for each type. */
  mediaAlerts: MediaAlertsSchema.default(DEFAULT_MEDIA_ALERTS),
  dailySummary: DailySummaryConfigSchema.default({
    enabled: false,
    time: '21:00',
    includeEnergy: true,
    includeServer: true,
    includeDocker: true,
    includeCameras: true,
    includeUptime: true,
  }),
  notifyResolution: z.boolean().default(true),
  quietHoursEnabled: z.boolean().default(false),
  quietHoursStart: z.string().default('23:00'),
  quietHoursEnd: z.string().default('07:00'),
  bypassQuietForCritical: z.boolean().default(true),
});
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;

// ========================================================
// AUTOMATIONS & RULES MODULE SCHEMAS & TYPES
// ========================================================

export const RuleCategorySchema = z.enum(['casa', 'seguridad', 'servidor', 'docker', 'media', 'hibrido']);
export type RuleCategory = z.infer<typeof RuleCategorySchema>;

export const RuleTriggerDomainSchema = z.enum(['casa', 'docker', 'servidor', 'media', 'schedule']);
export type RuleTriggerDomain = z.infer<typeof RuleTriggerDomainSchema>;

export const RuleTriggerSchema = z.object({
  domain: RuleTriggerDomainSchema,
  event: z.string(), // e.g. 'state_changed', 'everyone_away', 'someone_home', 'container_down', 'disk_threshold', 'media_imported', 'jellyfin_item_added', 'interval', 'time', 'cron'
  intervalSeconds: z.number().min(1).optional(),
  intervalMinutes: z.number().min(1).optional(),
  cron: z.string().optional(),
  /** For “time” (At a time): “HH:MM” in the server's time zone. */
  at: z.string().optional(),
  /** For “time”: days of the week on which it fires (1 = Monday … 7 = Sunday); empty = all. */
  weekdays: z.array(z.number()).optional(),
  /** For state_changed, like “for” in Home Assistant: the new state has to hold for this many minutes. */
  forMinutes: z.number().min(0).max(1440).optional(),
  entityId: z.string().optional(),
  /** sun: “sunrise” or “sunset”, with an offset in minutes (negative = before). */
  sunEvent: z.enum(['sunrise', 'sunset']).optional(),
  offsetMinutes: z.number().min(-720).max(720).optional(),
  /** numeric_state: fires when the value goes above `above` and/or below `below`. */
  above: z.number().optional(),
  below: z.number().optional(),
  /** For state_changed (old form): state that fires it (default on/open/active). */
  state: z.string().optional(),
  /** For state_changed, as in Home Assistant: source and target state; “*” or empty = any. */
  from: z.string().optional(),
  to: z.string().optional(),
  containerName: z.string().optional(),
  mount: z.string().optional(),
  threshold: z.number().optional(),
  /** camera_detection: ONVIF detection kind ('any' | 'motion' | 'person' | 'vehicle' | 'line' | 'intrusion' | 'tamper'). */
  detectionKind: z.enum(['any', 'motion', 'person', 'vehicle', 'line', 'intrusion', 'tamper']).optional(),
  /** uptime_down / uptime_up: optional specific monitor id (empty = any monitor). */
  monitorId: z.string().optional(),
  mediaSource: z.enum(['jellyfin', 'plex', 'radarr', 'sonarr', 'any']).optional(),
  mediaType: z.enum(['movie', 'tv', 'all']).optional(),
});
export type RuleTrigger = z.infer<typeof RuleTriggerSchema>;

export const RuleConditionSchema = z.object({
  type: z.enum(['presence', 'time_range', 'device_state', 'container_state', 'disk_percent', 'sun', 'numeric_state', 'custom']),
  /** device_state: entity_id of the device. presence: everyone_away. */
  target: z.string().optional(),
  operator: z.enum(['==', '!=', '>', '<', '>=', '<=', 'is_true', 'is_false', 'contains']).default('=='),
  /** device_state: Home Assistant state (on, off, open, cool…). disk_percent: the percentage. */
  value: z.any().optional(),
  /** time_range: start and end “HH:MM” (may cross midnight). */
  after: z.string().optional(),
  before: z.string().optional(),
  /** time_range: days of the week (1 = Monday … 7 = Sunday); empty = all. */
  weekdays: z.array(z.number()).optional(),
  /** numeric_state: the value of the `target` sensor is above and/or below. */
  above: z.number().optional(),
  below: z.number().optional(),
});
export type RuleCondition = z.infer<typeof RuleConditionSchema>;

/** Home device action (the closed list the panel uses). */
export const CasaActionSchema = z.object({
  entityId: z.string(),
  action: z.enum(['turn_on', 'turn_off', 'toggle', 'open', 'close', 'stop', 'lights_off', 'brightness', 'position', 'mode', 'temperature', 'activate', 'preset', 'fan', 'swing']),
  /** brightness and position: 0-100; mode: climate mode (cool, heat…); temperature: degrees; preset, fan and swing: one of the modes the appliance declares. */
  value: z.union([z.number(), z.string()]).optional(),
  /** With action “mode”: also sets this temperature (done after changing the mode). */
  temperature: z.number().optional(),
});
export type CasaAction = z.infer<typeof CasaActionSchema>;

/** What a notification button does: a device action, Docker op, camera motion toggle, media torrent toggle, open a link, or nothing (just remove the buttons). */
export const ButtonDoSchema = z.union([
  z.object({ kind: z.literal('dismiss') }),
  /** Open a link (accepts {{variables}}; empty = Vigiarr's public address). It does not go through Vigiarr: it does not expire nor count as a press. */
  z.object({ kind: z.literal('link'), url: z.string() }),
  CasaActionSchema.extend({ kind: z.literal('casa') }),
  z.object({ kind: z.literal('docker'), container: z.string().min(1), op: z.enum(['start', 'stop', 'restart']) }),
  z.object({ kind: z.literal('camera_motion'), scope: z.enum(['indoor', 'outdoor', 'all', 'camera']), cameraId: z.string().optional(), enabled: z.boolean() }),
  z.object({ kind: z.literal('media_torrents'), pause: z.boolean() }),
]);
export type ButtonDo = z.infer<typeof ButtonDoSchema>;

/** A notification button (Telegram, ntfy or Alert): it is pressed once and, if there is a `then`, it is replaced by another. */
export const NotificationButtonSchema = z.object({
  label: z.string().max(60),
  do: ButtonDoSchema,
  then: z.object({ label: z.string().max(60), do: ButtonDoSchema }).optional(),
});
export type NotificationButton = z.infer<typeof NotificationButtonSchema>;

/** Image (camera or poster) and buttons supported by the Telegram, ntfy and Alert actions. */
const notifyExtras = {
  /** Home Assistant camera (camera.*): the snapshot of the moment is sent. */
  camera: z.string().optional(),
  /** Poster of the movie or series from the Media trigger (downloaded on the server and uploaded). Mutually exclusive with `camera`. */
  poster: z.boolean().optional(),
  buttons: z.array(NotificationButtonSchema).max(3).optional(),
  /** Minutes the buttons last (default 10). */
  buttonTtlMinutes: z.number().int().min(1).max(1440).optional(),
};

const RuleActionObject = z.object({
  type: z.enum([
    'alert',
    'telegram',
    'casa_action',
    'camera_motion',
    'docker_restart',
    'docker_stop',
    'docker_start',
    'media_pause_torrents',
    'media_resume_torrents',
    'cleanup_run',
    'ntfy',
    'delay',
    'webhook',
    'wol_wake',
  ]),
  /** For `wol_wake`: Wake-on-LAN device id from settings.wolDevices. */
  deviceId: z.string().optional(),
  /** For `delay`: wait asynchronously between actions (1..3600 seconds). */
  seconds: z.number().min(1).max(3600).optional(),
  /** For `webhook`: HTTP(S) target URL (supports {{variables}}). */
  url: z.string().optional(),
  /** For `webhook`: HTTP method (default POST). */
  method: z.enum(['GET', 'POST', 'PUT']).optional(),
  /** For `webhook`: optional body payload (supports {{variables}}). */
  body: z.string().optional(),
  alert: z
    .object({
      level: AlertLevelSchema.default('aviso'),
      title: z.string(),
      detail: z.string(),
      icon: z.string().optional(),
      ...notifyExtras,
    })
    .optional(),
  telegram: z
    .object({
      message: z.string(),
      chatId: z.string().optional(),
      /** Target chat: the regular Alerts one (default) or the Home one (Settings › Notifications). */
      target: z.enum(['avisos', 'casa']).optional(),
      /** Arrives without sound or vibration (disable_notification). */
      silent: z.boolean().optional(),
      ...notifyExtras,
    })
    .optional(),
  /** ntfy notification (server and topics from Settings › Notifications). */
  ntfy: z
    .object({
      message: z.string(),
      title: z.string().optional(),
      /** Target topic: the regular Alerts one (default) or the Home one. */
      target: z.enum(['avisos', 'casa']).optional(),
      priority: z.enum(['min', 'low', 'default', 'high', 'urgent']).optional(),
      /** ntfy tags: emojis by name (warning, tada…) or text. Maximum 5. */
      tags: z.array(z.string()).max(5).optional(),
      /** URL opened when the notification is clicked (accepts {{variables}}). */
      click: z.string().optional(),
      /** URL of an icon for the notification. */
      icon: z.string().optional(),
      markdown: z.boolean().optional(),
      ...notifyExtras,
    })
    .optional(),
  casa: CasaActionSchema.optional(),
  cameraMotion: z
    .object({
      scope: z.enum(['indoor', 'outdoor', 'all', 'camera']).default('indoor'),
      cameraId: z.string().optional(),
      enabled: z.boolean(),
    })
    .optional(),
  docker: z
    .object({
      containerName: z.string(),
      action: z.enum(['restart', 'start', 'stop']).default('restart'),
    })
    .optional(),
});
/**
 * Rules saved earlier had the Telegram link button in `telegram.button`:
 * it is now a “Buttons” button with “Open a link”.
 */
export const RuleActionSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== 'object') return raw;
  let obj = raw as Record<string, any>;
  // Normalize nested delay/webhook objects into flat fields if provided that way.
  if (obj.type === 'delay' && obj.delay && typeof obj.delay === 'object' && obj.seconds === undefined) {
    const { delay, ...rest } = obj;
    obj = { ...rest, seconds: delay.seconds };
  }
  if (obj.type === 'webhook' && obj.webhook && typeof obj.webhook === 'object' && obj.url === undefined) {
    const { webhook, ...rest } = obj;
    obj = { ...rest, url: webhook.url, method: webhook.method, body: webhook.body };
  }
  if (obj.type === 'webhook' && obj.method === undefined) {
    obj = { ...obj, method: 'POST' };
  }
  if (obj.type === 'wol_wake' && obj.wol && typeof obj.wol === 'object' && obj.deviceId === undefined) {
    const { wol, ...rest } = obj;
    obj = { ...rest, deviceId: wol.deviceId };
  }
  const b = obj?.telegram?.button;
  if (!obj.telegram || !('button' in obj.telegram)) return obj;
  const { button: _old, ...rest } = obj.telegram;
  const link = b?.label?.trim() ? [{ label: b.label, do: { kind: 'link', url: b.url ?? '' } }] : [];
  const buttons = [...link, ...(Array.isArray(rest.buttons) ? rest.buttons : [])].slice(0, 3);
  return { ...obj, telegram: { ...rest, ...(buttons.length ? { buttons } : {}) } };
}, RuleActionObject);
export type RuleAction = z.infer<typeof RuleActionObject>;

const AutomationRuleObject = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().default(''),
  category: RuleCategorySchema.default('hibrido'),
  enabled: z.boolean().default(true),
  aiGenerated: z.boolean().optional(),
  cooldownMinutes: z.number().min(0).max(1440).default(5),
  /** The rule fires on ANY of its triggers. */
  triggers: z.array(RuleTriggerSchema).default([]),
  conditions: z.array(RuleConditionSchema).default([]),
  actions: z.array(RuleActionSchema).default([]),
  yaml: z.string().optional(),
  lastTriggeredAt: z.number().optional(),
  triggerCount: z.number().default(0),
  createdAt: z.number().default(0),
  updatedAt: z.number().default(0),
});

/**
 * Rules saved earlier had a single `trigger`: they are read as `triggers: [trigger]`.
 * The result never carries `trigger`.
 */
export const AutomationRuleSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== 'object') return raw;
  const { trigger, ...rest } = raw as Record<string, unknown>;
  if (trigger && typeof trigger === 'object' && !Array.isArray((rest as { triggers?: unknown }).triggers)) return { ...rest, triggers: [trigger] };
  return rest;
}, AutomationRuleObject);
export type AutomationRule = z.infer<typeof AutomationRuleObject>;



