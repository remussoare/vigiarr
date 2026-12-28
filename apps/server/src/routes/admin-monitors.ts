import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { logAudit } from '../audit/log.js';
import {
  checkMonitorNow,
  createUptimeMonitor,
  deleteUptimeMonitor,
  isBlockedMonitorUrl,
  listUptimeMonitors,
  probeExternalUrl,
  updateUptimeMonitor,
} from '../server/uptime/monitor.js';

const MAX_MONITORS = 50;

const SafeHttpUrl = z
  .string()
  .trim()
  .url()
  .max(500)
  .refine((u) => isBlockedMonitorUrl(u) === null, 'invalid_monitor_url');

const MonitorCreateBody = z.object({
  name: z.string().trim().min(1).max(80),
  url: SafeHttpUrl,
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
    const body = (req.body ?? {}) as { url?: string; timeoutMs?: number };
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const blocked = isBlockedMonitorUrl(url);
    if (blocked) return reply.code(400).send({ error: 'invalid_monitor_url', detail: blocked });
    const res = await probeExternalUrl(url, { timeoutMs: body.timeoutMs });
    return res;
  });

  app.post('/monitors', async (req, reply) => {
    const rawUrl = typeof (req.body as { url?: unknown } | undefined)?.url === 'string' ? (req.body as { url: string }).url.trim() : '';
    const urlBlocked = rawUrl ? isBlockedMonitorUrl(rawUrl) : null;
    if (urlBlocked) return reply.code(400).send({ error: 'invalid_monitor_url', detail: urlBlocked });
    const parsed = MonitorCreateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    if (listUptimeMonitors(deps.db, clock()).length >= MAX_MONITORS) {
      return reply.code(400).send({ error: 'too_many_monitors' });
    }
    const created = createUptimeMonitor(deps.db, parsed.data, clock());
    logAudit(
      deps.db,
      { userId: req.user?.id ?? null, action: 'admin.monitor.create', target: created.name, details: { url: created.url } },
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
    const rawUrl = typeof (req.body as { url?: unknown } | undefined)?.url === 'string' ? (req.body as { url: string }).url.trim() : '';
    const urlBlocked = rawUrl ? isBlockedMonitorUrl(rawUrl) : null;
    if (urlBlocked) return reply.code(400).send({ error: 'invalid_monitor_url', detail: urlBlocked });
    const parsed = MonitorUpdateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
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
}
