import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { createMediaService } from '../media/service.js';
import type { IMediaService, MediaUserContext } from '../media/types.js';
import { makeGuards } from '../auth/guards.js';
import { canAccessModule, canManageDownloads } from '../auth/permissions.js';
import { DownloadPrioritySchema } from '@vigiarr/shared';
import { t } from '../i18n/index.js';
import { startActivityRun } from '../server/activity/store.js';

const PriorityBody = z.object({
  priority: DownloadPrioritySchema,
});

const ToggleAllBody = z.object({
  pause: z.boolean(),
});

const RequestBody = z.object({
  tmdbId: z.number(),
  mediaType: z.enum(['movie', 'tv']),
  seasons: z.union([z.array(z.number()), z.literal('all')]).optional(),
  title: z.string().trim().max(240).optional(),
});

export async function mediaRoutes(app: FastifyInstance, deps: AppDeps & { mediaService?: IMediaService }) {
  const guards = makeGuards(deps.db, deps.clock ?? Date.now);
  app.addHook('preHandler', guards.requireAuth);
  app.addHook('preHandler', async (req, reply) => {
    if (!canAccessModule(req.user, 'multimedia')) return reply.code(403).send({ error: 'forbidden' });
  });

  const mediaService = deps.mediaService ?? createMediaService(deps);

  /** Records the action done from the panel in Activity (kind `media`); the technical error stays only in `details`. */
  async function tracked<T>(req: { user?: { id: number; username: string } }, title: string, target: string, fn: () => Promise<T>, okOf: (v: T) => boolean = () => true): Promise<T> {
    const h = startActivityRun(deps, { kind: 'media', target: `media:${target}`, userId: req.user!.id, by: req.user!.username, details: { title } });
    h.step(title);
    try {
      const v = await fn();
      if (okOf(v)) h.done();
      else h.fail(t('media.activity.failed'));
      return v;
    } catch (e) {
      h.fail(t('media.activity.noResponse'), { error: (e as Error).message });
      throw e;
    }
  }

  const userCtx = (req: { user?: { id: number; role: 'admin' | 'family'; seerrUserId: number | null } }): MediaUserContext | undefined =>
    req.user ? { userId: req.user.id, role: req.user.role, seerrUserId: req.user.seerrUserId } : undefined;

  app.get('/overview', async (req) => {
    return mediaService.getOverview(userCtx(req));
  });

  app.get('/search', async (req) => {
    const q = (req.query as { q?: string }).q ?? '';
    return mediaService.search(q);
  });

  app.get('/trailer', async (req) => {
    const q = req.query as { tmdbId?: string; type?: string; title?: string; year?: string; alt?: string };
    const tmdbId = q.tmdbId ? parseInt(q.tmdbId, 10) : undefined;
    const mediaType = q.type === 'tv' ? 'tv' : 'movie';
    const title = q.title?.trim() || undefined;
    const year = q.year ? parseInt(q.year, 10) : undefined;
    const altIndex = q.alt ? parseInt(q.alt, 10) : 0;
    const trailerKey = await mediaService.getTrailer(tmdbId, mediaType, title, year, altIndex);
    return { trailerKey };
  });

  app.delete('/library/:id', { preHandler: guards.requireAdmin }, async (req) => {
    const rawId = (req.params as { id: string }).id;
    const id = decodeURIComponent(rawId);
    const q = req.query as { deleteFiles?: string; deleteSeries?: string; title?: string };
    const deleteFiles = q.deleteFiles !== 'false';
    const deleteSeries = q.deleteSeries !== 'false';
    const itemTitle = q.title?.trim();
    const label = itemTitle
      ? t('media.activity.deleteFromLibraryNamed', { title: itemTitle })
      : t('media.activity.deleteFromLibrary');
    const ok = await tracked(req, label, 'library', () => mediaService.deleteLibraryItem(id, { deleteFiles, deleteSeries, title: itemTitle }), Boolean);
    void deps.mediaWatcher?.broadcastNow();
    return { success: ok };
  });

  app.post('/downloads/:id/pause', async (req, reply) => {
    if (!canManageDownloads(req.user)) return reply.code(403).send({ error: 'forbidden' });
    const rawId = (req.params as { id: string }).id;
    const id = decodeURIComponent(rawId);
    const validDownloadId =
      /^(?:dl-item-[a-zA-Z0-9_-]{1,64}|(?:transmission|radarr|sonarr):\d{1,12}|qbittorrent:[a-fA-F0-9]{8,64}|sabnzbd:[a-zA-Z0-9_-]{1,128})$/.test(id);
    if (!validDownloadId) return reply.code(400).send({ error: 'invalid_id' });
    const q = req.query as { title?: string };
    const b = req.body as { title?: string } | undefined;
    const itemTitle = (b?.title ?? q?.title)?.trim();
    const label = itemTitle
      ? t('media.activity.pauseDownloadNamed', { title: itemTitle })
      : t('media.activity.pauseDownload');
    try {
      const res = await tracked(req, label, 'downloads', () => mediaService.pauseDownload(id));
      void deps.mediaWatcher?.broadcastNow();
      return res;
    } catch (e: any) {
      return reply.code(404).send({ error: e.message });
    }
  });

  app.post('/downloads/:id/resume', async (req, reply) => {
    if (!canManageDownloads(req.user)) return reply.code(403).send({ error: 'forbidden' });
    const rawId = (req.params as { id: string }).id;
    const id = decodeURIComponent(rawId);
    const validDownloadId =
      /^(?:dl-item-[a-zA-Z0-9_-]{1,64}|(?:transmission|radarr|sonarr):\d{1,12}|qbittorrent:[a-fA-F0-9]{8,64}|sabnzbd:[a-zA-Z0-9_-]{1,128})$/.test(id);
    if (!validDownloadId) return reply.code(400).send({ error: 'invalid_id' });
    const q = req.query as { title?: string };
    const b = req.body as { title?: string } | undefined;
    const itemTitle = (b?.title ?? q?.title)?.trim();
    const label = itemTitle
      ? t('media.activity.resumeDownloadNamed', { title: itemTitle })
      : t('media.activity.resumeDownload');
    try {
      const res = await tracked(req, label, 'downloads', () => mediaService.resumeDownload(id));
      void deps.mediaWatcher?.broadcastNow();
      return res;
    } catch (e: any) {
      return reply.code(404).send({ error: e.message });
    }
  });

  app.post('/downloads/:id/priority', async (req, reply) => {
    if (!canManageDownloads(req.user)) return reply.code(403).send({ error: 'forbidden' });
    const rawId = (req.params as { id: string }).id;
    const id = decodeURIComponent(rawId);
    const body = PriorityBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_priority' });
    try {
      const res = await mediaService.setPriority(id, body.data.priority);
      void deps.mediaWatcher?.broadcastNow();
      return res;
    } catch (e: any) {
      return reply.code(404).send({ error: e.message });
    }
  });

  app.delete('/downloads/:id', async (req, reply) => {
    if (!canManageDownloads(req.user)) return reply.code(403).send({ error: 'forbidden' });
    const rawId = (req.params as { id: string }).id;
    const id = decodeURIComponent(rawId);
    const validDownloadId =
      /^(?:dl-item-[a-zA-Z0-9_-]{1,64}|(?:transmission|radarr|sonarr):\d{1,12}|qbittorrent:[a-fA-F0-9]{8,64}|sabnzbd:[a-zA-Z0-9_-]{1,128})$/.test(id);
    if (!validDownloadId) return reply.code(400).send({ error: 'invalid_id' });
    const q = req.query as { title?: string };
    const itemTitle = q?.title?.trim();
    const label = itemTitle
      ? t('media.activity.cancelDownloadNamed', { title: itemTitle })
      : t('media.activity.cancelDownload');
    const ok = await tracked(req, label, 'downloads', () => mediaService.cancelDownload(id), Boolean);
    void deps.mediaWatcher?.broadcastNow();
    return { success: ok };
  });

  app.post('/downloads/toggle-all', async (req, reply) => {
    if (!canManageDownloads(req.user)) return reply.code(403).send({ error: 'forbidden' });
    const body = ToggleAllBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_body' });
    const res = await tracked(req, t(body.data.pause ? 'media.activity.pauseAll' : 'media.activity.resumeAll'), 'downloads', () => mediaService.toggleAllDownloads(body.data.pause));
    void deps.mediaWatcher?.broadcastNow();
    return res;
  });

  app.get('/requests', async (req) => {
    if (!mediaService.listRequests) return { connected: false, requests: [] };
    return mediaService.listRequests(userCtx(req));
  });

  app.post('/requests', async (req, reply) => {
    const body = RequestBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_body' });
    const itemTitle = body.data.title?.trim();
    const seasonSuffix =
      body.data.mediaType === 'tv' && Array.isArray(body.data.seasons) && body.data.seasons.length > 0
        ? ` (${body.data.seasons.map((s) => `T${s}`).join(', ')})`
        : '';
    const label = itemTitle
      ? t(body.data.mediaType === 'tv' ? 'media.activity.requestSeriesNamed' : 'media.activity.requestMovieNamed', {
          title: `${itemTitle}${seasonSuffix}`,
        })
      : t(body.data.mediaType === 'tv' ? 'media.activity.requestSeries' : 'media.activity.requestMovie');
    const res = await tracked(
      req,
      label,
      'requests',
      () => mediaService.requestSeerr(body.data.tmdbId, body.data.mediaType, body.data.seasons, userCtx(req)),
      (r) => r.success !== false,
    );
    void deps.mediaWatcher?.broadcastNow();
    return res;
  });

  app.post('/requests/:id/approve', { preHandler: guards.requireAdmin }, async (req, reply) => {
    const requestId = parseInt((req.params as { id: string }).id, 10);
    if (!Number.isInteger(requestId) || requestId <= 0) return reply.code(400).send({ error: 'invalid_id' });
    const b = req.body as { title?: string } | undefined;
    const itemTitle = b?.title?.trim();
    const label = itemTitle
      ? t('media.activity.approveRequestNamed', { title: itemTitle })
      : t('media.activity.approveRequest');
    const res = await tracked(
      req,
      label,
      'requests',
      () => (mediaService.approveRequest ? mediaService.approveRequest(requestId) : Promise.resolve({ success: false })),
      (r) => r.success !== false,
    );
    void deps.mediaWatcher?.broadcastNow();
    return res;
  });

  app.post('/requests/:id/decline', { preHandler: guards.requireAdmin }, async (req, reply) => {
    const requestId = parseInt((req.params as { id: string }).id, 10);
    if (!Number.isInteger(requestId) || requestId <= 0) return reply.code(400).send({ error: 'invalid_id' });
    const b = req.body as { title?: string } | undefined;
    const itemTitle = b?.title?.trim();
    const label = itemTitle
      ? t('media.activity.declineRequestNamed', { title: itemTitle })
      : t('media.activity.declineRequest');
    const res = await tracked(
      req,
      label,
      'requests',
      () => (mediaService.declineRequest ? mediaService.declineRequest(requestId) : Promise.resolve({ success: false })),
      (r) => r.success !== false,
    );
    void deps.mediaWatcher?.broadcastNow();
    return res;
  });

  app.post('/requests/:id/cancel', async (req, reply) => {
    const requestId = parseInt((req.params as { id: string }).id, 10);
    if (!Number.isInteger(requestId) || requestId <= 0) return reply.code(400).send({ error: 'invalid_id' });
    const b = req.body as { title?: string } | undefined;
    const itemTitle = b?.title?.trim();
    const label = itemTitle
      ? t('media.activity.cancelRequestNamed', { title: itemTitle })
      : t('media.activity.cancelRequest');
    const res = await tracked<{ success: boolean; forbidden?: boolean }>(
      req,
      label,
      'requests',
      () =>
        mediaService.cancelSeerrRequestById
          ? mediaService.cancelSeerrRequestById(requestId, userCtx(req))
          : Promise.resolve({ success: false }),
      (r) => r.success !== false,
    );
    if (res.forbidden) return reply.code(403).send({ error: 'forbidden' });
    void deps.mediaWatcher?.broadcastNow();
    return { success: res.success };
  });

  app.delete('/requests/:tmdbId', async (req, reply) => {
    const tmdbId = parseInt((req.params as { tmdbId: string }).tmdbId, 10);
    if (!Number.isInteger(tmdbId) || tmdbId <= 0) return reply.code(400).send({ error: 'invalid_id' });
    const q = req.query as { mediaType?: 'movie' | 'tv'; title?: string };
    const mediaType = q.mediaType === 'tv' ? 'tv' : 'movie';
    const itemTitle = q.title?.trim();
    const label = itemTitle
      ? t('media.activity.cancelRequestNamed', { title: itemTitle })
      : t('media.activity.cancelRequest');
    const res = await tracked<{ success: boolean; forbidden?: boolean }>(req, label, 'requests', () =>
      mediaService.cancelSeerrRequest(tmdbId, mediaType, userCtx(req)),
    );
    if (res.forbidden) return reply.code(403).send({ error: 'forbidden' });
    void deps.mediaWatcher?.broadcastNow();
    return { success: res.success };
  });

  app.get('/seerr/tv/:tmdbId/seasons', async (req) => {
    const tmdbId = parseInt((req.params as { tmdbId: string }).tmdbId, 10);
    const q = req.query as { title?: string };
    return mediaService.getTvSeasons(tmdbId, q?.title);
  });

  app.get('/stream/:id', async (req, reply) => {
    const rawId = (req.params as { id: string }).id;
    const id = decodeURIComponent(rawId);
    return mediaService.streamMedia(id, req, reply);
  });

  const handlePoster = async (
    source: string,
    idOrPath: string,
    reply: import('fastify').FastifyReply,
  ) => {
    if (source !== 'jellyfin' && source !== 'plex' && source !== 'radarr' && source !== 'sonarr') {
      return reply.code(400).send({ error: 'invalid_source' });
    }
    if (!idOrPath || !mediaService.fetchPoster) return reply.code(404).send({ error: 'not_found' });
    const img = await mediaService.fetchPoster(source, idOrPath);
    if (!img) return reply.code(404).send({ error: 'not_found' });
    return reply
      .header('Content-Type', img.contentType)
      .header('Cache-Control', 'private, max-age=86400')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .send(img.bytes);
  };

  app.get('/poster/:source', async (req, reply) => {
    const { source } = req.params as { source: string };
    const path = (req.query as { path?: string }).path ?? '';
    return handlePoster(source, path, reply);
  });

  app.get('/poster/:source/:id', async (req, reply) => {
    const { source, id } = req.params as { source: string; id: string };
    return handlePoster(source, decodeURIComponent(id), reply);
  });

  app.get('/discover/:section', async (req) => {
    const section = (req.params as { section: string }).section;
    const q = req.query as { page?: string };
    const page = q.page ? parseInt(q.page, 10) : 1;
    return mediaService.getDiscoverSection(section, page);
  });

  app.post('/watched/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return await mediaService.toggleWatched(id, req.user?.id);
    } catch (e: any) {
      return reply.code(404).send({ error: e.message });
    }
  });
}
