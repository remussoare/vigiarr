import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { listUptimeMonitors } from '../server/uptime/monitor.js';
import { getNetworkOverview } from '../server/network/dns-vpn.js';
import type { AppDeps } from '../app.js';
import { makeGuards } from '../auth/guards.js';
import { canAccessModule, canControlDocker } from '../auth/permissions.js';
import { containerAlerts, containerHistory } from '../server/docker/health.js';
import { METRICS, RANGES, fsGrowth, queryHistory } from '../server/glances/history.js';
import { createServerMonitor, type ServerMonitor } from '../server/glances/sampler.js';
import type { DockerPort } from '../server/docker/port.js';
import { getDockerService } from '../server/docker/service.js';
import { DockerBusyError, DockerCallError, DockerConflictError, DockerUnavailableError, NotFoundError, ProtectedError, SelfProtectedError, restartStack, runAction } from '../server/docker/actions.js';
import type { FastifyReply } from 'fastify';
import { findContainer, isInternal, nameOf } from '../server/docker/actions.js';
import { readLines, redactLogLine } from '../server/docker/logs.js';
import { getMeta } from '../server/docker/meta.js';
import { containerSheet } from '../server/docker/inspect.js';
import { getUpdates } from '../server/docker/updates.js';
import { createMaintenance } from '../server/maintenance/scheduler.js';
import { recentRuns } from '../server/maintenance/runs.js';
import { activityFeed } from '../server/activity/store.js';

/** Translates Docker errors into HTTP responses. */
export function dockerError(e: unknown, reply: FastifyReply) {
  if (e instanceof SelfProtectedError) return reply.code(409).send({ error: 'self_protected' });
  if (e instanceof NotFoundError) return reply.code(404).send({ error: 'not_found' });
  if (e instanceof DockerUnavailableError) return reply.code(503).send({ error: 'docker_unavailable' });
  if (e instanceof ProtectedError) return reply.code(409).send({ error: 'protected' });
  if (e instanceof DockerBusyError) return reply.code(409).send({ error: 'busy' });
  if (e instanceof DockerConflictError) return reply.code(409).send({ error: 'conflict', detail: e.message });
  if (e instanceof DockerCallError) return reply.code(502).send({ error: 'docker_error', detail: e.message });
  // Any other failure during an operation: it is logged, but the internal detail is not sent.
  console.error('Docker operation:', (e as Error).message);
  return reply.code(502).send({ error: 'docker_error' });
}

const HistoryQ = z.object({ metric: z.enum(METRICS as [string, ...string[]]), range: z.enum(RANGES as [string, ...string[]]) });

/** /api/server/*: read access for all users with a session (family included). */
export async function serverRoutes(app: FastifyInstance, deps: AppDeps & { monitor: ServerMonitor; docker: DockerPort }) {
  const docker = getDockerService(deps);
  const clock = deps.clock ?? Date.now;
  const guards = makeGuards(deps.db, clock);
  app.addHook('preHandler', guards.requireAuth);

  app.get('/now', async (req, reply) => {
    if (!canAccessModule(req.user, 'servidor')) return reply.code(403).send({ error: 'forbidden' });
    return deps.monitor.latest() ?? (await deps.monitor.tick());
  });
  app.get('/monitors', async (req, reply) => {
    if (!canAccessModule(req.user, 'servidor')) return reply.code(403).send({ error: 'forbidden' });
    return { monitors: listUptimeMonitors(deps.db, clock()) };
  });

  app.get('/network', async (req, reply) => {
    if (!canAccessModule(req.user, 'servidor')) return reply.code(403).send({ error: 'forbidden' });
    const force = (req.query as { force?: string }).force === '1';
    return getNetworkOverview(deps, { force });
  });

  // Downloaded icon of a container (same host, long cache: the name is stable).
  app.get('/icons/:file', async (req, reply) => {
    const f = deps.icons!.file((req.params as { file: string }).file);
    if (!f) return reply.code(404).send({ error: 'not_found' });
    reply
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .type(f.type);
    return reply.send(readFileSync(f.path));
  });

  // Health of each container: restarts in 24 h / 7 days and warnings (abnormal usage, logs).
  app.get('/containers/health', async (req, reply) => {
    if (!canAccessModule(req.user, 'docker')) return reply.code(403).send({ error: 'forbidden' });
    const r = await docker.list({ lanHost: req.hostname });
    if (!r.available) return {};
    return containerAlerts(deps.db, r.containers, deps.containerLogs ?? {}, clock());
  });

  app.get('/containers/:name/history', async (req, reply) => {
    if (!canAccessModule(req.user, 'docker')) return reply.code(403).send({ error: 'forbidden' });
    const range = (req.query as { range?: string }).range ?? '24h';
    if (range !== '24h' && range !== '7d') return reply.code(400).send({ error: 'invalid_query' });
    return containerHistory(deps.db, (req.params as { name: string }).name, range, clock());
  });

  app.get('/containers', async (req, reply) => {
    if (!canAccessModule(req.user, 'docker')) return reply.code(403).send({ error: 'forbidden' });
    const r = await docker.list({ lanHost: req.hostname });
    if (!r.available) return r;
    const all = req.user?.role === 'admin' && (req.query as { all?: string }).all === '1';
    return { available: true, host: r.host ?? null, containers: all ? r.containers : r.containers.filter((c) => c.status !== 'hidden') };
  });

  const Action = z.object({ name: z.string().min(1).max(255), action: z.enum(['start', 'stop', 'restart']) });
  app.post('/containers/:name/:action', async (req, reply) => {
    if (!canControlDocker(req.user)) return reply.code(403).send({ error: 'forbidden' });
    const p = Action.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    try {
      await runAction({ ...deps, docker: deps.docker }, req.user!, p.data.name, p.data.action);
      return reply.code(204).send();
    } catch (e) {
      return dockerError(e, reply);
    }
  });

  app.post('/stacks/:stack/restart', async (req, reply) => {
    if (!canControlDocker(req.user)) return reply.code(403).send({ error: 'forbidden' });
    const { stack } = req.params as { stack: string };
    try {
      await restartStack({ ...deps, docker: deps.docker }, req.user!, stack);
      return reply.code(204).send();
    } catch (e) {
      return dockerError(e, reply);
    }
  });

  const isHiddenForFamily = (raw: Awaited<ReturnType<typeof findContainer>>['raw']): boolean => {
    if (isInternal(raw)) return true;
    if (raw.Labels?.['vigiarr.hide'] === 'true') return true;
    return getMeta(deps.db).get(nameOf(raw))?.status === 'hidden';
  };

  app.get('/containers/:name/logs', async (req, reply) => {
    if (!canAccessModule(req.user, 'docker')) return reply.code(403).send({ error: 'forbidden' });
    const { name } = req.params as { name: string };
    const tail = Math.min(Math.max(Number((req.query as { tail?: string }).tail ?? 200) || 200, 1), 2000);
    try {
      const { raw } = await findContainer(deps.docker, name);
      if (req.user?.role !== 'admin' && isHiddenForFamily(raw)) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      const lines = await readLines(await deps.docker.logs(raw.Id, { tail, follow: false }));
      return { lines: req.user?.role === 'admin' ? lines : lines.map(redactLogLine) };
    } catch (e) {
      return dockerError(e, reply);
    }
  });

  app.get('/containers/:name/sheet', async (req, reply) => {
    if (!canAccessModule(req.user, 'docker')) return reply.code(403).send({ error: 'forbidden' });
    const { name } = req.params as { name: string };
    try {
      const { raw } = await findContainer(deps.docker, name);
      if (req.user?.role !== 'admin' && isHiddenForFamily(raw)) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      return containerSheet(await deps.docker.inspectContainer(raw.Id));
    } catch (e) {
      return dockerError(e, reply);
    }
  });

  app.get('/updates', async (req, reply) => {
    if (!canAccessModule(req.user, 'docker')) return reply.code(403).send({ error: 'forbidden' });
    return [...getUpdates(deps.db).values()].map((u) => ({ image: u.image, status: u.status, checkedAt: u.checkedAt }));
  });

  // Activity center: running actions, scheduled tasks and history (panel actions + scheduled runs).
  app.get('/activity', async (req) => {
    const q = req.query as { before?: string; beforeId?: string; limit?: string; filter?: string };
    const filter = q.filter === 'passed' || q.filter === 'failed' || q.filter === 'scheduled' ? q.filter : undefined;
    const before = Number(q.before);
    const limit = q.limit === undefined ? 20 : Math.min(Math.max(Number(q.limit) || 20, 1), 50);
    // The role and module permissions decide which categories it sees and whether it receives technical details: family never does.
    return activityFeed(deps, req.user!.role, {
      historyLimit: limit,
      filter,
      user: req.user,
      ...(Number.isFinite(before) && before > 0 ? { before, beforeId: q.beforeId } : {}),
    });
  });

  app.get('/maintenance', async (req, reply) => {
    if (!canAccessModule(req.user, 'servidor')) return reply.code(403).send({ error: 'forbidden' });
    const m = createMaintenance(deps);
    return { schedule: m.schedule(), runs: recentRuns(deps.db), toolsAvailable: await deps.docker.ping().catch(() => false) };
  });

  // Growth rate of each filesystem and days until full (with the 30-day history).
  let growthCache: { at: number; value: unknown } | undefined;
  app.get('/growth', async (req, reply) => {
    if (!canAccessModule(req.user, 'servidor')) return reply.code(403).send({ error: 'forbidden' });
    const g = (deps.monitor.latest() ?? (await deps.monitor.tick())).glances;
    if (!g.available) return {};
    if (growthCache && clock() - growthCache.at < 10 * 60_000) return growthCache.value;
    const value = fsGrowth(deps.db, g.snapshot.fs, clock());
    growthCache = { at: clock(), value };
    return value;
  });

  app.get('/history', async (req, reply) => {
    if (!canAccessModule(req.user, 'servidor')) return reply.code(403).send({ error: 'forbidden' });
    const q = HistoryQ.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid_query' });
    return queryHistory(deps.db, q.data.metric as never, q.data.range as never, clock());
  });
}

export { createServerMonitor };
