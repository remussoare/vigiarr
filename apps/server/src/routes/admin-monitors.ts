import net from 'node:net';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { logAudit } from '../audit/log.js';
import { getMeta } from '../server/docker/meta.js';
import { extractProxyUrls, isInternal } from '../server/docker/model.js';
import {
  checkMonitorNow,
  createUptimeMonitor,
  deleteUptimeMonitor,
  isBlockedMonitorTarget,
  isBlockedMonitorUrl,
  listUptimeMonitors,
  probeMonitor,
  tickUptimeMonitors,
  updateUptimeMonitor,
  type UptimeMonitorKind,
} from '../server/uptime/monitor.js';

const MAX_MONITORS = 50;

function isPublicHttpsDomain(rawUrl: string): boolean {
  if (isBlockedMonitorUrl(rawUrl) !== null) return false;
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || !host.includes('.')) return false;
  // Reject raw IPv4/IPv6 addresses (including private LAN IPs)
  if (net.isIP(host) !== 0) return false;
  // Reject local-only mDNS/LAN suffixes
  if (/\.(local|lan|internal|home\.arpa|localdomain)$/i.test(host)) return false;
  return true;
}

function normalizeMonitorUrl(rawUrl: string): string {
  const u = new URL(rawUrl);
  const path = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host.toLowerCase()}${path}`;
}

const MonitorCreateBody = z.object({
  name: z.string().trim().min(1).max(80),
  url: z.string().trim().min(1).max(500),
  kind: z.enum(['http', 'tcp']).default('http'),
  expectedKeyword: z.string().trim().max(200).nullable().optional(),
  retriesBeforeDown: z.number().int().min(1).max(5).default(1),
  allowLan: z.boolean().default(false),
  intervalSec: z.number().int().min(15).max(3600).default(60),
  timeoutMs: z.number().int().min(1000).max(30_000).default(8000),
  enabled: z.boolean().default(true),
});

const MonitorUpdateBody = MonitorCreateBody.partial();

export async function adminMonitorRoutes(app: FastifyInstance, deps: AppDeps) {
  const clock = deps.clock ?? Date.now;

  app.get('/monitors', async () => ({
    monitors: listUptimeMonitors(deps.db, clock()),
  }));

  app.post('/monitors/test', async (req, reply) => {
    const body = (req.body ?? {}) as {
      url?: string;
      kind?: UptimeMonitorKind;
      expectedKeyword?: string | null;
      allowLan?: boolean;
      timeoutMs?: number;
    };
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const kind: UptimeMonitorKind = body.kind === 'tcp' ? 'tcp' : 'http';
    const allowLan = Boolean(body.allowLan);
    const blocked = isBlockedMonitorTarget(url, kind, { allowLan });
    if (blocked) return reply.code(400).send({ error: 'invalid_monitor_url', detail: blocked });
    const res = await probeMonitor({
      url,
      kind,
      timeoutMs: body.timeoutMs,
      expectedKeyword: body.expectedKeyword ?? null,
      allowLan,
    });
    return res;
  });

  app.post('/monitors/check-all', async (req) => {
    const checked = await tickUptimeMonitors(deps.db, { now: clock(), force: true });
    logAudit(deps.db, { userId: req.user?.id ?? null, action: 'admin.monitor.check_all', target: 'uptime_monitors', details: { checked } }, clock);
    deps.alertsRealtime?.trigger(true);
    return { checked, monitors: listUptimeMonitors(deps.db, clock()) };
  });

  app.post('/monitors', async (req, reply) => {
    const parsed = MonitorCreateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const urlBlocked = isBlockedMonitorTarget(parsed.data.url, parsed.data.kind, { allowLan: parsed.data.allowLan });
    if (urlBlocked) return reply.code(400).send({ error: 'invalid_monitor_url', detail: urlBlocked });
    if (listUptimeMonitors(deps.db, clock()).length >= MAX_MONITORS) {
      return reply.code(400).send({ error: 'too_many_monitors' });
    }
    const created = createUptimeMonitor(deps.db, parsed.data, clock());
    logAudit(
      deps.db,
      { userId: req.user?.id ?? null, action: 'admin.monitor.create', target: created.name, details: { url: created.url, kind: created.kind } },
      clock,
    );
    if (created.enabled) {
      await checkMonitorNow(deps.db, created.id, { now: clock() }).catch(() => undefined);
      deps.alertsRealtime?.trigger(true);
    }
    const view = listUptimeMonitors(deps.db, clock()).find((m) => m.id === created.id) ?? created;
    return reply.code(201).send(view);
  });

  app.put('/monitors/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = MonitorUpdateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const existing = listUptimeMonitors(deps.db, clock()).find((m) => m.id === id);
    if (!existing) return reply.code(404).send({ error: 'not_found' });
    const nextUrl = parsed.data.url ?? existing.url;
    const nextKind = parsed.data.kind ?? existing.kind;
    const nextAllowLan = parsed.data.allowLan ?? existing.allowLan;
    if (parsed.data.url !== undefined || parsed.data.kind !== undefined || parsed.data.allowLan !== undefined) {
      const urlBlocked = isBlockedMonitorTarget(nextUrl, nextKind, { allowLan: nextAllowLan });
      if (urlBlocked) return reply.code(400).send({ error: 'invalid_monitor_url', detail: urlBlocked });
    }
    const upd = updateUptimeMonitor(deps.db, id, parsed.data);
    if (!upd.updated) return reply.code(404).send({ error: 'not_found' });
    logAudit(deps.db, { userId: req.user?.id ?? null, action: 'admin.monitor.update', target: id }, clock);
    if (upd.shouldRecheck) {
      await checkMonitorNow(deps.db, id, { now: clock() }).catch(() => undefined);
    }
    deps.alertsRealtime?.trigger(true);
    const view = listUptimeMonitors(deps.db, clock()).find((m) => m.id === id);
    return view ?? { ok: true };
  });

  app.delete('/monitors/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!deleteUptimeMonitor(deps.db, id)) return reply.code(404).send({ error: 'not_found' });
    logAudit(deps.db, { userId: req.user?.id ?? null, action: 'admin.monitor.delete', target: id }, clock);
    deps.alertsRealtime?.trigger(true);
    return reply.code(204).send();
  });

  app.post('/monitors/:id/check', async (req, reply) => {
    const { id } = req.params as { id: string };
    const res = await checkMonitorNow(deps.db, id, { now: clock() });
    if (!res) return reply.code(404).send({ error: 'not_found' });
    deps.alertsRealtime?.trigger(true);
    const view = listUptimeMonitors(deps.db, clock()).find((m) => m.id === id);
    return { result: res, monitor: view ?? null };
  });

  app.post('/monitors/import-proxy', async (req) => {
    if (!deps.docker) return { imported: 0, monitors: [] };
    const now = clock();
    const containers = await deps.docker.listContainers().catch(() => []);
    const metaMap = getMeta(deps.db);
    const existing = listUptimeMonitors(deps.db, now);
    const existingUrls = new Set(
      existing.map((m) => {
        try {
          return normalizeMonitorUrl(m.url);
        } catch {
          return m.url.toLowerCase().replace(/\/+$/, '');
        }
      }),
    );

    const created: ReturnType<typeof createUptimeMonitor>[] = [];
    let totalCount = existing.length;

    for (const c of containers) {
      if (totalCount >= MAX_MONITORS) break;
      if (isInternal(c)) continue;
      const cname = (c.Names[0] ?? c.Id).replace(/^\//, '');
      const meta = metaMap.get(cname);
      const candidates: string[] = [
        ...extractProxyUrls(c.Labels),
        ...(c.Labels?.['vigiarr.url'] ? [c.Labels['vigiarr.url']] : []),
        ...(meta?.url ? [meta.url] : []),
        ...(meta?.links ?? []),
      ];

      const validForContainer: string[] = [];
      for (const raw of candidates) {
        const trimmed = raw.trim();
        if (!isPublicHttpsDomain(trimmed)) continue;
        const norm = normalizeMonitorUrl(trimmed);
        if (existingUrls.has(norm)) continue;
        existingUrls.add(norm);
        validForContainer.push(norm);
      }

      for (let i = 0; i < validForContainer.length; i++) {
        if (totalCount >= MAX_MONITORS) break;
        const url = validForContainer[i];
        const host = new URL(url).hostname;
        const label = validForContainer.length > 1 ? `${cname} (${host})` : cname;
        const row = createUptimeMonitor(deps.db, { name: label.slice(0, 80), url }, now);
        created.push(row);
        totalCount++;
      }
    }

    if (created.length > 0) {
      logAudit(
        deps.db,
        {
          userId: req.user?.id ?? null,
          action: 'admin.monitor.import_proxy',
          target: 'uptime_monitors',
          details: { imported: created.length, urls: created.map((m) => m.url) },
        },
        clock,
      );
      deps.alertsRealtime?.trigger(true);
    }

    return { imported: created.length, monitors: created };
  });
}
