import { randomUUID } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { backupRuns, backupTargets } from '../../db/schema.js';
import { decryptSecret, encryptSecret } from '../../crypto/secrets.js';
import type {
  BackupKind,
  BackupRunView,
  BackupTargetConfig,
  BackupTargetConfigPublic,
  BackupTargetView,
  BackupTargetWithSecrets,
  LocalBackupConfig,
  S3BackupConfig,
  WebDavBackupConfig,
} from './types.js';

type TargetRow = typeof backupTargets.$inferSelect;
type RunRow = typeof backupRuns.$inferSelect;

function sanitizeConfig(kind: BackupKind, raw: BackupTargetConfig): BackupTargetConfigPublic {
  if (kind === 'local') {
    const c = raw as LocalBackupConfig;
    return {
      path: c.path ?? '',
      hasBackupPassword: Boolean(c.backupPassword),
    };
  }
  if (kind === 'webdav') {
    const c = raw as WebDavBackupConfig;
    return {
      url: c.url ?? '',
      username: c.username ?? '',
      hasPassword: Boolean(c.password),
      hasBackupPassword: Boolean(c.backupPassword),
    };
  }
  const c = raw as S3BackupConfig;
  return {
    endpoint: c.endpoint ?? '',
    bucket: c.bucket ?? '',
    region: c.region ?? 'auto',
    accessKeyId: c.accessKeyId ?? '',
    hasSecretAccessKey: Boolean(c.secretAccessKey),
    prefix: c.prefix ?? '',
    hasBackupPassword: Boolean(c.backupPassword),
  };
}

function decryptConfig(enc: string, secretKey: Buffer): BackupTargetConfig {
  try {
    return JSON.parse(decryptSecret(enc, secretKey)) as BackupTargetConfig;
  } catch {
    return { path: '' };
  }
}

function toPublicView(row: TargetRow, secretKey: Buffer): BackupTargetView {
  const cfg = decryptConfig(row.configEnc, secretKey);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    config: sanitizeConfig(row.kind, cfg),
    includeDb: row.includeDb,
    includeStacks: row.includeStacks,
    volumes: Array.isArray(row.volumes) ? row.volumes : [],
    encryptArchive: row.encryptArchive,
    scheduleHours: row.scheduleHours ?? null,
    retentionCount: row.retentionCount,
    enabled: row.enabled,
    lastRunAt: row.lastRunAt ?? null,
    lastStatus: row.lastStatus ?? null,
    lastError: row.lastError ?? null,
    createdAt: row.createdAt,
  };
}

function toRunView(row: RunRow): BackupRunView {
  return {
    id: row.id,
    targetId: row.targetId,
    targetName: row.targetName,
    status: row.status,
    filename: row.filename ?? null,
    sizeBytes: row.sizeBytes ?? null,
    encrypted: row.encrypted,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt ?? null,
    error: row.error ?? null,
  };
}

export function listBackupTargets(db: Db, secretKey: Buffer): BackupTargetView[] {
  return db
    .select()
    .from(backupTargets)
    .orderBy(desc(backupTargets.createdAt))
    .all()
    .map((r) => toPublicView(r, secretKey));
}

export function listBackupTargetStates(db: Db): TargetRow[] {
  return db.select().from(backupTargets).all();
}

export function getBackupTargetWithSecrets(db: Db, secretKey: Buffer, id: string): BackupTargetWithSecrets | null {
  const row = db.select().from(backupTargets).where(eq(backupTargets.id, id)).get();
  if (!row) return null;
  const cfg = decryptConfig(row.configEnc, secretKey);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    config: cfg,
    includeDb: row.includeDb,
    includeStacks: row.includeStacks,
    volumes: Array.isArray(row.volumes) ? row.volumes : [],
    encryptArchive: row.encryptArchive,
    scheduleHours: row.scheduleHours ?? null,
    retentionCount: row.retentionCount,
    enabled: row.enabled,
    lastRunAt: row.lastRunAt ?? null,
    lastStatus: row.lastStatus ?? null,
    lastError: row.lastError ?? null,
    createdAt: row.createdAt,
  };
}

export interface CreateBackupTargetInput {
  name: string;
  kind: BackupKind;
  config: BackupTargetConfig;
  includeDb?: boolean;
  includeStacks?: boolean;
  volumes?: string[];
  encryptArchive?: boolean;
  scheduleHours?: number | null;
  retentionCount?: number;
  enabled?: boolean;
}

export function createBackupTarget(
  db: Db,
  secretKey: Buffer,
  input: CreateBackupTargetInput,
  now = Date.now(),
): BackupTargetView {
  const id = `bk-${randomUUID().slice(0, 12)}`;
  const configEnc = encryptSecret(JSON.stringify(input.config), secretKey);
  const values: typeof backupTargets.$inferInsert = {
    id,
    name: input.name.trim(),
    kind: input.kind,
    configEnc,
    includeDb: input.includeDb ?? true,
    includeStacks: input.includeStacks ?? true,
    volumes: input.volumes ?? [],
    encryptArchive: input.encryptArchive ?? true,
    scheduleHours: input.scheduleHours ?? null,
    retentionCount: Math.min(100, Math.max(1, input.retentionCount ?? 7)),
    enabled: input.enabled ?? true,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    createdAt: now,
  };
  db.insert(backupTargets).values(values).run();
  const row = db.select().from(backupTargets).where(eq(backupTargets.id, id)).get()!;
  return toPublicView(row, secretKey);
}

export interface UpdateBackupTargetInput {
  name?: string;
  kind?: BackupKind;
  config?: Partial<LocalBackupConfig & WebDavBackupConfig & S3BackupConfig>;
  clearBackupPassword?: boolean;
  includeDb?: boolean;
  includeStacks?: boolean;
  volumes?: string[];
  encryptArchive?: boolean;
  scheduleHours?: number | null;
  retentionCount?: number;
  enabled?: boolean;
}

function sameOrigin(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

export function updateBackupTarget(
  db: Db,
  secretKey: Buffer,
  id: string,
  input: UpdateBackupTargetInput,
): BackupTargetView | null {
  const existing = getBackupTargetWithSecrets(db, secretKey, id);
  if (!existing) return null;

  const nextKind = input.kind ?? existing.kind;
  let mergedConfig: BackupTargetConfig = existing.config;

  if (input.config !== undefined || input.kind !== undefined || input.clearBackupPassword) {
    const incoming = input.config ?? {};
    const prevPw = existing.config.backupPassword;
    const nextBackupPassword = input.clearBackupPassword
      ? undefined
      : incoming.backupPassword !== undefined && incoming.backupPassword !== ''
        ? incoming.backupPassword
        : prevPw;

    if (nextKind === 'local') {
      const prev = existing.kind === 'local' ? (existing.config as LocalBackupConfig) : { path: '' };
      mergedConfig = {
        path: incoming.path ?? prev.path ?? '',
        ...(nextBackupPassword ? { backupPassword: nextBackupPassword } : {}),
      };
    } else if (nextKind === 'webdav') {
      const prev = existing.kind === 'webdav' ? (existing.config as WebDavBackupConfig) : { url: '' };
      const nextUrl = incoming.url ?? prev.url ?? '';
      // Do not forward old password if target origin changed
      const keepPrevSecret = existing.kind === 'webdav' && sameOrigin(prev.url, nextUrl);
      const nextPassword =
        incoming.password !== undefined && incoming.password !== ''
          ? incoming.password
          : keepPrevSecret
            ? prev.password
            : undefined;
      mergedConfig = {
        url: nextUrl,
        username: incoming.username ?? prev.username ?? '',
        ...(nextPassword ? { password: nextPassword } : {}),
        ...(nextBackupPassword ? { backupPassword: nextBackupPassword } : {}),
      };
    } else {
      const prev = existing.kind === 's3' ? (existing.config as S3BackupConfig) : ({ endpoint: '', bucket: '', region: 'auto', accessKeyId: '', secretAccessKey: '' } as S3BackupConfig);
      const nextEndpoint = incoming.endpoint ?? prev.endpoint ?? '';
      const keepPrevSecret = existing.kind === 's3' && sameOrigin(prev.endpoint, nextEndpoint);
      const nextSecret =
        incoming.secretAccessKey !== undefined && incoming.secretAccessKey !== ''
          ? incoming.secretAccessKey
          : keepPrevSecret
            ? prev.secretAccessKey
            : '';
      mergedConfig = {
        endpoint: nextEndpoint,
        bucket: incoming.bucket ?? prev.bucket ?? '',
        region: incoming.region ?? prev.region ?? 'auto',
        accessKeyId: incoming.accessKeyId ?? prev.accessKeyId ?? '',
        secretAccessKey: nextSecret,
        prefix: incoming.prefix ?? prev.prefix ?? '',
        ...(nextBackupPassword ? { backupPassword: nextBackupPassword } : {}),
      };
    }
  }

  const patch: Partial<typeof backupTargets.$inferInsert> = {
    name: input.name !== undefined ? input.name.trim() : existing.name,
    kind: nextKind,
    configEnc: encryptSecret(JSON.stringify(mergedConfig), secretKey),
    includeDb: input.includeDb ?? existing.includeDb,
    includeStacks: input.includeStacks ?? existing.includeStacks,
    volumes: input.volumes ?? existing.volumes,
    encryptArchive: input.encryptArchive ?? existing.encryptArchive,
    scheduleHours: input.scheduleHours !== undefined ? input.scheduleHours : existing.scheduleHours,
    retentionCount:
      input.retentionCount !== undefined
        ? Math.min(100, Math.max(1, input.retentionCount))
        : existing.retentionCount,
    enabled: input.enabled ?? existing.enabled,
  };

  db.update(backupTargets).set(patch).where(eq(backupTargets.id, id)).run();
  const row = db.select().from(backupTargets).where(eq(backupTargets.id, id)).get()!;
  return toPublicView(row, secretKey);
}

export function deleteBackupTarget(db: Db, id: string): boolean {
  const res = db.delete(backupTargets).where(eq(backupTargets.id, id)).run();
  return res.changes > 0;
}

export function listBackupRuns(db: Db, opts: { targetId?: string; limit?: number } = {}): BackupRunView[] {
  const limit = Math.min(Math.max(opts.limit ?? 40, 1), 200);
  const q = opts.targetId
    ? db
        .select()
        .from(backupRuns)
        .where(eq(backupRuns.targetId, opts.targetId))
        .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
        .limit(limit)
    : db
        .select()
        .from(backupRuns)
        .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
        .limit(limit);
  return q.all().map(toRunView);
}

export function getBackupRun(db: Db, id: number): BackupRunView | null {
  const row = db.select().from(backupRuns).where(eq(backupRuns.id, id)).get();
  return row ? toRunView(row) : null;
}
