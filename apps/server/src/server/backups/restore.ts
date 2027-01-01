import { existsSync, lstatSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Db } from '../../db/index.js';
import { parseTar } from '../docker/tar-mini.js';
import { decryptBackupBuffer, VGBK_MAGIC } from './archive.js';
import { validateLocalBackupPath } from './destinations.js';
import { getBackupRun, getBackupTargetWithSecrets } from './store.js';
import type { BackupManifest, LocalBackupConfig } from './types.js';

export interface VerifyBackupResult {
  valid: boolean;
  encrypted: boolean;
  manifest: BackupManifest;
  entries: Array<{ name: string; kind: string; size: number }>;
}

/**
 * Verifies integrity and decrypts (if `.vgbk`) a Vigiarr Vault backup archive,
 * returning its parsed `manifest.json` and entry list.
 */
export function verifyBackupArchive(
  data: Buffer,
  secretKey: Buffer,
  backupPassword?: string,
): VerifyBackupResult {
  if (!Buffer.isBuffer(data) || data.length < 16) {
    throw new Error('invalid_archive');
  }

  let gzBuf: Buffer;
  let encrypted = false;
  if (data.subarray(0, VGBK_MAGIC.length).equals(VGBK_MAGIC)) {
    encrypted = true;
    gzBuf = decryptBackupBuffer(data, secretKey, backupPassword);
  } else if (data[0] === 0x1f && data[1] === 0x8b) {
    gzBuf = data;
  } else {
    throw new Error('unsupported_archive_format');
  }

const MAX_BACKUP_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;

  let tarBuf: Buffer;
  try {
    tarBuf = gunzipSync(gzBuf, { maxOutputLength: MAX_BACKUP_UNCOMPRESSED_BYTES });
  } catch {
    throw new Error('corrupt_gzip');
  }

  const parsed = parseTar(tarBuf, { includeContent: true, maxFileBytes: 64 * 1024 * 1024 });
  if (parsed.length === 0) {
    throw new Error('empty_archive');
  }

  for (const entry of parsed) {
    if (entry.kind === 'symlink' || entry.kind === 'link') {
      throw new Error('unsafe_archive_link');
    }
    const clean = entry.name.replace(/\\/g, '/');
    if (clean.startsWith('/') || clean.split('/').includes('..')) {
      throw new Error('unsafe_archive_path');
    }
  }

  const manifestEntry = parsed.find((e) => e.name === 'manifest.json' && e.kind === 'file');
  if (!manifestEntry?.content) {
    throw new Error('missing_manifest');
  }

  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(manifestEntry.content.toString('utf8')) as BackupManifest;
  } catch {
    throw new Error('invalid_manifest');
  }
  if (typeof manifest.version !== 'number' || typeof manifest.createdAt !== 'string') {
    throw new Error('invalid_manifest');
  }

  return {
    valid: true,
    encrypted,
    manifest,
    entries: parsed.map((e) => ({ name: e.name, kind: e.kind, size: e.size })),
  };
}

/** Resolves a local backup file from a `backup_runs` row safely within the configured local directory. */
export function resolveLocalBackupFile(
  db: Db,
  secretKey: Buffer,
  runId: number,
): { filePath: string; filename: string; backupPassword?: string } | null {
  const run = getBackupRun(db, runId);
  if (!run || !run.filename || run.status !== 'passed') return null;

  const target = getBackupTargetWithSecrets(db, secretKey, run.targetId);
  if (!target || target.kind !== 'local') return null;

  const safeName = basename(run.filename);
  if (safeName !== run.filename || safeName.includes('..')) return null;

  const cfg = target.config as LocalBackupConfig;
  let dir: string;
  try {
    dir = validateLocalBackupPath(cfg.path);
  } catch {
    return null;
  }

  const full = resolve(join(dir, safeName));
  if (!full.startsWith(`${dir}/`) || !existsSync(full)) return null;
  const st = lstatSync(full);
  if (!st.isFile() || st.isSymbolicLink()) return null;

  return {
    filePath: full,
    filename: safeName,
    backupPassword: cfg.backupPassword,
  };
}
