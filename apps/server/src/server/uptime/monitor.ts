/**
 * External services HTTP/HTTPS uptime & TLS certificate expiration monitor.
 * Probes configured URLs on schedule, records 48h check history in SQLite,
 * and exposes 24h uptime percentages + recent check dots for the UI & Alerts engine.
 */
import { randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { and, asc, desc, eq, gte, lt, sql } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { uptimeChecks, uptimeMonitors } from '../../db/schema.js';

export interface UptimeMonitorView {
  id: string;
  name: string;
  url: string;
  intervalSec: number;
  timeoutMs: number;
  enabled: boolean;
  lastStatus: 'up' | 'down' | 'pending';
  lastCode: number | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  sslDaysLeft: number | null;
  sslValidTo: number | null;
  lastCheckedAt: number | null;
  createdAt: number;
  uptime24h: number | null;
  recentChecks: Array<{ ok: boolean; statusCode: number | null; latencyMs: number | null; checkedAt: number }>;
}

export interface ProbeResult {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  error: string | null;
  sslDaysLeft: number | null;
  sslValidTo: number | null;
}

const KEEP_CHECKS_MS = 48 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

function isBlockedIp(ip: string): boolean {
  const h = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === '::1' ||
    h === '::' ||
    h === '0.0.0.0' ||
    /^127\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^0\./.test(h) ||
    /^fe80:/i.test(h)
  ) {
    return true;
  }
  if (h.startsWith('::ffff:')) {
    const rest = h.slice(7);
    if (net.isIPv4(rest)) return isBlockedIp(rest);
    const parts = rest.split(':');
    if (parts.length === 2) {
      const hi = parseInt(parts[0], 16);
      const lo = parseInt(parts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        return isBlockedIp(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
      }
    }
  }
  return false;
}

export function isBlockedMonitorUrl(urlStr: string): string | null {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return 'URL inválida';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Solo HTTP/HTTPS';
  if (u.username || u.password) return 'Sin credenciales en URL';
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || isBlockedIp(h)) {
    return 'Host no permitido';
  }
  return null;
}

async function isBlockedAfterDns(urlStr: string): Promise<string | null> {
  const basic = isBlockedMonitorUrl(urlStr);
  if (basic) return basic;
  const h = new URL(urlStr).hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(h)) return isBlockedIp(h) ? 'Host no permitido' : null;
  try {
    const addrs = await dns.lookup(h, { all: true });
    for (const a of addrs) {
      if (isBlockedIp(a.address)) return 'Host no permitido';
    }
  } catch {
    /* let fetch handle DNS failure cleanly */
  }
  return null;
}

export function inspectTlsCert(hostname: string, port: number, timeoutMs = 4000): Promise<{ validTo: number; daysLeft: number } | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v: { validTo: number; daysLeft: number } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(v);
    };
    const opts: tls.ConnectionOptions = {
      host: hostname,
      port,
      rejectUnauthorized: false,
      timeout: timeoutMs,
      ...(net.isIP(hostname) === 0 ? { servername: hostname } : {}),
    };
    const socket = tls.connect(opts, () => {
      try {
        const cert = socket.getPeerCertificate();
        if (cert?.valid_to) {
          const validTo = Date.parse(cert.valid_to);
          if (Number.isFinite(validTo)) {
            const daysLeft = Math.floor((validTo - Date.now()) / DAY_MS);
            socket.destroy();
            finish({ validTo, daysLeft });
            return;
          }
        }
      } catch {
        /* ignore */
      }
      socket.destroy();
      finish(null);
    });
    const deadline = setTimeout(() => {
      socket.destroy();
      finish(null);
    }, timeoutMs);
    deadline.unref?.();
    socket.on('timeout', () => {
      socket.destroy();
      finish(null);
    });
    socket.on('error', () => {
      socket.destroy();
      finish(null);
    });
  });
}

export async function probeExternalUrl(
  urlStr: string,
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch; checkSsl?: boolean; allowBlocked?: boolean } = {},
): Promise<ProbeResult> {
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 8000, 1000), 30_000);
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const blocked = opts.allowBlocked ? null : opts.fetchImpl ? isBlockedMonitorUrl(urlStr) : await isBlockedAfterDns(urlStr);
  if (blocked) {
    return { ok: false, statusCode: null, latencyMs: 0, error: blocked, sslDaysLeft: null, sslValidTo: null };
  }
  const parsed = new URL(urlStr);

  const start = Date.now();
  const deadline = start + timeoutMs;
  let ok = false;
  let statusCode: number | null = null;
  let error: string | null = null;
  let currentUrl = urlStr;

  try {
    let res: Response | null = null;
    for (let hops = 0; hops < 4; hops++) {
      const remaining = Math.max(500, deadline - Date.now());
      res = await fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(remaining),
        headers: { 'User-Agent': 'Vigiarr-Uptime/1.0' },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        try { await res.body?.cancel(); } catch { /* ignore */ }
        if (!loc) break;
        const nextUrl = new URL(loc, currentUrl).toString();
        const nextBlocked = opts.allowBlocked ? null : opts.fetchImpl ? isBlockedMonitorUrl(nextUrl) : await isBlockedAfterDns(nextUrl);
        if (nextBlocked) {
          res = null;
          error = nextBlocked;
          break;
        }
        currentUrl = nextUrl;
        continue;
      }
      break;
    }
    if (res) {
      statusCode = res.status;
      if (res.status >= 300 && res.status < 400) {
        ok = false;
        error = 'Too many redirects';
      } else {
        ok = (res.status >= 200 && res.status < 300) || res.status === 401 || res.status === 403;
        if (!ok) error = `HTTP ${res.status}`;
      }
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
    }
  } catch (err) {
    const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
    const causeCode = e?.cause?.code;
    error =
      e?.name === 'TimeoutError'
        ? 'Timeout'
        : causeCode
          ? causeCode
          : e?.message?.slice(0, 140) || 'Sin respuesta';
  }
  const latencyMs = Math.max(1, Date.now() - start);

  let sslDaysLeft: number | null = null;
  let sslValidTo: number | null = null;
  // Inspect TLS cert on final URL (supports HTTP -> HTTPS redirects and strips IPv6 brackets).
  const finalUrl = (() => {
    try { return new URL(currentUrl); } catch { return parsed; }
  })();
  if (finalUrl.protocol === 'https:' && opts.checkSsl !== false) {
    const port = finalUrl.port ? Number(finalUrl.port) : 443;
    const host = finalUrl.hostname.replace(/^\[|\]$/g, '');
    const cert = await inspectTlsCert(host, port, Math.min(timeoutMs, 4000));
    if (cert) {
      sslDaysLeft = cert.daysLeft;
      sslValidTo = cert.validTo;
    }
  }

  return { ok, statusCode, latencyMs, error, sslDaysLeft, sslValidTo };
}

export function createUptimeMonitor(
  db: Db,
  input: { name: string; url: string; intervalSec?: number; timeoutMs?: number; enabled?: boolean },
  now = Date.now(),
) {
  const id = randomUUID();
  const row = {
    id,
    name: input.name.trim(),
    url: input.url.trim(),
    intervalSec: Math.min(Math.max(input.intervalSec ?? 60, 15), 3600),
    timeoutMs: Math.min(Math.max(input.timeoutMs ?? 8000, 1000), 30_000),
    enabled: input.enabled !== false,
    lastStatus: 'pending' as const,
    lastCode: null,
    lastLatencyMs: null,
    lastError: null,
    sslDaysLeft: null,
    sslValidTo: null,
    lastCheckedAt: null,
    createdAt: now,
  };
  db.insert(uptimeMonitors).values(row).run();
  return row;
}

export function updateUptimeMonitor(
  db: Db,
  id: string,
  patch: { name?: string; url?: string; intervalSec?: number; timeoutMs?: number; enabled?: boolean },
): { updated: boolean; shouldRecheck: boolean } {
  const existing = db.select().from(uptimeMonitors).where(eq(uptimeMonitors.id, id)).get();
  if (!existing) return { updated: false, shouldRecheck: false };
  const nextUrl = patch.url !== undefined ? patch.url.trim() : existing.url;
  const urlChanged = nextUrl !== existing.url;
  const reEnabled = patch.enabled === true && !existing.enabled;
  db.update(uptimeMonitors)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.url !== undefined ? { url: nextUrl } : {}),
      ...(patch.intervalSec !== undefined ? { intervalSec: Math.min(Math.max(patch.intervalSec, 15), 3600) } : {}),
      ...(patch.timeoutMs !== undefined ? { timeoutMs: Math.min(Math.max(patch.timeoutMs, 1000), 30_000) } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(urlChanged
        ? {
            lastStatus: 'pending',
            lastCode: null,
            lastLatencyMs: null,
            lastError: null,
            sslDaysLeft: null,
            sslValidTo: null,
            lastCheckedAt: null,
          }
        : {}),
    })
    .where(eq(uptimeMonitors.id, id))
    .run();
  return { updated: true, shouldRecheck: (urlChanged || reEnabled) && (patch.enabled ?? existing.enabled) };
}

export function deleteUptimeMonitor(db: Db, id: string): boolean {
  const res = db.delete(uptimeMonitors).where(eq(uptimeMonitors.id, id)).run();
  return res.changes > 0;
}

export async function checkMonitorNow(
  db: Db,
  id: string,
  opts: { fetchImpl?: typeof fetch; checkSsl?: boolean; now?: number } = {},
): Promise<ProbeResult | null> {
  const m = db.select().from(uptimeMonitors).where(eq(uptimeMonitors.id, id)).get();
  if (!m) return null;
  const now = opts.now ?? Date.now();
  const res = await probeExternalUrl(m.url, {
    timeoutMs: m.timeoutMs,
    fetchImpl: opts.fetchImpl,
    checkSsl: opts.checkSsl,
  });

  db.insert(uptimeChecks)
    .values({
      monitorId: m.id,
      ok: res.ok,
      statusCode: res.statusCode,
      latencyMs: res.latencyMs,
      checkedAt: now,
    })
    .run();

  const hasSsl = res.sslDaysLeft != null || m.url.toLowerCase().startsWith('https://');
  db.update(uptimeMonitors)
    .set({
      lastStatus: res.ok ? 'up' : 'down',
      lastCode: res.statusCode,
      lastLatencyMs: res.latencyMs,
      lastError: res.error,
      sslDaysLeft: hasSsl ? (res.sslDaysLeft ?? m.sslDaysLeft) : null,
      sslValidTo: hasSsl ? (res.sslValidTo ?? m.sslValidTo) : null,
      lastCheckedAt: now,
    })
    .where(eq(uptimeMonitors.id, m.id))
    .run();

  return res;
}

/** Lightweight query reading only `uptime_monitors` (avoids scanning `uptime_checks` every 5s in alert engine). */
export function listUptimeMonitorStates(db: Db) {
  return db.select().from(uptimeMonitors).orderBy(asc(uptimeMonitors.createdAt)).all();
}

let tickBusy = false;

export async function tickUptimeMonitors(
  db: Db,
  opts: { fetchImpl?: typeof fetch; checkSsl?: boolean; now?: number; force?: boolean } = {},
): Promise<number> {
  if (tickBusy) return 0;
  tickBusy = true;
  try {
    const now = opts.now ?? Date.now();
    const due = db
      .select()
      .from(uptimeMonitors)
      .where(eq(uptimeMonitors.enabled, true))
      .all()
      .filter((m) => opts.force || m.lastCheckedAt == null || now - m.lastCheckedAt >= m.intervalSec * 1000);

    // Bounded concurrency (4 at a time)
    const CONCURRENCY = 4;
    for (let i = 0; i < due.length; i += CONCURRENCY) {
      await Promise.all(due.slice(i, i + CONCURRENCY).map((m) => checkMonitorNow(db, m.id, { ...opts, now })));
    }
    db.delete(uptimeChecks).where(lt(uptimeChecks.checkedAt, now - KEEP_CHECKS_MS)).run();
    return due.length;
  } finally {
    tickBusy = false;
  }
}

export function listUptimeMonitors(db: Db, now = Date.now()): UptimeMonitorView[] {
  const rows = db.select().from(uptimeMonitors).orderBy(asc(uptimeMonitors.createdAt)).all();
  if (rows.length === 0) return [];
  const since = now - DAY_MS;

  // 1 aggregated query for 24h uptime across all monitors (eliminates N+1)
  const aggRows = db
    .select({
      monitorId: uptimeChecks.monitorId,
      total: sql<number>`count(*)`,
      upCount: sql<number>`coalesce(sum(case when ${uptimeChecks.ok} = 1 then 1 else 0 end), 0)`,
    })
    .from(uptimeChecks)
    .where(gte(uptimeChecks.checkedAt, since))
    .groupBy(uptimeChecks.monitorId)
    .all();
  const aggMap = new Map(aggRows.map((r) => [r.monitorId, { total: Number(r.total ?? 0), upCount: Number(r.upCount ?? 0) }]));

  // 1 query for recent check dots (last 24 per monitor using SQLite window function)
  const recentRows = db.$client
    .prepare(
      `SELECT monitor_id, ok, status_code, latency_ms, checked_at FROM (
        SELECT monitor_id, ok, status_code, latency_ms, checked_at,
               ROW_NUMBER() OVER (PARTITION BY monitor_id ORDER BY checked_at DESC) AS rn
        FROM uptime_checks
        WHERE checked_at >= ?
      ) WHERE rn <= 24 ORDER BY checked_at ASC`,
    )
    .all(since) as Array<{ monitor_id: string; ok: number; status_code: number | null; latency_ms: number | null; checked_at: number }>;
  const recentMap = new Map<string, Array<{ ok: boolean; statusCode: number | null; latencyMs: number | null; checkedAt: number }>>();
  for (const r of recentRows) {
    let list = recentMap.get(r.monitor_id);
    if (!list) {
      list = [];
      recentMap.set(r.monitor_id, list);
    }
    list.push({ ok: r.ok === 1, statusCode: r.status_code, latencyMs: r.latency_ms, checkedAt: r.checked_at });
  }

  return rows.map((m) => {
    const agg = aggMap.get(m.id);
    const total = agg?.total ?? 0;
    const upCount = agg?.upCount ?? 0;
    const uptime24h = total > 0 ? Math.round((upCount / total) * 1000) / 10 : null;
    const recentChecks = recentMap.get(m.id) ?? [];

    return {
      id: m.id,
      name: m.name,
      url: m.url,
      intervalSec: m.intervalSec,
      timeoutMs: m.timeoutMs,
      enabled: m.enabled,
      lastStatus: (m.lastStatus === 'up' || m.lastStatus === 'down' ? m.lastStatus : 'pending') as 'up' | 'down' | 'pending',
      lastCode: m.lastCode ?? null,
      lastLatencyMs: m.lastLatencyMs ?? null,
      lastError: m.lastError ?? null,
      sslDaysLeft: m.sslDaysLeft ?? null,
      sslValidTo: m.sslValidTo ?? null,
      lastCheckedAt: m.lastCheckedAt ?? null,
      createdAt: m.createdAt,
      uptime24h,
      recentChecks,
    };
  });
}
