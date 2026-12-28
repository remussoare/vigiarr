import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { DockerPort } from '../server/docker/port.js';
import { InvalidDeviceError } from '../server/docker/tools.js';
import { DEFAULT_SCHEDULE, DiskBusyError, NoSuchDiskError, ToolsUnavailableError, createMaintenance } from '../server/maintenance/scheduler.js';
import { getSettings, saveSettings } from '../settings/store.js';
import { logAudit } from '../audit/log.js';

const Schedule = z.object({
  smartShort: z.enum(['off', 'daily']).optional(),
  smartLong: z.enum(['off', 'weekly', 'monthly']).optional(),
  raidCheck: z.enum(['off', 'monthly']).optional(),
  hour: z.number().int().min(0).max(23).optional(),
  weekday: z.number().int().min(0).max(6).optional(),
});

/** /api/admin/disks/*: disk maintenance, administrator only. */
export async function adminDiskRoutes(app: FastifyInstance, deps: AppDeps & { docker: DockerPort }) {
  const m = createMaintenance(deps);
  const fail = (e: unknown, reply: import('fastify').FastifyReply) => {
    if (e instanceof InvalidDeviceError) return reply.code(400).send({ error: 'invalid_device' });
    if (e instanceof NoSuchDiskError) return reply.code(404).send({ error: 'not_found' });
    if (e instanceof DiskBusyError) return reply.code(409).send({ error: 'busy' });
    if (e instanceof ToolsUnavailableError) return reply.code(503).send({ error: 'tools_unavailable' });
    throw e;
  };

  app.post('/disks/:device/smart-test', async (req, reply) => {
    const type = (req.body as { type?: string } | undefined)?.type;
    if (type !== 'short' && type !== 'long') return reply.code(400).send({ error: 'invalid_body' });
    try {
      return reply.code(202).send({ id: await m.startSmartTest((req.params as { device: string }).device, type, req.user!) });
    } catch (e) {
      return fail(e, reply);
    }
  });

  app.post('/disks/raid/:md/check', async (req, reply) => {
    try {
      return reply.code(202).send({ id: await m.startRaidCheck((req.params as { md: string }).md, req.user!) });
    } catch (e) {
      return fail(e, reply);
    }
  });

  app.put('/disks/schedule', async (req, reply) => {
    const p = Schedule.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    const next = { ...DEFAULT_SCHEDULE, ...(getSettings(deps.db).maintenance ?? {}), ...p.data };
    saveSettings(deps.db, { maintenance: next });
    logAudit(deps.db, { userId: req.user!.id, action: 'disk.schedule', target: 'disks', details: next }, deps.clock);
    return next;
  });
}
