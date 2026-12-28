import { statSync } from 'node:fs';
import { join } from 'node:path';
import { and, asc, count, desc, eq, gte, lt } from 'drizzle-orm';
import type { DockerPort } from './port.js';
import { readLines } from './logs.js';
import { getLanguage, t } from '../../i18n/index.js';
import type { Db } from '../../db/index.js';
import { containerSamples, systemEvents } from '../../db/schema.js';

const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;
const KEEP = 7 * D;

export type AlertKind = 'restarts' | 'ram' | 'cpu' | 'log_size' | 'log_errors';
export interface ContainerAlert {
  kind: AlertKind;
  severity: 'warn' | 'bad';
  title: string;
  detail: string;
}
export interface ContainerHealth {
  restarts24h: number;
  restarts7d: number;
  /** Timestamp (ms) of the last unexpected crash/restart recorded for this container, if any. */
  lastCrashAt: number | null;
  alerts: ContainerAlert[];
}
/** What is known about a container's log (filled in by the periodic check). */
export interface LogInfo {
  sizeBytes: number | null;
  /** Does it have a size limit (max-size) or a driver that does not grow endlessly? */
  limited: boolean;
  errors: Record<string, number>;
}
type Sampled = { name: string; state: string; stats?: { cpuPercent: number; memBytes: number } };

/** Typical errors that, when repeated, point to a permissions, disk or database problem. */
export const LOG_PATTERNS: [string, RegExp][] = [
  ['permission denied', /permission denied|EACCES/i],
  ['no space left', /no space left on device|ENOSPC/i],
  ['read-only file system', /read-only file system|EROFS/i],
  ['database is locked', /database is locked/i],
];
const LOG_REPEAT = 5;
const LOG_BIG = 500e6;
const LOG_BIG_UNLIMITED = 100e6;

export function logFindings(lines: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) for (const [k, re] of LOG_PATTERNS) if (re.test(l)) out[k] = (out[k] ?? 0) + 1;
  return out;
}

/** Stores CPU/RAM of running containers and deletes anything older than 7 days. */
export function sampleContainers(db: Db, list: Sampled[], now: number): void {
  const rows = list.filter((c) => c.state === 'running' && c.stats).map((c) => ({ name: c.name, at: now, cpu: c.stats!.cpuPercent, mem: c.stats!.memBytes }));
  if (rows.length) db.insert(containerSamples).values(rows).run();
  db.delete(containerSamples).where(lt(containerSamples.at, now - KEEP)).run();
}

export function containerHistory(db: Db, name: string, range: '24h' | '7d', now: number): { at: number; cpu: number; mem: number }[] {
  return db
    .select({ at: containerSamples.at, cpu: containerSamples.cpu, mem: containerSamples.mem })
    .from(containerSamples)
    .where(and(eq(containerSamples.name, name), gte(containerSamples.at, now - (range === '24h' ? D : KEEP))))
    .orderBy(asc(containerSamples.at))
    .all();
}

const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1).replace('.', getLanguage() === 'es' ? ',' : '.')} GB` : `${Math.round(n / 1e6)} MB`);

export function containerAlerts(db: Db, list: Sampled[], logs: Record<string, LogInfo>, now: number): Record<string, ContainerHealth> {
  const out: Record<string, ContainerHealth> = {};
  if (list.length === 0) return out;

  // 3 aggregated SQLite queries instead of 5*N queries + loading thousands of rows into JS RAM
  const crashRows = db.$client
    .prepare(
      `SELECT target,
              SUM(CASE WHEN at >= ? THEN 1 ELSE 0 END) AS r24,
              SUM(CASE WHEN at >= ? THEN 1 ELSE 0 END) AS r7d,
              MAX(at) AS last_at
       FROM system_events
       WHERE type = 'container.died'
       GROUP BY target`,
    )
    .all(now - D, now - KEEP) as Array<{ target: string | null; r24: number; r7d: number; last_at: number | null }>;
  const crashMap = new Map(crashRows.filter((r) => r.target).map((r) => [r.target!, r]));

  const memRows = db.$client
    .prepare(
      `SELECT name, COUNT(*) AS cnt, AVG(mem) AS avg_mem
       FROM container_samples
       WHERE at >= ? AND at < ?
       GROUP BY name`,
    )
    .all(now - KEEP, now - 15 * MIN) as Array<{ name: string; cnt: number; avg_mem: number }>;
  const memMap = new Map(memRows.map((r) => [r.name, r]));

  const cpuRows = db.$client
    .prepare(
      `SELECT name, COUNT(*) AS cnt, AVG(cpu) AS avg_cpu
       FROM container_samples
       WHERE at >= ?
       GROUP BY name`,
    )
    .all(now - 15 * MIN) as Array<{ name: string; cnt: number; avg_cpu: number }>;
  const cpuMap = new Map(cpuRows.map((r) => [r.name, r]));

  for (const c of list) {
    const cr = crashMap.get(c.name);
    const restarts24h = Number(cr?.r24 ?? 0);
    const restarts7d = Number(cr?.r7d ?? 0);
    const lastCrashAt = cr?.last_at ?? null;
    const alerts: ContainerAlert[] = [];
    if (restarts24h >= 2) alerts.push({ kind: 'restarts', severity: restarts24h >= 5 ? 'bad' : 'warn', title: t('docker.health.restarts.title', { n: restarts24h }), detail: t('docker.health.restarts.detail', { n: restarts7d }) });

    if (c.state === 'running' && c.stats) {
      const m = memMap.get(c.name);
      if (m && m.cnt >= 12) {
        const avg = m.avg_mem;
        if (c.stats.memBytes > 256e6 && c.stats.memBytes > 2 * avg) {
          alerts.push({ kind: 'ram', severity: 'warn', title: t('docker.health.ram.title'), detail: t('docker.health.ram.detail', { now: mb(c.stats.memBytes), avg: mb(avg) }) });
        }
      }
      const cp = cpuMap.get(c.name);
      if (cp && cp.cnt >= 3 && cp.avg_cpu > 80) {
        alerts.push({ kind: 'cpu', severity: 'warn', title: t('docker.health.cpu.title'), detail: t('docker.health.cpu.detail', { pct: Math.round(cp.avg_cpu) }) });
      }
    }

    const log = logs[c.name];
    if (log?.sizeBytes != null && (log.sizeBytes > LOG_BIG || (!log.limited && log.sizeBytes > LOG_BIG_UNLIMITED))) {
      alerts.push({ kind: 'log_size', severity: 'warn', title: t('docker.health.logSize.title'), detail: t(log.limited ? 'docker.health.logSize.detail' : 'docker.health.logSize.detailUnlimited', { size: mb(log.sizeBytes) }) });
    }
    const repeated = Object.entries(log?.errors ?? {}).filter(([, n]) => n >= LOG_REPEAT);
    if (repeated.length) {
      alerts.push({
        kind: 'log_errors',
        severity: repeated.some(([k]) => k === 'no space left' || k === 'read-only file system') ? 'bad' : 'warn',
        title: t('docker.health.logErrors.title', { list: repeated.map(([k]) => k).join(', ') }),
        detail: repeated.map(([k, n]) => t('docker.health.logErrors.item', { key: k, n })).join(' · '),
      });
    }
    out[c.name] = { restarts24h, restarts7d, lastCrashAt, alerts };
  }
  return out;
}

/**
 * Checks the log of each running container: file size (read through the server mount),
 * whether it has a size limit and the typical errors in its last 300 lines.
 */
export async function scanLogs(docker: DockerPort, hostRoot: string | undefined): Promise<Record<string, LogInfo>> {
  const out: Record<string, LogInfo> = {};
  for (const c of await docker.listContainers()) {
    if (c.State !== 'running' || c.Labels?.['vigiarr.task'] === 'true') continue;
    const name = (c.Names[0] ?? c.Id).replace(/^\//, '');
    try {
      const ins = (await docker.inspectContainer(c.Id)) as Awaited<ReturnType<DockerPort['inspectContainer']>> & { LogPath?: string };
      const cfg = (ins.HostConfig.LogConfig ?? {}) as { Type?: string; Config?: Record<string, string> };
      const limited = cfg.Type === 'local' || cfg.Type === 'journald' || cfg.Type === 'none' || !!cfg.Config?.['max-size'];
      let sizeBytes: number | null = null;
      if (hostRoot && ins.LogPath) {
        try {
          sizeBytes = statSync(join(hostRoot, ins.LogPath)).size;
        } catch {
          /* no access to the file */
        }
      }
      const lines = await readLines(await docker.logs(c.Id, { tail: 300, follow: false }));
      out[name] = { sizeBytes, limited, errors: logFindings(lines.map((l) => l.text)) };
    } catch {
      /* container that disappears in between */
    }
  }
  return out;
}
