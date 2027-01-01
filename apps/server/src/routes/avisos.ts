import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AlertsSummary } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { makeGuards } from '../auth/guards.js';
import { evaluateAlerts } from '../alerts/engine.js';
import { getDismissedAlerts, saveDismissedAlert, clearDismissedAlerts } from '../alerts/store.js';
import { withoutDismissed } from '../alerts/realtime.js';
import { outcomeText, pressButton } from '../botones/press.js';
import { readPhoto, readPhotoMeta } from '../botones/photo.js';
import { actionOf, getButton } from '../botones/store.js';
import { casaState } from '../casa/service.js';
import {
  allowedCamerasOf,
  allowedZonesOf,
  canAccessModule,
  canControlDocker,
  canManageDownloads,
  filterAlertsForUser,
  isCameraAllowed,
  isZoneAllowed,
} from '../auth/permissions.js';

const DismissSchema = z.object({
  id: z.string().min(1),
});

export async function avisosRoutes(app: FastifyInstance, deps: AppDeps) {
  const clock = deps.clock ?? Date.now;
  const guards = makeGuards(deps.db, clock);

  // Requires authentication (regular users and administrators can see the alerts)
  app.addHook('preHandler', guards.requireAuth);

  /** Summary without the dismissed ones: the one from the evaluation in progress or a new one (never two at once). */
  async function current(): Promise<AlertsSummary> {
    const dismissed = getDismissedAlerts(deps.db);
    const cached = deps.alertsRealtime?.getLatest();
    if (cached) return withoutDismissed(cached, dismissed);
    if (deps.alertsRealtime) return deps.alertsRealtime.evaluateNow();
    return withoutDismissed(await evaluateAlerts(deps), dismissed);
  }

  // GET /api/avisos: full summary and list of alerts (filtered by user RBAC; quick actions are admin-only).
  app.get('/avisos', async (req) => {
    const s = await current();
    return filterAlertsForUser(s, req.user, casaState(deps).devices);
  });

  // GET /api/avisos/count: quick count for badges / bell (filtered by user RBAC).
  app.get('/avisos/count', async (req) => {
    const { total, criticos, graves, avisos, info } = filterAlertsForUser(await current(), req.user, casaState(deps).devices);
    return { total, criticos, graves, avisos, info };
  });

  // POST /api/avisos/boton/:id: press an alert button (single use), enforcing RBAC for the underlying action.
  app.post('/avisos/boton/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = getButton(deps.db, id);
    if (row && row.channel === 'alert') {
      const what = actionOf(row);
      if (what.kind === 'docker' && !canControlDocker(req.user)) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (what.kind === 'media_torrents' && !canManageDownloads(req.user)) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (what.kind === 'camera_motion' && req.user!.role !== 'admin') {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (what.kind === 'casa') {
        if (!canAccessModule(req.user, 'casa')) return reply.code(403).send({ error: 'forbidden' });
        if (allowedZonesOf(req.user) !== null) {
          if (what.action === 'lights_off') return reply.code(403).send({ error: 'forbidden' });
          const dev = casaState(deps).devices[what.entityId];
          if (!dev || !isZoneAllowed(req.user, dev.zone)) return reply.code(403).send({ error: 'forbidden' });
        }
      }
    }
    const o = await pressButton(deps, id, { name: req.user!.username, channel: 'alert', userId: req.user!.id });
    deps.alertsRealtime?.trigger(true);
    const text = outcomeText(o);
    if (o.kind === 'unknown') return reply.code(404).send({ error: 'not_found', detail: text });
    if (o.kind === 'expired') return reply.code(410).send({ error: 'expired', detail: text });
    if (o.kind === 'already') return reply.code(409).send({ error: 'already', detail: text });
    if (o.kind === 'failed') return reply.code(502).send({ error: 'failed', detail: o.line });
    return { ok: true, text: o.line };
  });

  // GET /api/avisos/foto/:key: an alert's camera photo or poster (session + RBAC required).
  app.get('/avisos/foto/:key', async (req, reply) => {
    const key = (req.params as { key: string }).key;
    const meta = readPhotoMeta(deps, key);
    if (meta?.kind === 'poster') {
      if (!canAccessModule(req.user, 'multimedia')) return reply.code(403).send({ error: 'forbidden' });
    } else if (meta?.kind === 'camera') {
      if (!canAccessModule(req.user, 'casa') || !isCameraAllowed(req.user, meta.cameraId)) {
        return reply.code(403).send({ error: 'forbidden' });
      }
    } else if (req.user!.role !== 'admin') {
      // Legacy photo without metadata: fail closed if user lacks both casa/multimedia or has camera restrictions.
      if ((!canAccessModule(req.user, 'casa') && !canAccessModule(req.user, 'multimedia')) || allowedCamerasOf(req.user) !== null) {
        return reply.code(403).send({ error: 'forbidden' });
      }
    }
    const photo = readPhoto(deps, key);
    if (!photo) return reply.code(404).send({ error: 'not_found' });
    return reply
      .header('Cache-Control', 'private, max-age=3600')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('X-Content-Type-Options', 'nosniff')
      .type(photo.contentType).send(photo.body);
  });

  // POST /api/avisos/dismiss: persistently silence an alert
  // Dismissing or restoring changes what everyone sees: administrator only.
  app.post('/avisos/dismiss', { preHandler: guards.requireAdmin }, async (req, reply) => {
    const p = DismissSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    saveDismissedAlert(deps.db, p.data.id);
    deps.alertsRealtime?.trigger(true);
    return { ok: true, dismissed: p.data.id };
  });

  // POST /api/avisos/reset: restore silenced alerts
  app.post('/avisos/reset', { preHandler: guards.requireAdmin }, async () => {
    clearDismissedAlerts(deps.db);
    deps.alertsRealtime?.trigger(true);
    return { ok: true };
  });
}
