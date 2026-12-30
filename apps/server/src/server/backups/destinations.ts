import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { BackupTargetConfig, BackupKind, LocalBackupConfig, S3BackupConfig, WebDavBackupConfig } from './types.js';

const FORBIDDEN_LOCAL_PREFIXES = ['/proc', '/sys', '/dev', '/boot', '/bin', '/sbin', '/usr', '/lib', '/lib64', '/etc'];
const BACKUP_FILE_RE = /^vigiarr-backup-[a-zA-Z0-9._-]+\.(vgbk|tar\.gz)$/;

/** Validates that a local backup directory is an absolute path outside protected OS/kernel trees. */
export function validateLocalBackupPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || !isAbsolute(trimmed)) {
    throw new Error('invalid_local_path');
  }
  const normalized = resolve(trimmed);
  if (normalized === '/') {
    throw new Error('forbidden_local_path');
  }
  for (const prefix of FORBIDDEN_LOCAL_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      throw new Error('forbidden_local_path');
    }
  }
  return normalized;
}

/** Validates an http(s) URL without embedded credentials. */
export function validateRemoteUrl(rawUrl: string): URL {
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    throw new Error('invalid_url');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('invalid_url_protocol');
  }
  if (u.username || u.password) {
    throw new Error('url_credentials_not_allowed');
  }
  return u;
}

/** Writes the backup file atomically to a local directory and enforces `retentionCount` rotation. */
export function uploadToLocal(
  cfg: LocalBackupConfig,
  filename: string,
  data: Buffer,
  retentionCount: number,
): { path: string; rotatedCount: number } {
  if (!BACKUP_FILE_RE.test(filename)) {
    throw new Error('invalid_backup_filename');
  }
  const dir = validateLocalBackupPath(cfg.path);
  if (existsSync(dir)) {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error('invalid_local_path');
    }
  } else {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const dest = join(dir, filename);
  const tmpFile = join(dir, `.tmp-${randomBytes(8).toString('hex')}`);
  writeFileSync(tmpFile, data, { mode: 0o600 });
  renameSync(tmpFile, dest);

  // Enforce retention: keep newest `keep` backup files, remove older ones
  const keep = Math.max(1, Math.floor(retentionCount));
  const files = readdirSync(dir)
    .filter((f) => BACKUP_FILE_RE.test(f))
    .map((f) => {
      const full = join(dir, f);
      try {
        const st = lstatSync(full);
        if (!st.isFile() || st.isSymbolicLink()) return null;
        return { name: f, full, mtimeMs: st.mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((x): x is { name: string; full: string; mtimeMs: number } => x !== null)
    // Sort newest first by filename timestamp (ISO stamp) then mtime descending
    .sort((a, b) => (b.name !== a.name ? b.name.localeCompare(a.name) : b.mtimeMs - a.mtimeMs));

  let rotatedCount = 0;
  for (let i = keep; i < files.length; i++) {
    try {
      rmSync(files[i].full, { force: true });
      rotatedCount++;
    } catch {
      /* ignore single deletion error */
    }
  }

  return { path: dest, rotatedCount };
}

/** Uploads the backup archive to a WebDAV endpoint via HTTP PUT with Basic auth (no redirects). */
export async function uploadToWebDav(
  cfg: WebDavBackupConfig,
  filename: string,
  data: Buffer,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const base = validateRemoteUrl(cfg.url);
  const baseHref = base.href.replace(/\/+$/, '');
  const targetUrl = `${baseHref}/${encodeURIComponent(filename)}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
  };
  if (cfg.username || cfg.password) {
    const token = Buffer.from(`${cfg.username ?? ''}:${cfg.password ?? ''}`, 'utf8').toString('base64');
    headers.Authorization = `Basic ${token}`;
  }
  const res = await fetchImpl(targetUrl, {
    method: 'PUT',
    headers,
    body: new Uint8Array(data),
    redirect: 'manual',
    signal: AbortSignal.timeout(120_000),
  });
  if (res.status !== 200 && res.status !== 201 && res.status !== 204) {
    throw new Error(`webdav_http_${res.status}`);
  }
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeCanonicalPath(pathname: string): string {
  return pathname
    .split('/')
    .map((seg) => encodeRfc3986(decodeURIComponent(seg)))
    .join('/');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getUTCFullYear();
  const m = pad(date.getUTCMonth() + 1);
  const d = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mm = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return {
    dateStamp: `${y}${m}${d}`,
    amzDate: `${y}${m}${d}T${hh}${mm}${ss}Z`,
  };
}

export interface S3SignInput {
  method: string;
  url: string;
  region: string;
  service?: string;
  accessKeyId: string;
  secretAccessKey: string;
  payload: Buffer | string;
  date?: Date;
  extraHeaders?: Record<string, string>;
}

export interface S3SignedResult {
  headers: Record<string, string>;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
  authorization: string;
  amzDate: string;
  payloadHash: string;
}

/**
 * Pure Node.js `node:crypto` AWS Signature Version 4 (SigV4) signer for S3-compatible object storage
 * (Cloudflare R2, MinIO, Backblaze B2, AWS S3, Garage, Ceph).
 */
export function signS3Request(input: S3SignInput): S3SignedResult {
  const u = new URL(input.url);
  const service = input.service ?? 's3';
  const region = input.region.trim() || 'auto';
  const { amzDate, dateStamp } = formatAmzDate(input.date ?? new Date());
  const payloadHash = sha256Hex(input.payload);

  const headerMap = new Map<string, string>();
  headerMap.set('host', u.host);
  headerMap.set('x-amz-content-sha256', payloadHash);
  headerMap.set('x-amz-date', amzDate);
  if (input.extraHeaders) {
    for (const [k, v] of Object.entries(input.extraHeaders)) {
      headerMap.set(k.toLowerCase().trim(), v.trim().replace(/\s+/g, ' '));
    }
  }

  const sortedKeys = [...headerMap.keys()].sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headerMap.get(k)}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const queryParams = [...u.searchParams.entries()]
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort((a, b) => (a[0] !== b[0] ? a[0].localeCompare(b[0]) : a[1].localeCompare(b[1])));
  const canonicalQuery = queryParams.map(([k, v]) => `${k}=${v}`).join('&');

  const canonicalUri = encodeCanonicalPath(u.pathname || '/');
  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${input.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders: Record<string, string> = {};
  for (const [k, v] of headerMap.entries()) {
    if (k === 'host') continue;
    outHeaders[k] = v;
  }
  outHeaders.Authorization = authorization;

  return {
    headers: outHeaders,
    canonicalRequest,
    stringToSign,
    signature,
    authorization,
    amzDate,
    payloadHash,
  };
}

/** Uploads the backup archive to an S3-compatible endpoint using SigV4 path-style PUT. */
export async function uploadToS3(
  cfg: S3BackupConfig,
  filename: string,
  data: Buffer,
  fetchImpl: typeof fetch = fetch,
  date = new Date(),
): Promise<void> {
  const endpointUrl = validateRemoteUrl(cfg.endpoint);
  const bucket = cfg.bucket.trim().replace(/^\/+|\/+$/g, '');
  if (!bucket) throw new Error('invalid_s3_bucket');
  if (!cfg.accessKeyId?.trim() || !cfg.secretAccessKey?.trim()) {
    throw new Error('missing_s3_credentials');
  }
  const cleanPrefix = (cfg.prefix ?? '').trim().replace(/^\/+|\/+$/g, '');
  const objectKey = cleanPrefix ? `${cleanPrefix}/${filename}` : filename;
  const encodedKey = objectKey
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const baseEndpoint = endpointUrl.href.replace(/\/+$/, '');
  const targetUrl = `${baseEndpoint}/${encodeURIComponent(bucket)}/${encodedKey}`;

  const signed = signS3Request({
    method: 'PUT',
    url: targetUrl,
    region: cfg.region || 'auto',
    accessKeyId: cfg.accessKeyId.trim(),
    secretAccessKey: cfg.secretAccessKey.trim(),
    payload: data,
    date,
    extraHeaders: { 'content-type': 'application/octet-stream' },
  });

  const res = await fetchImpl(targetUrl, {
    method: 'PUT',
    headers: signed.headers,
    body: new Uint8Array(data),
    redirect: 'manual',
    signal: AbortSignal.timeout(120_000),
  });
  if (res.status !== 200 && res.status !== 201 && res.status !== 204) {
    throw new Error(`s3_http_${res.status}`);
  }
}

export async function deliverBackup(
  kind: BackupKind,
  config: BackupTargetConfig,
  filename: string,
  data: Buffer,
  retentionCount: number,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  if (kind === 'local') {
    uploadToLocal(config as LocalBackupConfig, filename, data, retentionCount);
    return;
  }
  if (kind === 'webdav') {
    await uploadToWebDav(config as WebDavBackupConfig, filename, data, fetchImpl);
    return;
  }
  await uploadToS3(config as S3BackupConfig, filename, data, fetchImpl);
}
