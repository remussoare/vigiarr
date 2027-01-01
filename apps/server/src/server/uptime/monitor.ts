/**
 * External services HTTP/HTTPS uptime & TLS certificate expiration monitor.
 * Probes configured URLs on schedule, records 48h check history in SQLite,
 * and exposes 24h uptime percentages + recent check dots for the UI & Alerts engine.
 */
import { randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { and, asc, eq, gte, lt, sql } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { uptimeChecks, uptimeDailyRollups, uptimeMonitors } from '../../db/schema.js';

export type UptimeMonitorKind = 'http' | 'tcp';

export interface UptimeMonitorView {
  id: string;
  name: string;
  url: string;
  kind: UptimeMonitorKind;
  expectedKeyword: string | null;
  retriesBeforeDown: number;
  consecutiveFailures: number;
  allowLan: boolean;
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
  uptime30d: number | null;
  recentChecks: Array<{ ok: boolean; statusCode: number | null; latencyMs: number | null; checkedAt: number }>;
}

export interface ProbeResult {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  error: string | null;
  sslDaysLeft: number | null;
  sslValidTo: number | null;
  previousStatus?: 'up' | 'down' | 'pending';
  newStatus?: 'up' | 'down' | 'pending';
}

const KEEP_CHECKS_MS = 48 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_KEYWORD_BODY_BYTES = 128 * 1024;
const KEEP_ROLLUP_DAYS = 90;

function dayStringUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function isPrivateLanIp(ip: string): boolean {
  const h = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
  if (/^(fc|fd)[0-9a-f]{2}:/i.test(h)) return true;
  return false;
}

function isLoopbackIp(ip: string): boolean {
  const h = ip.toLowerCase().replace(/^\[|\]$/g, '');
  return h === '::1' || /^127\./.test(h);
}

function extractIpv4Mapped(ip: string): string | null {
  const h = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h.startsWith('::ffff:')) return null;
  const rest = h.slice(7);
  if (net.isIPv4(rest)) return rest;
  const parts = rest.split(':');
  if (parts.length === 2) {
    const hi = parseInt(parts[0], 16);
    const lo = parseInt(parts[1], 16);
    if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return null;
}

function isBlockedIp(ip: string, opts: { allowLan?: boolean; port?: number | null } = {}): boolean {
  const h = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = extractIpv4Mapped(h);
  if (mapped) return isBlockedIp(mapped, opts);

  // Always blocked: cloud metadata (169.254.*), unspecified (0.0.0.0, ::), IPv6 link-local (fe80:*)
  if (h === '::' || h === '0.0.0.0' || /^169\.254\./.test(h) || /^0\./.test(h) || /^fe80:/i.test(h)) {
    return true;
  }
  // Always block internal go2rtc port (1984) on loopback
  if (isLoopbackIp(h)) {
    if (!opts.allowLan) return true;
    if (opts.port === 1984) return true;
    return false;
  }
  if (!opts.allowLan && isPrivateLanIp(h)) {
    return true;
  }
  return false;
}

export function parseTcpTarget(raw: string): { host: string; port: number } | null {
  let s = raw.trim();
  if (!s) return null;
  if (/^tcp:\/\//i.test(s)) s = s.slice(6);
  if (s.includes('/') || s.includes('@') || s.includes('?') || s.includes('#')) return null;
  let host = '';
  let portStr = '';
  if (s.startsWith('[')) {
    const end = s.indexOf(']:');
    if (end < 0) return null;
    host = s.slice(1, end).trim();
    portStr = s.slice(end + 2).trim();
  } else {
    const idx = s.lastIndexOf(':');
    if (idx <= 0) return null;
    host = s.slice(0, idx).trim();
    portStr = s.slice(idx + 1).trim();
  }
  if (!host || !/^\d+$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

export function isBlockedMonitorUrl(urlStr: string, opts: { allowLan?: boolean } = {}): string | null {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return 'URL inválida';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Solo HTTP/HTTPS';
  if (u.username || u.password) return 'Sin credenciales en URL';
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  if (h === 'localhost' || h.endsWith('.localhost')) {
    if (!opts.allowLan || port === 1984) return 'Host no permitido';
    return null;
  }
  if (isBlockedIp(h, { allowLan: opts.allowLan, port })) {
    return 'Host no permitido';
  }
  return null;
}

export function isBlockedMonitorTarget(
  target: string,
  kind: UptimeMonitorKind = 'http',
  opts: { allowLan?: boolean } = {},
): string | null {
  if (kind === 'tcp') {
    const parsed = parseTcpTarget(target);
    if (!parsed) return 'Destino TCP inválido (host:puerto)';
    const h = parsed.host.toLowerCase();
    if (h === 'localhost' || h.endsWith('.localhost')) {
      if (!opts.allowLan || parsed.port === 1984) return 'Host no permitido';
      return null;
    }
    if (isBlockedIp(h, { allowLan: opts.allowLan, port: parsed.port })) {
      return 'Host no permitido';
    }
    return null;
  }
  return isBlockedMonitorUrl(target, opts);
}

export async function isBlockedAfterDns(
  urlStr: string,
  opts: { allowLan?: boolean } = {},
): Promise<string | null> {
  const basic = isBlockedMonitorUrl(urlStr, opts);
  if (basic) return basic;
  const u = new URL(urlStr);
  const h = u.hostname.replace(/^\[|\]$/g, '');
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  if (net.isIP(h)) return isBlockedIp(h, { allowLan: opts.allowLan, port }) ? 'Host no permitido' : null;
  try {
    const addrs = await dns.lookup(h, { all: true });
    for (const a of addrs) {
      if (isBlockedIp(a.address, { allowLan: opts.allowLan, port })) return 'Host no permitido';
    }
  } catch {
    /* let fetch handle DNS failure cleanly */
  }
  return null;
}

async function isBlockedTcpAfterDns(
  target: string,
  opts: { allowLan?: boolean } = {},
): Promise<string | null> {
  const basic = isBlockedMonitorTarget(target, 'tcp', opts);
  if (basic) return basic;
  const parsed = parseTcpTarget(target)!;
  const h = parsed.host.replace(/^\[|\]$/g, '');
  if (net.isIP(h)) return isBlockedIp(h, { allowLan: opts.allowLan, port: parsed.port }) ? 'Host no permitido' : null;
  try {
    const addrs = await dns.lookup(h, { all: true });
    for (const a of addrs) {
      if (isBlockedIp(a.address, { allowLan: opts.allowLan, port: parsed.port })) return 'Host no permitido';
    }
  } catch {
    /* let net.createConnection handle DNS failure */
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

async function readBodyCapped(res: Response, maxBytes = MAX_KEYWORD_BODY_BYTES): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function probeTcpTarget(
  target: string,
  opts: { timeoutMs?: number; allowLan?: boolean; allowBlocked?: boolean } = {},
): Promise<ProbeResult> {
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 8000, 500), 30_000);
  const blocked = opts.allowBlocked ? null : await isBlockedTcpAfterDns(target, { allowLan: opts.allowLan });
  if (blocked) {
    return { ok: false, statusCode: null, latencyMs: 0, error: blocked, sslDaysLeft: null, sslValidTo: null };
  }
  const parsed = parseTcpTarget(target);
  if (!parsed) {
    return { ok: false, statusCode: null, latencyMs: 0, error: 'Destino TCP inválido', sslDaysLeft: null, sslValidTo: null };
  }

  const start = Date.now();
  return new Promise<ProbeResult>((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host: parsed.host, port: parsed.port, timeout: timeoutMs });
    const finish = (ok: boolean, error: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      socket.destroy();
      resolve({
        ok,
        statusCode: null,
        latencyMs: Math.max(1, Date.now() - start),
        error,
        sslDaysLeft: null,
        sslValidTo: null,
      });
    };
    const deadline = setTimeout(() => finish(false, 'Timeout'), timeoutMs);
    deadline.unref?.();
    socket.once('connect', () => finish(true, null));
    socket.once('timeout', () => finish(false, 'Timeout'));
    socket.once('error', (err: NodeJS.ErrnoException) => {
      finish(false, err?.code || err?.message?.slice(0, 140) || 'Connection error');
    });
  });
}

export async function probeExternalUrl(
  urlStr: string,
  opts: {
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    checkSsl?: boolean;
    allowBlocked?: boolean;
    allowLan?: boolean;
    expectedKeyword?: string | null;
  } = {},
): Promise<ProbeResult> {
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 8000, 1000), 30_000);
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const checkOpts = { allowLan: opts.allowLan };
  const blocked = opts.allowBlocked
    ? null
    : opts.fetchImpl
      ? isBlockedMonitorUrl(urlStr, checkOpts)
      : await isBlockedAfterDns(urlStr, checkOpts);
  if (blocked) {
    return { ok: false, statusCode: null, latencyMs: 0, error: blocked, sslDaysLeft: null, sslValidTo: null };
  }
  const parsed = new URL(urlStr);
  const keyword = opts.expectedKeyword?.trim() || '';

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
        const nextBlocked = opts.allowBlocked
          ? null
          : opts.fetchImpl
            ? isBlockedMonitorUrl(nextUrl, checkOpts)
            : await isBlockedAfterDns(nextUrl, checkOpts);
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
        try { await res.body?.cancel(); } catch { /* ignore */ }
      } else {
        ok = (res.status >= 200 && res.status < 300) || res.status === 401 || res.status === 403;
        if (!ok) {
          error = `HTTP ${res.status}`;
          try { await res.body?.cancel(); } catch { /* ignore */ }
        } else if (keyword) {
          const text = await readBodyCapped(res, MAX_KEYWORD_BODY_BYTES).catch(() => '');
          if (!text.includes(keyword)) {
            ok = false;
            error = 'Keyword not found';
          }
        } else {
          try { await res.body?.cancel(); } catch { /* ignore */ }
        }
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

export async function probeMonitor(
  monitor: {
    url: string;
    kind?: UptimeMonitorKind;
    timeoutMs?: number;
    expectedKeyword?: string | null;
    allowLan?: boolean;
  },
  opts: { fetchImpl?: typeof fetch; checkSsl?: boolean; allowBlocked?: boolean } = {},
): Promise<ProbeResult> {
  if (monitor.kind === 'tcp') {
    return probeTcpTarget(monitor.url, {
      timeoutMs: monitor.timeoutMs,
      allowLan: monitor.allowLan,
      allowBlocked: opts.allowBlocked,
    });
  }
  return probeExternalUrl(monitor.url, {
    timeoutMs: monitor.timeoutMs,
    fetchImpl: opts.fetchImpl,
    checkSsl: opts.checkSsl,
    allowBlocked: opts.allowBlocked,
    allowLan: monitor.allowLan,
    expectedKeyword: monitor.expectedKeyword,
  });
}

export function createUptimeMonitor(
  db: Db,
  input: {
    name: string;
    url: string;
    kind?: UptimeMonitorKind;
    expectedKeyword?: string | null;
    retriesBeforeDown?: number;
    allowLan?: boolean;
    intervalSec?: number;
    timeoutMs?: number;
    enabled?: boolean;
  },
  now = Date.now(),
) {
  const id = randomUUID();
  const kind: UptimeMonitorKind = input.kind === 'tcp' ? 'tcp' : 'http';
  const row = {
    id,
    name: input.name.trim(),
    url: input.url.trim(),
    kind,
    expectedKeyword: kind === 'http' && input.expectedKeyword?.trim() ? input.expectedKeyword.trim() : null,
    retriesBeforeDown: Math.min(Math.max(Math.round(input.retriesBeforeDown ?? 1), 1), 5),
    consecutiveFailures: 0,
    allowLan: Boolean(input.allowLan),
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
  patch: {
    name?: string;
    url?: string;
    kind?: UptimeMonitorKind;
    expectedKeyword?: string | null;
    retriesBeforeDown?: number;
    allowLan?: boolean;
    intervalSec?: number;
    timeoutMs?: number;
    enabled?: boolean;
  },
): { updated: boolean; shouldRecheck: boolean } {
  const existing = db.select().from(uptimeMonitors).where(eq(uptimeMonitors.id, id)).get();
  if (!existing) return { updated: false, shouldRecheck: false };
  const nextKind: UptimeMonitorKind = patch.kind !== undefined ? (patch.kind === 'tcp' ? 'tcp' : 'http') : existing.kind;
  const nextUrl = patch.url !== undefined ? patch.url.trim() : existing.url;
  const targetChanged = nextUrl !== existing.url || nextKind !== existing.kind;
  const reEnabled = patch.enabled === true && !existing.enabled;
  const nextKeyword =
    patch.expectedKeyword !== undefined
      ? nextKind === 'http' && patch.expectedKeyword?.trim()
        ? patch.expectedKeyword.trim()
        : null
      : nextKind === 'tcp'
        ? null
        : existing.expectedKeyword;
  db.update(uptimeMonitors)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.url !== undefined ? { url: nextUrl } : {}),
      ...(patch.kind !== undefined ? { kind: nextKind } : {}),
      ...(patch.expectedKeyword !== undefined || nextKind === 'tcp' ? { expectedKeyword: nextKeyword } : {}),
      ...(patch.retriesBeforeDown !== undefined ? { retriesBeforeDown: Math.min(Math.max(Math.round(patch.retriesBeforeDown), 1), 5) } : {}),
      ...(patch.allowLan !== undefined ? { allowLan: Boolean(patch.allowLan) } : {}),
      ...(patch.intervalSec !== undefined ? { intervalSec: Math.min(Math.max(patch.intervalSec, 15), 3600) } : {}),
      ...(patch.timeoutMs !== undefined ? { timeoutMs: Math.min(Math.max(patch.timeoutMs, 1000), 30_000) } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(targetChanged
        ? {
            lastStatus: 'pending',
            consecutiveFailures: 0,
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
  return { updated: true, shouldRecheck: (targetChanged || reEnabled) && (patch.enabled ?? existing.enabled) };
}

export function deleteUptimeMonitor(db: Db, id: string): boolean {
  const res = db.delete(uptimeMonitors).where(eq(uptimeMonitors.id, id)).run();
  return res.changes > 0;
}

function recordDailyRollup(db: Db, monitorId: string, now: number, ok: boolean, latencyMs: number): void {
  const day = dayStringUtc(now);
  const existing = db
    .select()
    .from(uptimeDailyRollups)
    .where(and(eq(uptimeDailyRollups.monitorId, monitorId), eq(uptimeDailyRollups.day, day)))
    .get();
  if (!existing) {
    db.insert(uptimeDailyRollups)
      .values({
        monitorId,
        day,
        totalChecks: 1,
        upChecks: ok ? 1 : 0,
        avgLatencyMs: latencyMs,
      })
      .run();
  } else {
    const nextTotal = existing.totalChecks + 1;
    const nextUp = existing.upChecks + (ok ? 1 : 0);
    const prevAvg = existing.avgLatencyMs ?? latencyMs;
    const nextAvg = Math.round((prevAvg * existing.totalChecks + latencyMs) / nextTotal);
    db.update(uptimeDailyRollups)
      .set({ totalChecks: nextTotal, upChecks: nextUp, avgLatencyMs: nextAvg })
      .where(and(eq(uptimeDailyRollups.monitorId, monitorId), eq(uptimeDailyRollups.day, day)))
      .run();
  }
}

export async function checkMonitorNow(
  db: Db,
  id: string,
  opts: { fetchImpl?: typeof fetch; checkSsl?: boolean; now?: number; allowBlocked?: boolean } = {},
): Promise<ProbeResult | null> {
  const m = db.select().from(uptimeMonitors).where(eq(uptimeMonitors.id, id)).get();
  if (!m) return null;
  const now = opts.now ?? Date.now();
  const res = await probeMonitor(
    {
      url: m.url,
      kind: m.kind,
      timeoutMs: m.timeoutMs,
      expectedKeyword: m.expectedKeyword,
      allowLan: m.allowLan,
    },
    {
      fetchImpl: opts.fetchImpl,
      checkSsl: opts.checkSsl,
      allowBlocked: opts.allowBlocked,
    },
  );

  db.insert(uptimeChecks)
    .values({
      monitorId: m.id,
      ok: res.ok,
      statusCode: res.statusCode,
      latencyMs: res.latencyMs,
      checkedAt: now,
    })
    .run();

  recordDailyRollup(db, m.id, now, res.ok, res.latencyMs);

  const prevStatus = (m.lastStatus === 'up' || m.lastStatus === 'down' ? m.lastStatus : 'pending') as 'up' | 'down' | 'pending';
  const retries = Math.max(1, m.retriesBeforeDown ?? 1);
  const consecutiveFailures = res.ok ? 0 : (m.consecutiveFailures ?? 0) + 1;
  const nextStatus: 'up' | 'down' | 'pending' = res.ok
    ? 'up'
    : consecutiveFailures >= retries
      ? 'down'
      : prevStatus;

  const hasSsl = m.kind !== 'tcp' && (res.sslDaysLeft != null || m.url.toLowerCase().startsWith('https://'));
  db.update(uptimeMonitors)
    .set({
      lastStatus: nextStatus,
      consecutiveFailures,
      lastCode: res.statusCode,
      lastLatencyMs: res.latencyMs,
      lastError: res.error,
      sslDaysLeft: hasSsl ? (res.sslDaysLeft ?? m.sslDaysLeft) : null,
      sslValidTo: hasSsl ? (res.sslValidTo ?? m.sslValidTo) : null,
      lastCheckedAt: now,
    })
    .where(eq(uptimeMonitors.id, m.id))
    .run();

  return { ...res, previousStatus: prevStatus, newStatus: nextStatus };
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
    const rollupCutoff = dayStringUtc(now - KEEP_ROLLUP_DAYS * DAY_MS);
    db.delete(uptimeDailyRollups).where(lt(uptimeDailyRollups.day, rollupCutoff)).run();
    return due.length;
  } finally {
    tickBusy = false;
  }
}

export function listUptimeMonitors(db: Db, now = Date.now()): UptimeMonitorView[] {
  const rows = db.select().from(uptimeMonitors).orderBy(asc(uptimeMonitors.createdAt)).all();
  if (rows.length === 0) return [];
  const since = now - DAY_MS;
  const day30Ago = dayStringUtc(now - 29 * DAY_MS);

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

  // 1 aggregated query for 30d SLA rollups across all monitors
  const rollupRows = db
    .select({
      monitorId: uptimeDailyRollups.monitorId,
      total: sql<number>`coalesce(sum(${uptimeDailyRollups.totalChecks}), 0)`,
      upCount: sql<number>`coalesce(sum(${uptimeDailyRollups.upChecks}), 0)`,
    })
    .from(uptimeDailyRollups)
    .where(gte(uptimeDailyRollups.day, day30Ago))
    .groupBy(uptimeDailyRollups.monitorId)
    .all();
  const rollupMap = new Map(rollupRows.map((r) => [r.monitorId, { total: Number(r.total ?? 0), upCount: Number(r.upCount ?? 0) }]));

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

    const r30 = rollupMap.get(m.id);
    const total30 = r30?.total ?? 0;
    const up30 = r30?.upCount ?? 0;
    const uptime30d = total30 > 0 ? Math.round((up30 / total30) * 1000) / 10 : null;

    const recentChecks = recentMap.get(m.id) ?? [];

    return {
      id: m.id,
      name: m.name,
      url: m.url,
      kind: (m.kind === 'tcp' ? 'tcp' : 'http') as UptimeMonitorKind,
      expectedKeyword: m.expectedKeyword ?? null,
      retriesBeforeDown: m.retriesBeforeDown ?? 1,
      consecutiveFailures: m.consecutiveFailures ?? 0,
      allowLan: Boolean(m.allowLan),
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
      uptime30d,
      recentChecks,
    };
  });
}
