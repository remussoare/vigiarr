import { sqliteTable, text, integer, index, real, primaryKey } from 'drizzle-orm/sqlite-core';
import type { UserPermissions } from '@vigiarr/shared';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ['admin', 'family'] }).notNull(),
  theme: text('theme', { enum: ['auto', 'nordic', 'soft-ui', 'noche', 'ambar', 'tesla-negro', 'grafito'] }).notNull().default('auto'),
  totpSecretEnc: text('totp_secret_enc'),
  totpEnabled: integer('totp_enabled', { mode: 'boolean' }).notNull().default(false),
  /** Last accepted TOTP step: a code cannot be reused. */
  totpLastStep: integer('totp_last_step'),
  seerrUserId: integer('seerr_user_id'),
  permissions: text('permissions', { mode: 'json' }).$type<UserPermissions | null>(),
  createdAt: integer('created_at').notNull(),
});

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  totpPassed: integer('totp_passed', { mode: 'boolean' }).notNull().default(false),
  userAgent: text('user_agent'),
  ip: text('ip'),
  createdAt: integer('created_at').notNull(),
  lastSeenAt: integer('last_seen_at').notNull(),
});

export const connections = sqliteTable('connections', {
  service: text('service').primaryKey(),
  url: text('url').notNull(),
  apiKeyEnc: text('api_key_enc'),
  lastStatus: text('last_status', { enum: ['ok', 'error', 'unset'] }).notNull().default('unset'),
  lastError: text('last_error'),
  lastCheckedAt: integer('last_checked_at'),
});

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).notNull(),
});

export const auditLog = sqliteTable('audit_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id'),
  action: text('action').notNull(),
  target: text('target').notNull(),
  details: text('details', { mode: 'json' }),
  at: integer('at').notNull(),
});

export const loginAttempts = sqliteTable(
  'login_attempts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    key: text('key').notNull(),
    at: integer('at').notNull(),
  },
  (t) => ({ keyAt: index('login_attempts_key_at').on(t.key, t.at) }),
);

// ---- Plan 2: Server ----
export const metricsSamples = sqliteTable(
  'metrics_samples',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: integer('at').notNull(),
    res: text('res', { enum: ['raw', '5m'] }).notNull(),
    data: text('data', { mode: 'json' }).notNull(),
  },
  (t) => ({ resAt: index('metrics_res_at').on(t.res, t.at) }),
);

export const raidState = sqliteTable('raid_state', {
  device: text('device').primaryKey(),
  lastState: text('last_state'),
  lastCheckAt: integer('last_check_at'),
  lastCheckResult: text('last_check_result'),
});

export const smartState = sqliteTable('smart_state', {
  device: text('device').primaryKey(),
  counters: text('counters', { mode: 'json' }).notNull(),
  level: text('level'),
  at: integer('at').notNull(),
});

export const containerMeta = sqliteTable('container_meta', {
  name: text('name').primaryKey(),
  status: text('status', { enum: ['new', 'visible', 'hidden'] }).notNull(),
  important: integer('important', { mode: 'boolean' }).notNull().default(false),
  icon: text('icon'),
  url: text('url'),
  /** Custom links (the first is the main one); null = automatic. */
  links: text('links', { mode: 'json' }).$type<string[]>(),
  firstSeenAt: integer('first_seen_at').notNull(),
});

export const imageUpdates = sqliteTable('image_updates', {
  image: text('image').primaryKey(),
  localDigest: text('local_digest'),
  remoteDigest: text('remote_digest'),
  /** Build date of the local image (seconds) and its version (OCI label). */
  localCreated: integer('local_created'),
  localVersion: text('local_version'),
  /** Published build date (seconds) and published version (OCI label). */
  remoteCreated: integer('remote_created'),
  remoteVersion: text('remote_version'),
  status: text('status', { enum: ['up_to_date', 'available', 'unknown'] }).notNull(),
  checkedAt: integer('checked_at').notNull(),
});

export const updateBackups = sqliteTable('update_backups', {
  container: text('container').primaryKey(),
  imageRef: text('image_ref').notNull(),
  imageId: text('image_id').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const systemEvents = sqliteTable(
  'system_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    type: text('type').notNull(),
    target: text('target').notNull(),
    severity: text('severity', { enum: ['info', 'warning', 'critical'] }).notNull(),
    details: text('details', { mode: 'json' }),
    at: integer('at').notNull(),
  },
  (t) => ({ at: index('system_events_at').on(t.at) }),
);

export const maintenanceRuns = sqliteTable('maintenance_runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  task: text('task', { enum: ['smart_short', 'smart_long', 'raid_check', 'smart_read'] }).notNull(),
  target: text('target').notNull(),
  startedAt: integer('started_at').notNull(),
  finishedAt: integer('finished_at'),
  status: text('status', { enum: ['running', 'passed', 'failed', 'aborted', 'not_started', 'unknown'] }).notNull(),
  details: text('details', { mode: 'json' }),
});

/**
 * Activity center: panel actions with their steps (update, roll back, delete, clean up).
 * Steps are stored in order as [{label, at, ok}]; the last one with ok:null is the step in progress.
 * The history of scheduled tasks comes from `maintenance_runs` (it is not duplicated here).
 */
export const activityRuns = sqliteTable(
  'activity_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    kind: text('kind', { enum: ['update', 'rollback', 'delete', 'clean', 'project_build', 'project_deploy', 'project_operation', 'casa', 'media', 'recover', 'backup'] }).notNull(),
    /** container:jellyfin, image:…, volume:…, network:…, docker (cleanup), project:my-app. */
    target: text('target').notNull(),
    status: text('status', { enum: ['running', 'passed', 'failed'] }).notNull(),
    userId: integer('user_id'),
    /** Name of whoever launched it (or null = scheduled/system); stored so it does not depend on the user. */
    by: text('by'),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
    /** Error message if it failed. */
    error: text('error'),
    /** Extras for the history (e.g. {freedBytes} from a cleanup). */
    details: text('details', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    steps: text('steps', { mode: 'json' }).$type<{ label: string; at: number; ok: boolean | null }[] | null>(),
  },
  (t) => ({ startedAt: index('activity_runs_started_at').on(t.startedAt) }),
);

/**
 * Projects: persistent identity (UUID) independent of the visible name,
 * effective Compose name or filesystem path.
 */
export const projects = sqliteTable(
  'projects',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    displayName: text('display_name').notNull(),
    path: text('path').notNull(),
    composeProjectName: text('compose_project_name'),
    composeFile: text('compose_file'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ nameIdx: index('projects_name').on(t.name) }),
);


/** CPU and RAM of each container every 5 min (7 days), to detect abnormal usage and draw its history. */
export const containerSamples = sqliteTable(
  'container_samples',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    at: integer('at').notNull(),
    cpu: real('cpu').notNull(),
    mem: real('mem').notNull(),
  },
  (t) => ({ byName: index('container_samples_name_at').on(t.name, t.at) }),
);

// ---- Home (Home Assistant) ----
/** Admin settings for each device; whatever is not touched is decided automatically (see casa/catalog.ts). */
export const casaEntity = sqliteTable('casa_entity', {
  entityId: text('entity_id').primaryKey(),
  name: text('name'),
  kind: text('kind'),
  zone: text('zone'),
  hidden: integer('hidden'),
  sort: integer('sort'),
  seenAt: integer('seen_at').notNull(),
  /** 1 = the admin has already seen/added it (it stops being "new"). */
  added: integer('added').notNull().default(0),
});

/** Admin settings for each Home Assistant area (Vigiarr zone). */
export const casaZone = sqliteTable('casa_zone', {
  areaId: text('area_id').primaryKey(),
  /** Merge this area into another zone. */
  zoneId: text('zone_id'),
  floor: text('floor'),
  name: text('name'),
  icon: text('icon'),
  hidden: integer('hidden'),
  sort: integer('sort'),
});

// ---- Notification buttons (Telegram, ntfy, Alert) ----
/** Each single-use button of a message: it survives restarts and is pressed by only one person. */
export const notificationButtons = sqliteTable(
  'notification_buttons',
  {
    /** Random identifier: it is Telegram's callback_data and is signed in the ntfy link. */
    id: text('id').primaryKey(),
    /** Buttons of the same message: when one is pressed, the others are disabled. */
    groupId: text('group_id').notNull(),
    ruleId: text('rule_id').notNull(),
    ruleName: text('rule_name').notNull(),
    channel: text('channel', { enum: ['telegram', 'ntfy', 'alert'] }).notNull(),
    /** Telegram: chat and message. ntfy: topic. Alert: alert id. */
    chatId: text('chat_id'),
    messageId: integer('message_id'),
    topic: text('topic'),
    alertId: text('alert_id'),
    label: text('label').notNull(),
    /** What it does (ButtonDo) and, if any, the button that replaces it. */
    action: text('action', { mode: 'json' }).notNull(),
    then: text('then', { mode: 'json' }),
    /** Lifetime in minutes of the button that replaces it. */
    ttlMinutes: integer('ttl_minutes').notNull().default(10),
    /** Message data used to edit it: text, whether it has a photo, title, lines already done… */
    meta: text('meta', { mode: 'json' }),
    state: text('state', { enum: ['pending', 'done', 'failed', 'expired', 'cancelled', 'link'] }).notNull().default('pending'),
    /** Sentence describing what was done ("Opened by Carlos at 18:03") or the reason for the failure. */
    result: text('result'),
    pressedBy: text('pressed_by'),
    pressedAt: integer('pressed_at'),
    /** 1 = the message has already been left without buttons (edited or expired). */
    cleaned: integer('cleaned').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (t) => ({ byGroup: index('notification_buttons_group').on(t.groupId), byAlert: index('notification_buttons_alert').on(t.alertId), byState: index('notification_buttons_state').on(t.state, t.expiresAt) }),
);

// ---- Universal Git / Webhook / Polling Auto-Deploy per Docker Project ----
export const projectDeploys = sqliteTable(
  'project_deploys',
  {
    projectId: text('project_id').primaryKey(),
    projectName: text('project_name').notNull(),
    repoUrl: text('repo_url').notNull(),
    branch: text('branch').notNull().default('main'),
    strategy: text('strategy', { enum: ['git_compose', 'registry_image'] }).notNull().default('git_compose'),
    tokenEnc: text('token_enc'),
    registryUser: text('registry_user'),
    webhookEnabled: integer('webhook_enabled', { mode: 'boolean' }).notNull().default(false),
    webhookSecretEnc: text('webhook_secret_enc').notNull(),
    pollMode: text('poll_mode', { enum: ['off', 'watch', 'scheduled'] }).notNull().default('off'),
    pollMinutes: integer('poll_minutes'),
    pollHours: integer('poll_hours'),
    buildOnDeploy: integer('build_on_deploy', { mode: 'boolean' }).notNull().default(true),
    lastCommit: text('last_commit'),
    lastCommitMessage: text('last_commit_message'),
    lastCheckedAt: integer('last_checked_at'),
    lastDeployedAt: integer('last_deployed_at'),
    lastStatus: text('last_status', { enum: ['passed', 'failed', 'running'] }),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => ({ byName: index('project_deploys_name').on(t.projectName) }),
);

export const projectDeployRuns = sqliteTable(
  'project_deploy_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: text('project_id').notNull(),
    projectName: text('project_name').notNull(),
    trigger: text('trigger', { enum: ['manual', 'webhook', 'watch', 'scheduled'] }).notNull(),
    by: text('by'),
    commitSha: text('commit_sha'),
    commitMessage: text('commit_message'),
    status: text('status', { enum: ['running', 'passed', 'failed'] }).notNull(),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
    error: text('error'),
    log: text('log'),
  },
  (t) => ({ byProject: index('project_deploy_runs_project').on(t.projectId, t.startedAt) }),
);

// ---- Native ONVIF Cameras (with go2rtc live streaming & PTZ) ----
export const onvifCameras = sqliteTable('onvif_cameras', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  host: text('host').notNull(),
  port: integer('port').notNull().default(80),
  username: text('username').notNull().default(''),
  passwordEnc: text('password_enc'),
  zone: text('zone'),
  outdoor: integer('outdoor', { mode: 'boolean' }).notNull().default(false),
  manufacturer: text('manufacturer'),
  model: text('model'),
  profileToken: text('profile_token'),
  rtspMain: text('rtsp_main'),
  rtspSub: text('rtsp_sub'),
  snapshotUri: text('snapshot_uri'),
  ptzUri: text('ptz_uri'),
  ptzSupported: integer('ptz_supported', { mode: 'boolean' }).notNull().default(false),
  eventsUri: text('events_uri'),
  motionAlerts: integer('motion_alerts', { mode: 'boolean' }).notNull().default(true),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const onvifEvents = sqliteTable(
  'onvif_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    cameraId: text('camera_id').notNull(),
    cameraName: text('camera_name').notNull(),
    kind: text('kind').notNull(),
    topic: text('topic'),
    photoFile: text('photo_file'),
    clipFile: text('clip_file'),
    starred: integer('starred', { mode: 'boolean' }).notNull().default(false),
    clipBytes: integer('clip_bytes'),
    durationSec: integer('duration_sec'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('onvif_events_created_idx').on(t.createdAt), index('onvif_events_camera_idx').on(t.cameraId)],
);

// ---- External Services Uptime & SSL Monitors ----
export const uptimeMonitors = sqliteTable('uptime_monitors', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  kind: text('kind', { enum: ['http', 'tcp'] }).notNull().default('http'),
  expectedKeyword: text('expected_keyword'),
  retriesBeforeDown: integer('retries_before_down').notNull().default(1),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  allowLan: integer('allow_lan', { mode: 'boolean' }).notNull().default(false),
  intervalSec: integer('interval_sec').notNull().default(60),
  timeoutMs: integer('timeout_ms').notNull().default(8000),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  lastStatus: text('last_status').notNull().default('pending'),
  lastCode: integer('last_code'),
  lastLatencyMs: integer('last_latency_ms'),
  lastError: text('last_error'),
  sslDaysLeft: integer('ssl_days_left'),
  sslValidTo: integer('ssl_valid_to'),
  lastCheckedAt: integer('last_checked_at'),
  createdAt: integer('created_at').notNull(),
});

export const uptimeChecks = sqliteTable(
  'uptime_checks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    monitorId: text('monitor_id')
      .notNull()
      .references(() => uptimeMonitors.id, { onDelete: 'cascade' }),
    ok: integer('ok', { mode: 'boolean' }).notNull(),
    statusCode: integer('status_code'),
    latencyMs: integer('latency_ms'),
    checkedAt: integer('checked_at').notNull(),
  },
  (t) => [index('uptime_checks_monitor_at_idx').on(t.monitorId, t.checkedAt)],
);

export const uptimeDailyRollups = sqliteTable(
  'uptime_daily_rollups',
  {
    monitorId: text('monitor_id')
      .notNull()
      .references(() => uptimeMonitors.id, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    totalChecks: integer('total_checks').notNull().default(0),
    upChecks: integer('up_checks').notNull().default(0),
    avgLatencyMs: integer('avg_latency_ms'),
  },
  (t) => [primaryKey({ columns: [t.monitorId, t.day] })],
);

// ---- Automation Rule Execution History ----
export const ruleRuns = sqliteTable(
  'rule_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ruleId: text('rule_id').notNull(),
    ruleName: text('rule_name').notNull(),
    triggerInfo: text('trigger_info').notNull(),
    status: text('status', { enum: ['ok', 'error'] }).notNull(),
    durationMs: integer('duration_ms').notNull().default(0),
    detail: text('detail'),
    at: integer('at').notNull(),
  },
  (t) => [index('rule_runs_rule_at_idx').on(t.ruleId, t.at)],
);

// ---- Per-user media state (watched flags) ----
export const userMediaState = sqliteTable(
  'user_media_state',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mediaId: text('media_id').notNull(),
    watched: integer('watched', { mode: 'boolean' }).notNull().default(false),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.mediaId] }),
    index('user_media_state_user_idx').on(t.userId),
  ],
);

// ---- Vigiarr Vault: Scheduled Encrypted Backups ----
export const backupTargets = sqliteTable('backup_targets', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['local', 'webdav', 's3'] }).notNull(),
  /** AES-256-GCM encrypted JSON config (path / WebDAV creds / S3 creds / optional backupPassword). */
  configEnc: text('config_enc').notNull(),
  includeDb: integer('include_db', { mode: 'boolean' }).notNull().default(true),
  includeStacks: integer('include_stacks', { mode: 'boolean' }).notNull().default(true),
  volumes: text('volumes', { mode: 'json' }).$type<string[]>().notNull(),
  encryptArchive: integer('encrypt_archive', { mode: 'boolean' }).notNull().default(true),
  /** Hours between runs; null = manual only (e.g. 24 = daily, 168 = weekly). */
  scheduleHours: integer('schedule_hours'),
  retentionCount: integer('retention_count').notNull().default(7),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  lastRunAt: integer('last_run_at'),
  lastStatus: text('last_status', { enum: ['ok', 'error'] }),
  lastError: text('last_error'),
  createdAt: integer('created_at').notNull(),
});

export const backupRuns = sqliteTable(
  'backup_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    targetId: text('target_id')
      .notNull()
      .references(() => backupTargets.id, { onDelete: 'cascade' }),
    targetName: text('target_name').notNull(),
    status: text('status', { enum: ['running', 'passed', 'failed'] }).notNull(),
    filename: text('filename'),
    sizeBytes: integer('size_bytes'),
    encrypted: integer('encrypted', { mode: 'boolean' }).notNull().default(true),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
    error: text('error'),
  },
  (t) => [index('backup_runs_target_started_idx').on(t.targetId, t.startedAt)],
);

// ---- Web Push Subscriptions (VAPID RFC 8291) ----
export const pushSubscriptions = sqliteTable(
  'push_subscriptions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('push_subscriptions_user_idx').on(t.userId)],
);

// ---- One-Time Family / Admin Invites (QR / Link) ----
export const userInvites = sqliteTable(
  'user_invites',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    role: text('role', { enum: ['admin', 'family'] }).notNull().default('family'),
    seerrUserId: integer('seerr_user_id'),
    permissions: text('permissions', { mode: 'json' }).$type<UserPermissions | null>(),
    createdBy: integer('created_by').notNull(),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    usedByUserId: integer('used_by_user_id'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('user_invites_expires_idx').on(t.expiresAt)],
);

// ---- WebAuthn Passkeys (FIDO2 ES256) ----
export const passkeyCredentials = sqliteTable(
  'passkey_credentials',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    publicKeyPem: text('public_key_pem').notNull(),
    counter: integer('counter').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
  },
  (t) => [index('passkey_credentials_user_idx').on(t.userId)],
);
