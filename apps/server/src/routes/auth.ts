import { createHash } from 'node:crypto';
import { getSettings } from '../settings/store.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, eq, gt, isNull } from 'drizzle-orm';
import QRCode from 'qrcode';
import { MIN_PASSWORD_LENGTH, type ServiceId } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { findUserByUsername, getUser, toPublicUser, type User } from '../users/repo.js';
import { verifyPassword, hashPassword, BusyError } from '../auth/passwords.js';
import { clearFailedLogins, IP_MAX_FAILURES, releaseAttempt, reserveAttempt, USER_MAX_FAILURES, USER_WINDOW_MS, WINDOW_MS, DAY_MS } from '../auth/rate-limit.js';
import { createSession, getSession, LAST_SEEN_THROTTLE_MS, revokeSession, revokeSessionByToken, sessionIdOf, SESSION_COOKIE } from '../auth/sessions.js';
import { setSessionCookie } from '../auth/cookie.js';
import { makeGuards, resolveAuth } from '../auth/guards.js';
import { newTotpSecret, otpauthUrl, verifyTotp } from '../auth/totp.js';
import { encryptSecret, decryptSecret } from '../crypto/secrets.js';
import { passkeyCredentials, userInvites, users } from '../db/schema.js';
import { makeIsHome, makeIsTrustedProxyPeer } from '../net/home.js';
import { logAudit } from '../audit/log.js';
import { getConnection } from '../connections/store.js';
import { listOnvifCameras } from '../casa/onvif-store.js';
import { isHostMetricsAvailable } from '../server/glances/host-metrics.js';
import { canAccessModule } from '../auth/permissions.js';
import { consumeChallenge, issueChallenge, resolveRpInfo, verifyAuthenticationResponse } from '../auth/webauthn.js';

const Login = z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(1024) });
const TotpBody = z.object({ code: z.string().trim().max(16) });
const InviteAcceptBody = z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(1024) });
const PasskeyOptionsBody = z.object({ username: z.string().trim().min(1).max(64).optional() }).optional();
const PasskeyVerifyBody = z.object({
  challengeId: z.string().min(1).max(128),
  id: z.string().min(1).max(512),
  clientDataJSON: z.string().min(1).max(8192),
  authenticatorData: z.string().min(1).max(8192),
  signature: z.string().min(1).max(2048),
});
// Hash to equalize the response time when the user does not exist.
let dummyHash: Promise<string> | undefined;

export async function authRoutes(app: FastifyInstance, deps: AppDeps) {
  const clock = deps.clock ?? Date.now;
  const { db } = deps;
  const { requireAuth } = makeGuards(db, clock);
  const isHome = makeIsHome(deps.config);
  const isTrustedProxy = makeIsTrustedProxyPeer(deps.config.trustedProxies);

  /** Attempts trusted-proxy SSO authentication using VIGIARR_SSO_HEADER. */
  function trySsoLogin(
    req: FastifyRequest,
    reply: FastifyReply,
  ): { ok: true; user: User } | { ok: false; status: 401 | 403; error: string } {
    const headerName = deps.config.ssoHeader?.trim().toLowerCase();
    if (!headerName || deps.config.trustedProxies.length === 0) {
      return { ok: false, status: 403, error: 'sso_not_configured' };
    }
    if (!isTrustedProxy(req)) {
      return { ok: false, status: 403, error: 'sso_untrusted_proxy' };
    }
    const raw = req.headers[headerName];
    const username = typeof raw === 'string' ? raw.trim() : '';
    if (!username) {
      return { ok: false, status: 401, error: 'sso_missing_header' };
    }
    const user = findUserByUsername(db, username);
    if (!user) {
      return { ok: false, status: 401, error: 'sso_unknown_user' };
    }
    const token = createSession(db, user.id, { totpPassed: true, ip: req.ip, userAgent: req.headers['user-agent'] }, clock);
    setSessionCookie(req, reply, token);
    logAudit(db, { userId: user.id, action: 'auth.sso_login', target: `user:${user.id}`, details: { header: headerName, ip: req.ip } }, clock);
    return { ok: true, user };
  }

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

  app.get('/auth/sso', async (req, reply) => {
    const existing = resolveAuth(db, req.cookies[SESSION_COOKIE], clock);
    if (existing.ok) return { ok: true, user: toPublicUser(existing.user) };
    const sso = trySsoLogin(req, reply);
    if (!sso.ok) return reply.code(sso.status).send({ error: sso.error });
    return { ok: true, user: toPublicUser(sso.user) };
  });

  app.get('/me', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    const r = resolveAuth(db, token, clock);
    if (r.ok) {
      if (clock() - r.session.lastSeenAt > LAST_SEEN_THROTTLE_MS) setSessionCookie(req, reply, token!);
      return toPublicUser(r.user);
    }
    // If unauthenticated (no cookie or expired session) and trusted-proxy SSO is enabled, log in automatically.
    if (r.status === 401 && deps.config.ssoHeader && deps.config.trustedProxies.length > 0) {
      const sso = trySsoLogin(req, reply);
      if (sso.ok) return toPublicUser(sso.user);
    }
    return reply.code(r.status).send({ error: r.error });
  });

  // ---- One-Time Invite Redemption (Public) ----
  app.get('/auth/invite/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex');
    const invite = db.select().from(userInvites).where(eq(userInvites.tokenHash, tokenHash)).get();
    if (!invite) return reply.code(404).send({ error: 'invite_not_found' });
    if (invite.usedAt != null) return reply.code(410).send({ error: 'invite_used' });
    if (invite.expiresAt <= clock()) return reply.code(410).send({ error: 'invite_expired' });
    return { valid: true, role: invite.role, expiresAt: invite.expiresAt };
  });

  app.post('/auth/invite/:token/accept', async (req, reply) => {
    const { token } = req.params as { token: string };
    const now = clock();
    const rateId = reserveAttempt(db, `invite|${req.ip}`, now, 10, WINDOW_MS);
    if (rateId === null) return reply.code(429).send({ error: 'locked' });

    const parsed = InviteAcceptBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    if (parsed.data.password.length < MIN_PASSWORD_LENGTH) return reply.code(400).send({ error: 'password_too_short' });

    const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex');
    const invite = db.select().from(userInvites).where(eq(userInvites.tokenHash, tokenHash)).get();
    if (!invite) return reply.code(404).send({ error: 'invite_not_found' });
    if (invite.usedAt != null) return reply.code(410).send({ error: 'invite_used' });
    if (invite.expiresAt <= now) return reply.code(410).send({ error: 'invite_expired' });

    const username = parsed.data.username.toLowerCase();
    if (findUserByUsername(db, username)) return reply.code(409).send({ error: 'username_taken' });

    let passwordHash: string;
    try {
      passwordHash = await hashPassword(parsed.data.password);
    } catch (e) {
      releaseAttempt(db, rateId);
      if (e instanceof BusyError) return reply.code(503).send({ error: 'busy' });
      throw e;
    }

    const defaultTheme = getSettings(db).defaultTheme;
    let created: User | undefined;
    try {
      created = db.$client.transaction(() => {
        const consumed = db
          .update(userInvites)
          .set({ usedAt: now })
          .where(and(eq(userInvites.id, invite.id), isNull(userInvites.usedAt), gt(userInvites.expiresAt, now)))
          .run();
        if (consumed.changes !== 1) return undefined;
        const u = db
          .insert(users)
          .values({
            username,
            passwordHash,
            role: invite.role,
            theme: defaultTheme,
            seerrUserId: invite.seerrUserId,
            permissions: invite.permissions ?? null,
            createdAt: now,
          })
          .returning()
          .get();
        db.update(userInvites).set({ usedByUserId: u.id }).where(eq(userInvites.id, invite.id)).run();
        return u;
      })();
    } catch (err: any) {
      if (String(err?.message ?? '').includes('UNIQUE')) return reply.code(409).send({ error: 'username_taken' });
      throw err;
    }

    if (!created) return reply.code(410).send({ error: 'invite_used' });
    releaseAttempt(db, rateId);

    const isAdmin = created.role === 'admin' && deps.config.adminTotp !== false;
    const sessionToken = createSession(
      db,
      created.id,
      { totpPassed: !isAdmin, ip: req.ip, userAgent: req.headers['user-agent'] },
      clock,
    );
    setSessionCookie(req, reply, sessionToken, isAdmin);
    logAudit(
      db,
      {
        userId: created.id,
        action: 'user.invite_accept',
        target: `user:${created.id}`,
        details: { inviteId: invite.id, username: created.username, role: created.role, ip: req.ip },
      },
      clock,
    );
    return reply.code(201).send({ user: toPublicUser(created), next: !isAdmin ? 'done' : 'totp_setup' });
  });

  // ---- Passkeys Login (WebAuthn FIDO2 ES256) ----
  app.post('/auth/passkey/options', async (req, reply) => {
    const parsed = PasskeyOptionsBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const { rpId, origin } = resolveRpInfo(req, deps.config.publicUrl);
    const { challengeId, challenge } = issueChallenge({ kind: 'login', rpId, origin }, clock);

    let allowCredentials: Array<{ id: string; type: 'public-key' }> = [];
    if (parsed.data?.username) {
      const user = findUserByUsername(db, parsed.data.username);
      if (user) {
        const creds = db
          .select({ id: passkeyCredentials.id })
          .from(passkeyCredentials)
          .where(eq(passkeyCredentials.userId, user.id))
          .all();
        allowCredentials = creds.map((c) => ({ id: c.id, type: 'public-key' as const }));
      }
    }

    return {
      challengeId,
      challenge,
      rpId,
      timeout: 60_000,
      userVerification: 'required',
      allowCredentials,
    };
  });

  app.post('/auth/passkey/verify', async (req, reply) => {
    const now = clock();
    const rateId = reserveAttempt(db, `passkey|${req.ip}`, now, IP_MAX_FAILURES, WINDOW_MS);
    if (rateId === null) return reply.code(429).send({ error: 'locked' });

    const parsed = PasskeyVerifyBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

    const expected = consumeChallenge(parsed.data.challengeId, 'login', clock);
    if (!expected) return reply.code(401).send({ error: 'invalid_challenge' });

    const cred = db.select().from(passkeyCredentials).where(eq(passkeyCredentials.id, parsed.data.id)).get();
    if (!cred) return reply.code(401).send({ error: 'passkey_invalid' });

    const user = getUser(db, cred.userId);
    if (!user) return reply.code(401).send({ error: 'passkey_invalid' });

    const verified = verifyAuthenticationResponse(
      parsed.data,
      { publicKeyPem: cred.publicKeyPem, counter: cred.counter },
      expected,
    );
    if (!verified.ok) {
      logAudit(db, { userId: user.id, action: 'auth.passkey_failed', target: `user:${user.id}`, details: { reason: verified.error, ip: req.ip } }, clock);
      return reply.code(401).send({ error: verified.error });
    }

    releaseAttempt(db, rateId);
    db.update(passkeyCredentials)
      .set({ counter: verified.newCounter, lastUsedAt: now })
      .where(eq(passkeyCredentials.id, cred.id))
      .run();

    const old = req.cookies[SESSION_COOKIE];
    if (old) revokeSessionByToken(db, old);
    const token = createSession(db, user.id, { totpPassed: true, ip: req.ip, userAgent: req.headers['user-agent'] }, clock);
    setSessionCookie(req, reply, token);
    logAudit(db, { userId: user.id, action: 'auth.passkey_login', target: `user:${user.id}`, details: { credentialId: cred.id.slice(0, 12), ip: req.ip } }, clock);
    return { next: 'done' };
  });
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
  const MEDIA_SERVICES: ServiceId[] = [
    'seerr',
    'radarr',
    'sonarr',
    'prowlarr',
    'cleanuparr',
    'jellyfin',
    'plex',
    'transmission',
    'qbittorrent',
    'sabnzbd',
  ];
  app.get('/features', { preHandler: requireAuth }, async (req) => {
    const allow = (mod: 'docker' | 'servidor' | 'casa' | 'multimedia') => canAccessModule(req.user, mod);
    if (deps.demo) {
      return { docker: allow('docker'), servidor: allow('servidor'), casa: allow('casa'), multimedia: allow('multimedia') };
    }
    const set = (s: ServiceId) => !!getConnection(db, deps.config.secretKey, s)?.url;
    const docker = await Promise.race([
      Promise.resolve(deps.docker?.ping()).then((ok) => !!ok),
      new Promise<boolean>((r) => setTimeout(() => r(false), 2000).unref()),
    ]).catch(() => false);
    const hasOnvif = listOnvifCameras(db).some((c) => c.enabled);
    const hasMqtt = deps.mqtt?.status() === 'connected' && deps.mqtt.hasDevices();
    const hasHostMetrics = isHostMetricsAvailable(deps.config.hostRoot);
    const hasNetwork = set('adguard') || set('pihole') || set('tailscale') || set('wg_easy');
    return {
      docker: docker && allow('docker'),
      servidor: (docker || set('glances') || hasHostMetrics || hasNetwork) && allow('servidor'),
      casa: (set('homeassistant') || hasOnvif || hasMqtt) && allow('casa'),
      multimedia: MEDIA_SERVICES.some(set) && allow('multimedia'),
    };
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
