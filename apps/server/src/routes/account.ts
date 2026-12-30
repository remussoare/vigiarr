import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, desc, eq } from 'drizzle-orm';
import { MIN_PASSWORD_LENGTH } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { passkeyCredentials, users } from '../db/schema.js';
import { makeGuards } from '../auth/guards.js';
import { listSessions, revokeAllSessions, revokeUserSession } from '../auth/sessions.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import { clearFailedLogins, reserveAttempt } from '../auth/rate-limit.js';
import {
  deletePushSubscription,
  getOrCreateVapidKeys,
  listUserPushSubscriptions,
  savePushSubscription,
  sendWebPush,
  validatePushEndpoint,
} from '../notifications/webpush.js';
import {
  consumeChallenge,
  issueChallenge,
  resolveRpInfo,
  verifyRegistrationResponse,
} from '../auth/webauthn.js';
import { logAudit } from '../audit/log.js';
import { t as tr } from '../i18n/index.js';

const PwChange = z.object({ current: z.string().max(1024), next: z.string().max(1024) });
const ThemeChange = z.object({
  theme: z.enum(['auto', 'nordic', 'soft-ui', 'noche', 'ambar', 'tesla-negro', 'grafito']),
});
const PushSubscribeBody = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(10).max(512),
    auth: z.string().min(10).max(512),
  }),
});
const PushUnsubscribeBody = z.object({
  endpoint: z.string().url().max(2048),
});
const PushTestBody = z.object({ endpoint: z.string().url().max(2048).optional() }).optional();

const PasskeyRegisterVerifyBody = z.object({
  challengeId: z.string().min(1).max(128),
  id: z.string().min(1).max(512),
  name: z.string().trim().min(1).max(80).optional(),
  clientDataJSON: z.string().min(1).max(8192),
  authenticatorData: z.string().min(1).max(8192).optional(),
  attestationObject: z.string().min(1).max(16384).optional(),
  publicKeySpki: z.string().min(1).max(4096).optional(),
});

export async function accountRoutes(app: FastifyInstance, deps: AppDeps) {
  const clock = deps.clock ?? Date.now;
  const { requireAuth } = makeGuards(deps.db, clock);
  app.addHook('preHandler', requireAuth);

  app.get('/sessions', async (req) => listSessions(deps.db, req.user!.id, req.sessionId));

  app.delete('/sessions', async (req, reply) => {
    revokeAllSessions(deps.db, req.user!.id, req.sessionId);
    return reply.code(204).send();
  });

  app.delete('/sessions/:sid', async (req, reply) => {
    const { sid } = req.params as { sid: string };
    if (!revokeUserSession(deps.db, req.user!.id, sid)) return reply.code(404).send({ error: 'not_found' });
    return reply.code(204).send();
  });

  app.patch('/theme', async (req, reply) => {
    const p = ThemeChange.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    deps.db.update(users).set({ theme: p.data.theme }).where(eq(users.id, req.user!.id)).run();
    return { theme: p.data.theme };
  });

  app.post('/password', async (req, reply) => {
    const p = PwChange.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    const key = `pw|${req.user!.id}`;
    if (reserveAttempt(deps.db, key, clock()) === null) return reply.code(429).send({ error: 'locked' });
    if (!(await verifyPassword(req.user!.passwordHash, p.data.current))) return reply.code(401).send({ error: 'invalid_credentials' });
    clearFailedLogins(deps.db, key);
    if (p.data.next.length < MIN_PASSWORD_LENGTH) return reply.code(400).send({ error: 'password_too_short' });
    deps.db.update(users).set({ passwordHash: await hashPassword(p.data.next) }).where(eq(users.id, req.user!.id)).run();
    revokeAllSessions(deps.db, req.user!.id, req.sessionId);
    return reply.code(204).send();
  });

  // ---- Web Push (VAPID RFC 8291) ----
  app.get('/push/vapid-public-key', async (req) => {
    const vapid = getOrCreateVapidKeys(deps.db, deps.config.secretKey);
    const subs = listUserPushSubscriptions(deps.db, req.user!.id);
    return { publicKey: vapid.publicKey, subscribedCount: subs.length };
  });

  app.post('/push/subscribe', async (req, reply) => {
    const p = PushSubscribeBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    const checked = validatePushEndpoint(p.data.endpoint);
    if (!checked.ok) return reply.code(400).send({ error: checked.error });
    savePushSubscription(
      deps.db,
      req.user!.id,
      {
        endpoint: p.data.endpoint,
        p256dh: p.data.keys.p256dh,
        auth: p.data.keys.auth,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      },
      clock,
    );
    return reply.code(201).send({ ok: true });
  });

  app.delete('/push/subscribe', async (req, reply) => {
    const p = PushUnsubscribeBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    deletePushSubscription(deps.db, req.user!.id, p.data.endpoint);
    return reply.code(204).send();
  });

  app.post('/push/test', async (req, reply) => {
    const p = PushTestBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    const subs = listUserPushSubscriptions(deps.db, req.user!.id);
    const targets = p.data?.endpoint ? subs.filter((s) => s.endpoint === p.data!.endpoint) : subs;
    if (!targets.length) return reply.code(404).send({ error: 'not_found' });
    const vapid = getOrCreateVapidKeys(deps.db, deps.config.secretKey);
    let sent = 0;
    let failed = 0;
    for (const sub of targets) {
      const res = await sendWebPush(
        sub,
        {
          title: tr('notifications.test.webpush.title'),
          body: tr('notifications.test.webpush.detail'),
          icon: '/vigiarr.png',
          url: '/cuenta',
          tag: 'vigiarr-push-test',
        },
        vapid,
        { db: deps.db, fetchImpl: deps.notificationsFetch },
      );
      if (res.ok) sent++;
      else failed++;
    }
    return { ok: sent > 0, sent, failed };
  });

  // ---- Passkeys (WebAuthn FIDO2 ES256) ----
  app.get('/passkeys', async (req) => {
    return deps.db
      .select({
        id: passkeyCredentials.id,
        name: passkeyCredentials.name,
        createdAt: passkeyCredentials.createdAt,
        lastUsedAt: passkeyCredentials.lastUsedAt,
      })
      .from(passkeyCredentials)
      .where(eq(passkeyCredentials.userId, req.user!.id))
      .orderBy(desc(passkeyCredentials.createdAt))
      .all();
  });

  app.post('/passkeys/register/options', async (req) => {
    const { rpId, origin, rpName } = resolveRpInfo(req, deps.config.publicUrl);
    const { challengeId, challenge } = issueChallenge(
      { kind: 'register', userId: req.user!.id, rpId, origin },
      clock,
    );
    const existing = deps.db
      .select({ id: passkeyCredentials.id })
      .from(passkeyCredentials)
      .where(eq(passkeyCredentials.userId, req.user!.id))
      .all();
    return {
      challengeId,
      challenge,
      rp: { id: rpId, name: rpName },
      user: {
        id: Buffer.from(`vigiarr-user:${req.user!.id}`, 'utf8').toString('base64url'),
        name: req.user!.username,
        displayName: req.user!.username,
      },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      timeout: 60_000,
      attestation: 'none',
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required',
      },
      excludeCredentials: existing.map((c) => ({ id: c.id, type: 'public-key' })),
    };
  });

  app.post('/passkeys/register/verify', async (req, reply) => {
    const p = PasskeyRegisterVerifyBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    const expected = consumeChallenge(p.data.challengeId, 'register', clock);
    if (!expected || expected.userId !== req.user!.id) {
      return reply.code(400).send({ error: 'invalid_challenge' });
    }
    const verified = verifyRegistrationResponse(p.data, expected);
    if (!verified.ok) return reply.code(400).send({ error: verified.error });

    const existing = deps.db
      .select({ id: passkeyCredentials.id })
      .from(passkeyCredentials)
      .where(eq(passkeyCredentials.id, verified.credentialId))
      .get();
    if (existing) return reply.code(409).send({ error: 'credential_exists' });

    const now = clock();
    const label = p.data.name || 'Passkey';
    deps.db
      .insert(passkeyCredentials)
      .values({
        id: verified.credentialId,
        userId: req.user!.id,
        name: label,
        publicKeyPem: verified.publicKeyPem,
        counter: verified.counter,
        createdAt: now,
        lastUsedAt: null,
      })
      .run();
    logAudit(deps.db, { userId: req.user!.id, action: 'auth.passkey_register', target: `user:${req.user!.id}`, details: { name: label } }, clock);
    return reply.code(201).send({ id: verified.credentialId, name: label, createdAt: now, lastUsedAt: null });
  });

  app.delete('/passkeys/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const deleted = deps.db
      .delete(passkeyCredentials)
      .where(and(eq(passkeyCredentials.id, id), eq(passkeyCredentials.userId, req.user!.id)))
      .run().changes;
    if (!deleted) return reply.code(404).send({ error: 'not_found' });
    logAudit(deps.db, { userId: req.user!.id, action: 'auth.passkey_delete', target: `user:${req.user!.id}`, details: { credentialId: id.slice(0, 12) } }, clock);
    return reply.code(204).send();
  });
}
