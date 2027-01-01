import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { and, eq } from 'drizzle-orm';
import type { AlertItem } from '@vigiarr/shared';
import type { Db } from '../db/index.js';
import { pushSubscriptions, settings, users } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../crypto/secrets.js';
import { isPrivateIp } from '../net/ip.js';
import { canUserSeeAlert } from '../auth/permissions.js';
import { t as tr } from '../i18n/index.js';

export interface VapidKeys {
  /** Uncompressed 65-byte P-256 public key (0x04 || x || y) in base64url. */
  publicKey: string;
  /** PKCS#8 PEM private key. */
  privateKeyPem: string;
}

export interface WebPushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface WebPushPayload {
  title: string;
  body: string;
  icon?: string;
  url?: string;
  tag?: string;
  actions?: Array<{ action: string; title: string }>;
  actionUrls?: Record<string, string>;
}

const VAPID_SETTINGS_KEY = 'webpush_vapid';
const DEFAULT_VAPID_SUBJECT = 'mailto:admin@vigiarr.local';
const RECORD_SIZE = 4096;

function pad32(buf: Buffer): Buffer {
  if (buf.length === 32) return buf;
  if (buf.length > 32) return buf.subarray(buf.length - 32);
  return Buffer.concat([Buffer.alloc(32 - buf.length, 0), buf]);
}

/** Generates a fresh ECDSA P-256 VAPID key pair using native node:crypto. */
export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  if (!jwk.x || !jwk.y) throw new Error('Failed to export P-256 JWK public key');
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    pad32(Buffer.from(jwk.x, 'base64url')),
    pad32(Buffer.from(jwk.y, 'base64url')),
  ]);
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { publicKey: rawPub.toString('base64url'), privateKeyPem };
}

/** Reads the persisted VAPID key pair from `settings` (encrypted), or creates and saves one. */
export function getOrCreateVapidKeys(db: Db, secretKey: Buffer): VapidKeys {
  const row = db.select().from(settings).where(eq(settings.key, VAPID_SETTINGS_KEY)).get();
  if (row && typeof row.value === 'object' && row.value !== null) {
    const v = row.value as { publicKey?: string; privateKeyEnc?: string };
    if (v.publicKey && v.privateKeyEnc) {
      try {
        const privateKeyPem = decryptSecret(v.privateKeyEnc, secretKey);
        return { publicKey: v.publicKey, privateKeyPem };
      } catch {
        // Master key rotated or corrupt entry: regenerate below.
      }
    }
  }
  const generated = generateVapidKeys();
  const stored = {
    publicKey: generated.publicKey,
    privateKeyEnc: encryptSecret(generated.privateKeyPem, secretKey),
  };
  db.insert(settings)
    .values({ key: VAPID_SETTINGS_KEY, value: stored })
    .onConflictDoUpdate({ target: settings.key, set: { value: stored } })
    .run();
  return generated;
}

/** Validates a Web Push endpoint against SSRF (must be https and non-private/non-local host). */
export function validatePushEndpoint(endpoint: string): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, error: 'invalid_endpoint' };
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'invalid_endpoint' };
  if (url.username || url.password) return { ok: false, error: 'invalid_endpoint' };
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, error: 'invalid_endpoint' };
  }
  if (host === '0.0.0.0' || host === '::') return { ok: false, error: 'invalid_endpoint' };
  if (isIP(host) && isPrivateIp(host)) return { ok: false, error: 'invalid_endpoint' };
  return { ok: true, url };
}

async function ensurePublicDns(hostname: string): Promise<boolean> {
  const clean = hostname.replace(/^\[|\]$/g, '');
  if (isIP(clean)) return !isPrivateIp(clean) && clean !== '0.0.0.0' && clean !== '::';
  try {
    const records = await dnsLookup(clean, { all: true });
    if (!records.length) return false;
    return records.every((r) => !isPrivateIp(r.address) && r.address !== '0.0.0.0' && r.address !== '::');
  } catch {
    return false;
  }
}

/** Signs a VAPID JWT (ES256 / IEEE P1363 signature, RFC 8292). */
export function signVapidJwt(
  audience: string,
  vapidKeys: VapidKeys,
  opts: { subject?: string; nowSec?: number; ttlSec?: number } = {},
): string {
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = nowSec + (opts.ttlSec ?? 12 * 3600);
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: audience,
      exp,
      sub: opts.subject ?? DEFAULT_VAPID_SUBJECT,
    }),
  ).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const signature = sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: createPrivateKey(vapidKeys.privateKeyPem),
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${signature.toString('base64url')}`;
}

/**
 * Encrypts a Web Push payload according to RFC 8291 (`Content-Encoding: aes128gcm`)
 * using ephemeral ECDH P-256 + HKDF-SHA256 + AES-128-GCM.
 */
export function encryptWebPushPayload(
  plaintext: Buffer | string,
  uaPublicKeyB64: string,
  authSecretB64: string,
): { body: Buffer; salt: Buffer; asPublicKey: Buffer } {
  const plainBuf = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  const uaPublic = Buffer.from(uaPublicKeyB64, 'base64url');
  const authSecret = Buffer.from(authSecretB64, 'base64url');
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh public key');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid subscriber auth secret');
  }

  const asEcdh = createECDH('prime256v1');
  asEcdh.generateKeys();
  const asPublic = asEcdh.getPublicKey();
  const ecdhSecret = asEcdh.computeSecret(uaPublic);
  const salt = randomBytes(16);

  // RFC 8291 §3.3: IKM = HKDF(salt=auth_secret, IKM=ecdh_secret, info="WebPush: info\0" || ua_public || as_public, L=32)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  // RFC 8291 §3.4 / RFC 8188: CEK (16 bytes) and Nonce (12 bytes)
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  // Final record delimiter 0x02 (RFC 8188 §2)
  const padded = Buffer.concat([plainBuf, Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  // RFC 8188 header: salt(16) || rs(4 BE) || idlen(1) || keyid(65) || ciphertext
  const rsBuf = Buffer.alloc(4);
  rsBuf.writeUInt32BE(RECORD_SIZE, 0);
  const header = Buffer.concat([salt, rsBuf, Buffer.from([asPublic.length]), asPublic]);
  return { body: Buffer.concat([header, ciphertext]), salt, asPublicKey: asPublic };
}

export interface SendWebPushResult {
  ok: boolean;
  status?: number;
  gone?: boolean;
  error?: string;
}

/**
 * Encrypts and sends a Web Push message with VAPID authentication.
 * Automatically removes expired (404 / 410) subscriptions when `db` is provided.
 */
export async function sendWebPush(
  sub: WebPushSubscriptionInput,
  payload: WebPushPayload | string,
  vapidKeys: VapidKeys,
  opts: {
    fetchImpl?: typeof fetch;
    db?: Db;
    subject?: string;
    ttl?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    nowSec?: number;
  } = {},
): Promise<SendWebPushResult> {
  const checked = validatePushEndpoint(sub.endpoint);
  if (!checked.ok) return { ok: false, error: checked.error };

  // When using real network fetch (not injected in unit tests), also verify DNS does not resolve to private IPs.
  if (!opts.fetchImpl) {
    const pubDns = await ensurePublicDns(checked.url.hostname);
    if (!pubDns) return { ok: false, error: 'invalid_endpoint' };
  }

  let body: Buffer;
  try {
    const json = typeof payload === 'string' ? payload : JSON.stringify(payload);
    body = encryptWebPushPayload(json, sub.p256dh, sub.auth).body;
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }

  const jwt = signVapidJwt(checked.url.origin, vapidKeys, {
    subject: opts.subject,
    nowSec: opts.nowSec,
  });

  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  try {
    const res = await fetchFn(sub.endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Encoding': 'aes128gcm',
        TTL: String(opts.ttl ?? 86400),
        Urgency: opts.urgency ?? 'normal',
        Authorization: `vapid t=${jwt}, k=${vapidKeys.publicKey}`,
      },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(10_000),
    });

    if (res.status >= 300 && res.status < 400) {
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      return { ok: false, status: res.status, error: 'redirect_blocked' };
    }

    if (res.status === 404 || res.status === 410) {
      if (opts.db) {
        opts.db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, sub.endpoint)).run();
      }
      return { ok: false, status: res.status, gone: true, error: `HTTP ${res.status}` };
    }

    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    }

    return { ok: true, status: res.status };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export function savePushSubscription(
  db: Db,
  userId: number,
  sub: WebPushSubscriptionInput & { userAgent?: string | null },
  clock: () => number = Date.now,
): void {
  const now = clock();
  db.insert(pushSubscriptions)
    .values({
      userId,
      endpoint: sub.endpoint,
      p256dh: sub.p256dh,
      auth: sub.auth,
      userAgent: sub.userAgent ?? null,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId,
        p256dh: sub.p256dh,
        auth: sub.auth,
        userAgent: sub.userAgent ?? null,
      },
    })
    .run();
}

export function deletePushSubscription(db: Db, userId: number, endpoint: string): boolean {
  return (
    db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
      .run().changes > 0
  );
}

export function listUserPushSubscriptions(db: Db, userId: number) {
  return db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)).all();
}

function shouldReceiveAlert(
  user: { role: 'admin' | 'family'; permissions: typeof users.$inferSelect.permissions },
  alert: AlertItem,
  casaDevices?: Record<string, { kind: string; zone?: string | null }>,
): boolean {
  if (user.role === 'admin') return true;
  if (alert.source === 'servidor' || alert.source === 'docker') return false;
  return canUserSeeAlert({ role: user.role, permissions: user.permissions }, alert, casaDevices);
}

/** Sends an alert via Web Push to all eligible subscriptions (respecting user role, module, zone & camera permissions). */
export async function dispatchWebPushAlert(
  db: Db,
  secretKey: Buffer,
  alert: AlertItem,
  opts: { fetchImpl?: typeof fetch; resolution?: boolean; casaDevices?: Record<string, { kind: string; zone?: string | null }> } = {},
): Promise<number> {
  const rows = db
    .select({
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
      role: users.role,
      permissions: users.permissions,
    })
    .from(pushSubscriptions)
    .innerJoin(users, eq(pushSubscriptions.userId, users.id))
    .all();

  if (!rows.length) return 0;

  const eligible = rows.filter((r) => shouldReceiveAlert({ role: r.role, permissions: r.permissions }, alert, opts.casaDevices));
  if (!eligible.length) return 0;

  const vapid = getOrCreateVapidKeys(db, secretKey);
  const payload: WebPushPayload = opts.resolution
    ? {
        title: `✅ ${tr('notifications.resolved.title', { title: alert.title })}`,
        body: tr('notifications.resolved.detail'),
        icon: '/vigiarr.png',
        url: alert.href || '/avisos',
        tag: alert.id,
      }
    : {
        title: alert.title,
        body: alert.detail,
        icon: '/vigiarr.png',
        url: alert.href || '/avisos',
        tag: alert.id,
      };

  const urgency: 'high' | 'normal' | 'low' =
    opts.resolution ? 'low' : alert.level === 'critico' || alert.level === 'grave' ? 'high' : 'normal';

  let sent = 0;
  for (const sub of eligible) {
    const res = await sendWebPush(sub, payload, vapid, {
      db,
      fetchImpl: opts.fetchImpl,
      urgency,
    }).catch(() => ({ ok: false }));
    if (res.ok) sent++;
  }
  return sent;
}
