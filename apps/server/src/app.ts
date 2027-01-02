import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);
const COMPRESSIBLE_CT = /^(application\/(json|javascript|xml)|text\/|image\/svg\+xml)/i;
import { healthRoutes } from './routes/health.js';
import { setupRoutes } from './routes/setup.js';
import { authRoutes } from './routes/auth.js';
import cookie from '@fastify/cookie';
import { adminUserRoutes } from './routes/admin-users.js';
import { accountRoutes } from './routes/account.js';
import { adminConnectionRoutes } from './routes/admin-connections.js';
import { adminDockerRoutes } from './routes/admin-docker.js';
import { adminSelfUpdateRoutes } from './routes/admin-self-update.js';
import { adminDiskRoutes } from './routes/admin-disks.js';
import { adminProjectsRoutes } from './routes/admin-projects.js';
import { realComposeRunner, type ComposeRunner } from './server/projects/compose.js';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { wsRoutes } from './routes/ws.js';
import { serverRoutes } from './routes/server.js';
import { mediaRoutes } from './routes/media.js';
import { casaRoutes } from './routes/casa.js';
import { adminCasaRoutes } from './routes/admin-casa.js';
import { adminNotificationRoutes } from './routes/admin-notifications.js';
import { adminMonitorRoutes } from './routes/admin-monitors.js';
import { adminBackupRoutes } from './routes/admin-backups.js';
import { adminRulesRoutes } from './routes/admin-rules.js';
import { avisosRoutes } from './routes/avisos.js';
import { ntfyHookRoutes } from './botones/ntfy.js';
import { deployWebhookRoutes } from './routes/deploy-webhook.js';
import { startProjectDeployPoller, type GitPort } from './server/projects/git-deploy.js';
import { startButtons } from './botones/service.js';
import { startAlertsRealtime, type AlertsRealtimeHandle } from './alerts/realtime.js';
import { startCasaRealtime, startEnergyPublisher } from './casa/service.js';
import { createServerMonitor, type ServerMonitor } from './server/glances/sampler.js';
import type { DockerPort } from './server/docker/port.js';
import { DockerodePort } from './server/docker/dockerode.js';
import { getDockerService, type DockerService } from './server/docker/service.js';
import { createIconStore, type IconStore } from './server/docker/icons.js';
import type { PanelActions } from './server/docker/watcher.js';
import { createHub, type Hub } from './realtime/hub.js';
import { makeGuards } from './auth/guards.js';
import { makeCsrfHook } from './auth/csrf.js';
import { BusyError } from './auth/passwords.js';
import { createMediaWatcher, type MediaWatcher } from './media/realtime.js';
import { createMediaService } from './media/service.js';
import type { IMediaService } from './media/types.js';
import type { HaPort } from './casa/ha-types.js';
import type { Go2RtcPort } from './casa/go2rtc.js';
import { createOnvifMotionWatcher, type OnvifMotionPort } from './casa/onvif-motion.js';
import { stopAllOnvifRecordings } from './casa/onvif-events.js';

const ADMIN_ROUTES = new WeakMap<FastifyInstance, { method: string; url: string }[]>();
/** Routes registered under /api/admin (to check that all of them require admin). */
export function adminRoutes(app: FastifyInstance) {
  return ADMIN_ROUTES.get(app) ?? [];
}
import type { Config } from './config.js';
import { setLanguage } from './i18n/index.js';
import { getSettings } from './settings/store.js';
import type { Db } from './db/index.js';

export interface AppDeps {
  version: string;
  config: Config;
  db: Db;
  clock?: () => number;
  hub?: Hub;
  /** Folder with the built web app (apps/web/dist). */
  webRoot?: string;
  monitor?: ServerMonitor;
  docker?: DockerPort;
  /** Shared Docker service instance (single stats/inspect cache across routes, watcher, alerts & sampler). */
  dockerService?: DockerService;
  /** Demo mode (VIGIARR_FAKE_DOCKER): simulated Docker, Glances and Home Assistant. */
  demo?: boolean;
  /** Container icon store (catalog + local download). */
  icons?: IconStore;
  /** fetch used to download icons (injectable in tests and demo mode). */
  iconFetch?: typeof fetch;
  /** Recent panel actions on containers (so they are not mistaken for crashes). */
  panelActions?: PanelActions;
  /** Containers with a panel operation in progress (update, roll back…). */
  dockerLocks?: Set<string>;
  /** Containers deliberately stopped by the user (so they do not alert as crashes). */
  manualStoppedContainers?: Set<string>;
  /** Last log review of each container (size and repeated errors). */
  containerLogs?: Record<string, import('./server/docker/health.js').LogInfo>;
  /** `docker compose` runner (injectable in tests). */
  compose?: ComposeRunner;
  /** For demo mode: simulated Glances. */
  glancesFetch?: typeof fetch;
  mediaService?: IMediaService;
  mediaWatcher?: MediaWatcher;
  /** Connection to Home Assistant (real, or simulated in the demo). Without it, Home is left unconfigured. */
  ha?: HaPort;
  /** Embedded or external go2rtc streaming manager for native ONVIF cameras. */
  go2rtc?: Go2RtcPort;
  /** Optional fetch injection for ONVIF camera tests. */
  onvifFetch?: typeof fetch;
  /** Real-time ONVIF PullPoint motion event watcher. */
  onvifMotion?: OnvifMotionPort;
  /** Background ONVIF motion polling (enabled by default, disable in unit tests if needed). */
  onvifMotionBackground?: boolean;
  /** Real-time publisher of notices and alerts over WebSocket. */
  alertsRealtime?: AlertsRealtimeHandle;
  /** Background Telegram polling and button sweep (on by default, except in tests). */
  buttonsBackground?: boolean;
  /** fetch used to download a movie or series poster (injectable in tests). */
  posterFetch?: typeof fetch;
  /** Optional fetch injection for external notifications in tests. */
  notificationsFetch?: typeof fetch;
  /** Optional Git runner injection for Auto-Deploy tests. */
  git?: GitPort;
  /** Background Git polling loop for Auto-Deploy (enabled by default, disable in unit tests if needed). */
  deployPolling?: boolean;
  /** Optional fetch injection for Vigiarr Vault backup destinations (WebDAV/S3) in tests. */
  backupFetch?: typeof fetch;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // Language of the server texts: the saved setting (each new app/DB starts from its own value).
  setLanguage(getSettings(deps.db).language);
  const app = Fastify({ trustProxy: deps.config.trustedProxies.length ? deps.config.trustedProxies : false, logger: false });
  await app.register(cookie);
  // Nobody can embed the panel in another site (clickjacking), not even another app on the same host.
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Frame-Options', 'DENY');
    // Routes that serve third-party content (photos) set their own, stricter CSP.
    if (!reply.hasHeader('Content-Security-Policy')) {
      const wsSources = new Set<string>();
      const rawHost = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
      if (/^(?:\[[0-9a-fA-F:]+\](?::\d{1,5})?|[a-zA-Z0-9.-]+(?::\d{1,5})?)$/.test(rawHost)) {
        wsSources.add(`ws://${rawHost}`);
        wsSources.add(`wss://${rawHost}`);
      }
      if (deps.config.publicUrl) {
        try {
          const pu = new URL(deps.config.publicUrl);
          wsSources.add(`${pu.protocol === 'https:' ? 'wss:' : 'ws:'}//${pu.host}`);
        } catch {
          /* ignore */
        }
      }
      const connectSrc = wsSources.size ? `'self' ${[...wsSources].join(' ')}` : "'self'";
      reply.header(
        'Content-Security-Policy',
        `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob: https:; media-src 'self' blob:; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com; connect-src ${connectSrc}; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`,
      );
    }
    reply.header('Permissions-Policy', 'geolocation=(), payment=(), usb=(), microphone=(self), camera=()');
    // HSTS only if the request arrived over https (req.protocol honors X-Forwarded-Proto from trusted proxies).
    if (req.protocol === 'https') reply.header('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    reply.header('X-Content-Type-Options', 'nosniff');
    if (req.url.startsWith('/api/')) {
      reply.header('Referrer-Policy', 'same-origin');
    } else {
      reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    }

    // Native gzip/brotli compression for compressible payloads > 1 KB (reduces JSON/JS/CSS traffic 65-75%).
    const ae = req.headers['accept-encoding'];
    if (
      typeof ae === 'string' &&
      !reply.hasHeader('Content-Encoding') &&
      (typeof payload === 'string' || Buffer.isBuffer(payload))
    ) {
      const ct = String(reply.getHeader('content-type') ?? '');
      if (COMPRESSIBLE_CT.test(ct)) {
        const raw = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
        if (raw.byteLength >= 1024) {
          reply.header('Vary', 'Accept-Encoding');
          if (ae.includes('br')) {
            const compressed = await brotliAsync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
            reply.header('Content-Encoding', 'br');
            reply.removeHeader('Content-Length');
            return compressed;
          }
          if (ae.includes('gzip')) {
            const compressed = await gzipAsync(raw, { level: 6 });
            reply.header('Content-Encoding', 'gzip');
            reply.removeHeader('Content-Length');
            return compressed;
          }
        }
      }
    }
    return payload;
  });
  app.setErrorHandler((err: FastifyError, _req, reply) => {
    if (err instanceof BusyError) return reply.code(503).send({ error: 'busy' });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.code ?? 'bad_request' });
    app.log.error(err);
    return reply.code(500).send({ error: 'internal' });
  });
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });
  deps.hub ??= createHub();
  deps.monitor ??= createServerMonitor(deps);
  deps.docker ??= new DockerodePort();
  deps.icons ??= createIconStore({ dataDir: deps.config.dataDir, fetchImpl: deps.iconFetch, offline: deps.config.offline });
  deps.dockerService = getDockerService(deps, deps.docker);
  deps.panelActions ??= new Map();
  deps.dockerLocks ??= new Set();
  deps.compose ??= realComposeRunner;
  deps.mediaService ??= createMediaService(deps, deps.iconFetch);
  deps.mediaWatcher ??= createMediaWatcher(deps.hub, deps.mediaService);
  deps.mediaWatcher.start(3000);
  deps.alertsRealtime ??= startAlertsRealtime(deps);
  deps.onvifMotion ??= createOnvifMotionWatcher(deps, { background: deps.onvifMotionBackground ?? !deps.demo });
  deps.onvifMotion.sync();
  const stopButtons = startButtons(deps, { enabled: deps.buttonsBackground });
  const stopCasa = ((a, b) => () => { a(); b(); })(startCasaRealtime(deps), startEnergyPublisher(deps));
  const stopDeployPoller = deps.deployPolling === false ? () => undefined : startProjectDeployPoller(deps);
  app.addHook('onClose', async () => {
    deps.mediaWatcher?.stop();
    deps.alertsRealtime?.stop();
    deps.onvifMotion?.stop();
    stopAllOnvifRecordings();
    stopCasa();
    stopButtons();
    stopDeployPoller();
  });
  app.addHook('onRequest', makeCsrfHook(deps.config.publicUrl));
  const list: { method: string; url: string }[] = [];
  ADMIN_ROUTES.set(app, list);
  app.addHook('onRoute', (r) => {
    if (r.url.startsWith('/api/admin/')) for (const m of [r.method].flat()) if (m !== 'HEAD') list.push({ method: m, url: r.url });
  });
  const guards = makeGuards(deps.db, deps.clock ?? Date.now);
  await app.register(
    async (api) => {
      await api.register(healthRoutes, { version: deps.version, startedAt: Date.now() });
      await api.register(setupRoutes, deps);
      await api.register(authRoutes, deps);
      await api.register(accountRoutes, { ...deps, prefix: '/account' });
      await api.register(wsRoutes, { ...deps, hub: deps.hub!, docker: deps.docker! });
      await api.register(serverRoutes, { ...deps, monitor: deps.monitor!, docker: deps.docker!, prefix: '/server' });
      await api.register(mediaRoutes, { ...deps, prefix: '/media' });
      await api.register(casaRoutes, { ...deps, prefix: '/casa' });
      await api.register(avisosRoutes, deps);
      await api.register(ntfyHookRoutes, deps);
      await api.register(deployWebhookRoutes, deps);
      await api.register(
        async (admin) => {
          admin.addHook('preHandler', guards.requireAdmin);
          await admin.register(adminUserRoutes, deps);
          await admin.register(adminConnectionRoutes, deps);
          await admin.register(adminDockerRoutes, { ...deps, docker: deps.docker! });
          await admin.register(adminSelfUpdateRoutes, deps);
          await admin.register(adminDiskRoutes, { ...deps, docker: deps.docker! });
          await admin.register(adminProjectsRoutes, { ...deps, docker: deps.docker! });
          await admin.register(adminCasaRoutes, deps);
          await admin.register(adminNotificationRoutes, deps);
          await admin.register(adminMonitorRoutes, deps);
          await admin.register(adminBackupRoutes, deps);
          await admin.register(adminRulesRoutes, deps);
        },
        { prefix: '/admin' },
      );
    },
    { prefix: '/api' },
  );
  if (deps.webRoot) {
    // wildcard: also serves files that appear after the web app is rebuilt.
    // Assets have a hash in their name, so they are cached forever; the HTML is served without cache
    // (otherwise, after a deploy the browser keeps an index pointing to assets that no longer exist → blank screen).
    await app.register(fastifyStatic, {
      root: deps.webRoot,
      wildcard: true,
      preCompressed: true,
      index: false,
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        const clean = filePath.replace(/\.(br|gz)$/i, '');
        if (clean.includes('/assets/') || clean.includes('\\assets\\') || clean.includes('/fonts/') || clean.includes('\\fonts\\')) {
          reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (clean.endsWith('sw.js')) {
          reply.header('Cache-Control', 'no-cache');
        } else if (!clean.endsWith('.html')) {
          reply.header('Cache-Control', 'public, max-age=3600');
        }
      },
    });
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0];
      const isAppRoute = (req.method === 'GET' || req.method === 'HEAD') && !path.startsWith('/api') && !path.startsWith('/assets/') && !/\.[a-z0-9]+$/i.test(path);
      if (isAppRoute) return reply.header('Cache-Control', 'no-store').type('text/html').sendFile('index.html');
      return reply.code(404).send({ error: 'not_found' });
    });
    app.get('/', (_req, reply) => reply.header('Cache-Control', 'no-store').type('text/html').sendFile('index.html'));
  }
  return app;
}
