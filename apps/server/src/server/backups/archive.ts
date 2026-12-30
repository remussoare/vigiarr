import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { AppDeps } from '../../app.js';
import { createTar, streamToBuffer, type CreateTarEntry } from '../docker/tar-mini.js';
import type { BackupManifest } from './types.js';

export const VGBK_MAGIC = Buffer.from('VGBK1', 'ascii');
export const VGBK_SALT_LEN = 16;
export const VGBK_IV_LEN = 12;
export const VGBK_TAG_LEN = 16;
export const VGBK_HEADER_LEN = VGBK_MAGIC.length + VGBK_SALT_LEN + VGBK_IV_LEN + VGBK_TAG_LEN;

const MAX_STACK_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per file
const MAX_STACKS_TOTAL_BYTES = 150 * 1024 * 1024; // 150 MB cap for stacks tree
const MAX_VOLUME_BYTES = 64 * 1024 * 1024; // 64 MB per volume tar
const EXCLUDED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.cache', 'tmp', '__pycache__', '.venv']);

/** Derives a 32-byte AES-256-GCM key with scrypt from either a target backupPassword or the server secretKey. */
export function deriveVaultKey(secretKey: Buffer, salt: Buffer, backupPassword?: string): Buffer {
  const material = backupPassword && backupPassword.length > 0 ? Buffer.from(backupPassword, 'utf8') : secretKey;
  return scryptSync(material, salt, 32);
}

/** Encrypts a `.tar.gz` buffer into a Vigiarr Vault `.vgbk` payload (`VGBK1` + salt[16] + iv[12] + tag[16] + ciphertext). */
export function encryptBackupBuffer(plain: Buffer, secretKey: Buffer, backupPassword?: string): Buffer {
  const salt = randomBytes(VGBK_SALT_LEN);
  const iv = randomBytes(VGBK_IV_LEN);
  const key = deriveVaultKey(secretKey, salt, backupPassword);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([VGBK_MAGIC, salt, iv, tag, ciphertext]);
}

/** Decrypts a `.vgbk` payload back into the raw `.tar.gz` buffer. Throws if magic/tag/key is invalid. */
export function decryptBackupBuffer(encrypted: Buffer, secretKey: Buffer, backupPassword?: string): Buffer {
  if (encrypted.length < VGBK_HEADER_LEN) {
    throw new Error('invalid_vgbk_header');
  }
  if (!encrypted.subarray(0, VGBK_MAGIC.length).equals(VGBK_MAGIC)) {
    throw new Error('invalid_vgbk_magic');
  }
  let pos = VGBK_MAGIC.length;
  const salt = encrypted.subarray(pos, pos + VGBK_SALT_LEN);
  pos += VGBK_SALT_LEN;
  const iv = encrypted.subarray(pos, pos + VGBK_IV_LEN);
  pos += VGBK_IV_LEN;
  const tag = encrypted.subarray(pos, pos + VGBK_TAG_LEN);
  pos += VGBK_TAG_LEN;
  const ciphertext = encrypted.subarray(pos);

  const key = deriveVaultKey(secretKey, salt, backupPassword);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function collectStacksEntries(stacksDir: string): CreateTarEntry[] {
  if (!stacksDir || !existsSync(stacksDir)) return [];
  let rootStat;
  try {
    rootStat = lstatSync(stacksDir);
  } catch {
    return [];
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return [];

  const entries: CreateTarEntry[] = [];
  let totalBytes = 0;

  const walk = (absDir: string, relPrefix: string, depth: number) => {
    if (depth > 8) return;
    let names: string[];
    try {
      names = readdirSync(absDir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (EXCLUDED_DIRS.has(name)) continue;
      const full = join(absDir, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      // Never follow symlinks when archiving stacks
      if (st.isSymbolicLink()) continue;
      const rel = relPrefix ? posix.join(relPrefix, name) : name;
      if (st.isDirectory()) {
        walk(full, rel, depth + 1);
      } else if (st.isFile()) {
        if (st.size >= MAX_STACK_FILE_BYTES) continue;
        if (totalBytes + st.size > MAX_STACKS_TOTAL_BYTES) continue;
        try {
          const content = readFileSync(full);
          totalBytes += content.byteLength;
          entries.push({
            name: posix.join('stacks', rel),
            kind: 'file',
            content,
            mode: st.mode & 0o777,
            mtime: Math.floor(st.mtimeMs / 1000),
          });
        } catch {
          /* skip unreadable file */
        }
      }
    }
  };

  walk(stacksDir, '', 0);
  return entries;
}

function safeVolumeFilename(volName: string): string {
  return volName.replace(/[^a-zA-Z0-9._-]/g, '_');
}

async function collectVolumeEntries(deps: AppDeps, requestedVolumes: string[]): Promise<{ entries: CreateTarEntry[]; backedUp: string[] }> {
  const entries: CreateTarEntry[] = [];
  const backedUp: string[] = [];
  if (!requestedVolumes.length || !deps.docker || !deps.docker.getArchive) {
    return { entries, backedUp };
  }

  const wanted = new Set(requestedVolumes.map((v) => v.trim()).filter(Boolean));
  if (!wanted.size) return { entries, backedUp };

  const containers = await deps.docker.listContainers().catch(() => []);
  const volumeToMount = new Map<string, { containerId: string; destination: string }>();

  for (const c of containers) {
    if (volumeToMount.size >= wanted.size) break;
    const inspect = await deps.docker.inspectContainer(c.Id).catch(() => null);
    if (!inspect?.Mounts) continue;
    for (const m of inspect.Mounts) {
      if (m.Type !== 'volume') continue;
      const volName = m.Name ?? '';
      if (volName && wanted.has(volName) && !volumeToMount.has(volName) && m.Destination) {
        volumeToMount.set(volName, { containerId: c.Id, destination: m.Destination });
      }
    }
  }

  for (const [volName, target] of volumeToMount.entries()) {
    try {
      const stream = await deps.docker.getArchive(target.containerId, target.destination);
      const tarBuf = await streamToBuffer(stream, MAX_VOLUME_BYTES);
      entries.push({
        name: posix.join('volumes', `${safeVolumeFilename(volName)}.tar`),
        kind: 'file',
        content: tarBuf,
        mode: 0o600,
      });
      backedUp.push(volName);
    } catch {
      /* skip volume if extraction fails so the rest of the backup succeeds */
    }
  }

  return { entries, backedUp };
}

export interface CreateArchiveOptions {
  includeDb: boolean;
  includeStacks: boolean;
  volumes: string[];
  encryptArchive: boolean;
  backupPassword?: string;
  onStep?: (step: 'db' | 'stacks' | 'volumes' | 'encrypt') => void;
}

export interface CreatedBackupArchive {
  filename: string;
  buffer: Buffer;
  sizeBytes: number;
  encrypted: boolean;
  manifest: BackupManifest;
}

function formatStamp(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

export async function createBackupArchive(
  deps: AppDeps,
  opts: CreateArchiveOptions,
): Promise<CreatedBackupArchive> {
  const now = (deps.clock ?? Date.now)();
  const tmpDir = mkdtempSync(join(tmpdir(), 'vigiarr-vault-'));
  try {
    try {
      chmodSync(tmpDir, 0o700);
    } catch {
      /* ignore on platforms without posix chmod */
    }

    const entries: CreateTarEntry[] = [];
    const mtimeSec = Math.floor(now / 1000);

    // 1. Hot atomic SQLite backup
    if (opts.includeDb) {
      opts.onStep?.('db');
      const sqliteCopyPath = join(tmpDir, 'vigiarr.sqlite');
      await deps.db.$client.backup(sqliteCopyPath);
      const dbBuf = readFileSync(sqliteCopyPath);
      entries.push({
        name: 'vigiarr.sqlite',
        kind: 'file',
        content: dbBuf,
        mode: 0o600,
        mtime: mtimeSec,
      });
    }

    // 2. Compose stacks directory
    if (opts.includeStacks && deps.config.stacksDir) {
      opts.onStep?.('stacks');
      entries.push(...collectStacksEntries(deps.config.stacksDir));
    }

    // 3. Selected Docker volumes via getArchive
    let backedUpVolumes: string[] = [];
    if (opts.volumes.length > 0 && deps.docker) {
      opts.onStep?.('volumes');
      const volRes = await collectVolumeEntries(deps, opts.volumes);
      entries.push(...volRes.entries);
      backedUpVolumes = volRes.backedUp;
    }

    // 4. Manifest
    const manifest: BackupManifest = {
      version: 1,
      vigiarrVersion: deps.version,
      createdAt: new Date(now).toISOString(),
      includes: {
        db: opts.includeDb,
        stacks: opts.includeStacks,
        volumes: backedUpVolumes,
      },
      volumes: backedUpVolumes,
      filesCount: entries.length + 1,
    };
    entries.unshift({
      name: 'manifest.json',
      kind: 'file',
      content: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
      mode: 0o644,
      mtime: mtimeSec,
    });

    const tarBuf = createTar(entries);
    const gzBuf = gzipSync(tarBuf, { level: 6 });

    const stamp = formatStamp(now);
    if (opts.encryptArchive) {
      opts.onStep?.('encrypt');
      const encBuf = encryptBackupBuffer(gzBuf, deps.config.secretKey, opts.backupPassword);
      return {
        filename: `vigiarr-backup-${stamp}.vgbk`,
        buffer: encBuf,
        sizeBytes: encBuf.byteLength,
        encrypted: true,
        manifest,
      };
    }

    return {
      filename: `vigiarr-backup-${stamp}.tar.gz`,
      buffer: gzBuf,
      sizeBytes: gzBuf.byteLength,
      encrypted: false,
      manifest,
    };
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup error */
    }
  }
}
