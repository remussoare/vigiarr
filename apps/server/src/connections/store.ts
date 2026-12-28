import { t } from '../i18n/index.js';
import { eq } from 'drizzle-orm';
import { SERVICES, type ServiceId } from '@vigiarr/shared';
import type { Db } from '../db/index.js';
import { connections } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../crypto/secrets.js';

export interface ConnectionView {
  service: ServiceId;
  url: string;
  apiKeyHint: string | null;
  lastStatus: 'ok' | 'error' | 'unset';
  lastError: string | null;
  lastCheckedAt: number | null;
  detectedUrl?: string | null;
}

/** Decrypted connection. For internal use by the adapters only; never returned by the API. */
export function getConnection(db: Db, key: Buffer, service: ServiceId): { url: string; apiKey: string | null } | undefined {
  const row = db.select().from(connections).where(eq(connections.service, service)).get();
  if (!row) return undefined;
  return { url: row.url, apiKey: row.apiKeyEnc ? decryptSecret(row.apiKeyEnc, key) : null };
}

const originOf = (u: string) => {
  try {
    const x = new URL(u);
    return `${x.protocol}//${x.host}`;
  } catch {
    return u;
  }
};

/** apiKey omitted or '' keeps the existing one (if the server does not change); null deletes it. */
export function saveConnection(db: Db, key: Buffer, service: ServiceId, input: { url: string; apiKey?: string | null }): void {
  const existing = db.select().from(connections).where(eq(connections.service, service)).get();
  let apiKeyEnc = existing?.apiKeyEnc ?? null;
  // If the server changes (scheme, host or port), the stored key is not resent there: it has to be entered again.
  if (existing && originOf(existing.url) !== originOf(input.url)) apiKeyEnc = null;
  if (input.apiKey === null) apiKeyEnc = null;
  else if (input.apiKey) apiKeyEnc = encryptSecret(input.apiKey, key);
  db.insert(connections)
    .values({ service, url: input.url, apiKeyEnc, lastStatus: 'unset' })
    .onConflictDoUpdate({ target: connections.service, set: { url: input.url, apiKeyEnc, lastStatus: 'unset', lastError: null, lastCheckedAt: null } })
    .run();
}

export function deleteConnection(db: Db, service: ServiceId): void {
  db.delete(connections).where(eq(connections.service, service)).run();
}

export function recordProbe(db: Db, service: ServiceId, r: { ok: boolean; detail: string }, at: number): void {
  db.update(connections).set({ lastStatus: r.ok ? 'ok' : 'error', lastError: r.ok ? null : r.detail, lastCheckedAt: at }).where(eq(connections.service, service)).run();
}

export function listConnections(db: Db, key: Buffer): ConnectionView[] {
  return SERVICES.map((service) => {
    const row = db.select().from(connections).where(eq(connections.service, service)).get();
    if (!row) return { service, url: '', apiKeyHint: null, lastStatus: 'unset' as const, lastError: null, lastCheckedAt: null };
    let apiKey: string | null = null;
    try {
      apiKey = row.apiKeyEnc ? decryptSecret(row.apiKeyEnc, key) : null;
    } catch {
      return { service, url: row.url, apiKeyHint: '••••?', lastStatus: 'error' as const, lastError: t('connections.decryptFailed'), lastCheckedAt: row.lastCheckedAt };
    }
    return { service, url: row.url, apiKeyHint: apiKey ? `••••${apiKey.slice(-4)}` : null, lastStatus: row.lastStatus, lastError: row.lastError, lastCheckedAt: row.lastCheckedAt };
  });
}
