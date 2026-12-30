import { getSettings } from '../settings/store.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import QRCode from 'qrcode';
import type { AppDeps } from '../app.js';
import { findUserByUsername, getUser, toPublicUser } from '../users/repo.js';
import { verifyPassword, hashPassword, BusyError } from '../auth/passwords.js';
import { clearFailedLogins, IP_MAX_FAILURES, releaseAttempt, reserveAttempt, USER_MAX_FAILURES, USER_WINDOW_MS, WINDOW_MS, DAY_MS } from '../auth/rate-limit.js';
import { createSession, getSession, revokeSession, revokeSessionByToken, sessionIdOf, SESSION_COOKIE } from '../auth/sessions.js';
import { setSessionCookie } from '../auth/cookie.js';
import { makeGuards } from '../auth/guards.js';
import { newTotpSecret, otpauthUrl, verifyTotp } from '../auth/totp.js';
import { encryptSecret, decryptSecret } from '../crypto/secrets.js';
import { users } from '../db/schema.js';
import { makeIsHome } from '../net/home.js';
import { logAudit } from '../audit/log.js';
import { getConnection } from '../connections/store.js';
import { listOnvifCameras } from '../casa/onvif-store.js';
import { isHostMetricsAvailable } from '../server/glances/host-metrics.js';
import type { ServiceId } from '@vigiarr/shared';

const Login = z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(1024) });
const TotpBody = z.object({ code: z.string().trim().max(16) });
// Hash to equalize the response time when the user does not exist.
let dummyHash: Promise<string> | undefined;

export async function authRoutes(app: FastifyInstance, deps: AppDeps) {
  const clock = deps.clock ?? Date.now;
  const { db } = deps;
  const { requireAuth } = makeGuards(db, clock);
  const isHome = makeIsHome(deps.config);

  app.post('/auth/login', async (req, reply) => {
    const parsed = Login.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const username = parsed.data.username.toLowerCase();
    const now = clock();
    const ipOnlyRes = reserveAttempt(db, `ip|${req.ip}`, now, IP_MAX_FAILURES, WINDOW_MS);
    if (ipOnlyRes === null) return reply.code(429).send({ error: 'locked' });
    const ipKey = `${username}|${req.ip}`;
    const ipRes = reserveAttempt(db, ipKey, now);
    if (ipRes === null) {
      releaseAttempt(db, ipOnlyRes);
      return reply.code(429).send({ error: 'locked' });
    }
    let userRes: number | null | undefined;
    if (!isHome(req)) {
      userRes = reserveAttempt(db, `user|${username}`, now, USER_MAX_FAILURES, USER_WINDOW_MS);
      if (userRes === null) {
        releaseAttempt(db, ipRes);
        releaseAttempt(db, ipOnlyRes);
        return reply.code(429).send({ error: 'locked' });
      }
    }
    const user = findUserByUsername(db, username);
    let ok: boolean;
    try {
      ok = user ? await verifyPassword(user.passwordHash, parsed.data.password) : (await verifyPassword(await (dummyHash ??= hashPassword('vigiarr-dummy')), parsed.data.password), false);
    } catch (e) {
      releaseAttempt(db, ipOnlyRes);
      releaseAttempt(db, ipRes);
      if (userRes) releaseAttempt(db, userRes);
      if (e instanceof BusyError) return reply.code(503).send({ error: 'busy' });
      throw e;
    }
    if (!user || !ok) {
      if (user) logAudit(db, { userId: user.id, action: 'auth.login_failed', target: `user:${user.id}`, details: { ip: req.ip } }, clock);
      return reply.code(401).send({ error: 'invalid_credentials' });
    }
    clearFailedLogins(db, ipKey);
    releaseAttempt(db, ipOnlyRes);
    if (userRes) releaseAttempt(db, userRes);
    const old = req.cookies[SESSION_COOKIE];
    if (old) revokeSessionByToken(db, old);
    // With VIGIARR_ADMIN_TOTP=false (tests only) the admin logs in without two-factor.
    const isAdmin = user.role === 'admin' && deps.config.adminTotp !== false;
    const token = createSession(db, user.id, { totpPassed: !isAdmin, ip: req.ip, userAgent: req.headers['user-agent'] }, clock);
    setSessionCookie(req, reply, token, isAdmin);
    return { next: !isAdmin ? 'done' : user.totpEnabled ? 'totp' : 'totp_setup' };
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) revokeSessionByToken(db, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.code(204).send();
  });

  app.get('/me', { preHandler: requireAuth }, async (req) => toPublicUser(req.user!));
  app.get('/ui-defaults', { preHandler: requireAuth }, async () => {
    const s = getSettings(deps.db);
    return {
      defaultMenu: s.defaultMenu,
      defaultContainersView: s.defaultContainersView,
      casaHomeTitle: s.casaHomeTitle,
      weatherProvider: s.weatherProvider,
      weatherLocation: s.weatherLocation,
      casaRoomsView: s.casaRoomsView,
      casaRoomsCols: s.casaRoomsCols,
      casaRoomsUniformSize: s.casaRoomsUniformSize,
      casaHeaderLayout: s.casaHeaderLayout,
      casaShowServerSummary: s.casaShowServerSummary,
      casaServerSummaryView: s.casaServerSummaryView,
      casaMediaView: s.casaMediaView,
      casaMediaLimit: s.casaMediaLimit,
      casaCamerasLimit: s.casaCamerasLimit,
      casaCameraOrder: s.casaCameraOrder,
      casaCameraLiveHome: s.casaCameraLiveHome,
      casaCameraMobileLayout: s.casaCameraMobileLayout,
      autoPlayTrailers: s.autoPlayTrailers,
      trailerLanguage: s.trailerLanguage,
      discoverExcludedKeywords: s.discoverExcludedKeywords,
      hideCalendar: s.hideCalendar,
      hideDownloads: s.hideDownloads,
    };
  });

  // Which menu sections have something behind them: Docker responds, Glances/Home Assistant/media services configured.
  const MEDIA_SERVICES: ServiceId[] = ['seerr', 'radarr', 'sonarr', 'cleanuparr', 'jellyfin', 'plex', 'transmission'];
  app.get('/features', { preHandler: requireAuth }, async () => {
    if (deps.demo) return { docker: true, servidor: true, casa: true, multimedia: true };
    const set = (s: ServiceId) => !!getConnection(db, deps.config.secretKey, s)?.url;
    const docker = await Promise.race([
      Promise.resolve(deps.docker?.ping()).then((ok) => !!ok),
      new Promise<boolean>((r) => setTimeout(() => r(false), 2000).unref()),
    ]).catch(() => false);
    const hasOnvif = listOnvifCameras(db).some((c) => c.enabled);
    const hasHostMetrics = isHostMetricsAvailable(deps.config.hostRoot);
    return { docker, servidor: docker || set('glances') || hasHostMetrics, casa: set('homeassistant') || hasOnvif, multimedia: MEDIA_SERVICES.some(set) };
  });

  /** Login session even if two-factor is not complete (max. 10 min, see sessions.ts). */
  function pendingUser(req: FastifyRequest) {
    const token = req.cookies[SESSION_COOKIE];
    const session = token ? getSession(db, token, clock) : undefined;
    const user = session ? getUser(db, session.userId) : undefined;
    return session && user ? { session, user } : undefined;
  }

  app.post('/auth/totp/setup', async (req, reply) => {
    const p = pendingUser(req);
    if (!p) return reply.code(401).send({ error: 'unauthenticated' });
    if (p.user.role !== 'admin') return reply.code(403).send({ error: 'forbidden' });
    if (p.user.totpEnabled) return reply.code(409).send({ error: 'totp_already_enabled' });
    // Whoever has the password cannot register their own two-factor from the internet.
    if (!isHome(req)) return reply.code(403).send({ error: 'totp_setup_requires_lan' });
    const secret = newTotpSecret();
    db.update(users).set({ totpSecretEnc: encryptSecret(secret, deps.config.secretKey) }).where(eq(users.id, p.user.id)).run();
    const url = otpauthUrl(p.user.username, secret);
    return { otpauthUrl: url, qrDataUrl: await QRCode.toDataURL(url) };
  });

  app.post('/auth/totp/verify', async (req, reply) => {
    const p = pendingUser(req);
    if (!p) return reply.code(401).send({ error: 'unauthenticated' });
    if (p.user.role !== 'admin') return reply.code(403).send({ error: 'forbidden' });
    const parsed = TotpBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    if (!p.user.totpSecretEnc) return reply.code(400).send({ error: 'totp_not_setup' });
    // Failures from outside cannot lock two-factor out from home; from outside there is also a daily cap.
    const home = isHome(req);
    const key = `totp|${p.user.id}|${home ? 'home' : 'remote'}`;
    const now = clock();
    const res = reserveAttempt(db, key, now);
    if (res === null) return reply.code(429).send({ error: 'locked' });
    let dayRes: number | null | undefined;
    if (!home) {
      dayRes = reserveAttempt(db, `totpday|${p.user.id}`, now, 20, DAY_MS);
      if (dayRes === null) {
        releaseAttempt(db, res);
        return reply.code(429).send({ error: 'locked' });
      }
    }
    const secret = decryptSecret(p.user.totpSecretEnc, deps.config.secretKey);
    const step = await verifyTotp(secret, parsed.data.code, p.user.totpLastStep);
    if (step === null) {
      logAudit(db, { userId: p.user.id, action: 'auth.totp_failed', target: `user:${p.user.id}`, details: { ip: req.ip } }, clock);
      return reply.code(401).send({ error: 'invalid_code' });
    }
    clearFailedLogins(db, key);
    if (dayRes) releaseAttempt(db, dayRes);
    db.update(users).set({ totpEnabled: true, totpLastStep: step }).where(eq(users.id, p.user.id)).run();
    // New, full session; the pending one stops being valid.
    revokeSession(db, p.session.id);
    const token = createSession(db, p.user.id, { totpPassed: true, ip: req.ip, userAgent: req.headers['user-agent'] }, clock);
    setSessionCookie(req, reply, token);
    return { next: 'done' };
  });
}

export { sessionIdOf };
