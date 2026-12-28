import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import { MIN_PASSWORD_LENGTH, ROLES, THEMES } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { users } from '../db/schema.js';
import { createUser, findUserByUsername, getUser, toPublicUser } from '../users/repo.js';
import { hashPassword } from '../auth/passwords.js';
import { listSessions, revokeAllSessions, revokeSession } from '../auth/sessions.js';
import { logAudit } from '../audit/log.js';
import { getSettings } from '../settings/store.js';

const NewUser = z.object({ username: z.string().trim().min(1).max(64), password: z.string().max(1024), role: z.enum(ROLES) });
const Patch = z
  .object({ role: z.enum(ROLES).optional(), theme: z.enum(THEMES).optional(), seerrUserId: z.number().int().positive().nullable().optional() })
  .refine((p) => Object.values(p).some((v) => v !== undefined), 'empty');
const Pw = z.object({ password: z.string().max(1024) });
const Id = z.object({ id: z.coerce.number().int() });

export async function adminUserRoutes(app: FastifyInstance, deps: AppDeps) {
  const db = deps.db;
  const audit = (userId: number, action: string, target: string, details?: unknown) => logAudit(db, { userId, action, target, details }, deps.clock);
  const adminCount = () => db.select({ n: sql<number>`count(*)` }).from(users).where(eq(users.role, 'admin')).get()!.n;

  app.get('/users', async () => db.select().from(users).orderBy(users.id).all().map(toPublicUser));

  app.post('/users', async (req, reply) => {
    const p = NewUser.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    if (p.data.password.length < MIN_PASSWORD_LENGTH) return reply.code(400).send({ error: 'password_too_short' });
    if (findUserByUsername(db, p.data.username)) return reply.code(409).send({ error: 'username_taken' });
    const created = await createUser(db, p.data, deps.clock);
    const u = db.update(users).set({ theme: getSettings(db).defaultTheme }).where(eq(users.id, created.id)).returning().get();
    audit(req.user!.id, 'user.create', `user:${u.id}`, { username: u.username, role: u.role });
    return reply.code(201).send(toPublicUser(u));
  });

  app.patch('/users/:id', async (req, reply) => {
    const id = Id.safeParse(req.params);
    const p = Patch.safeParse(req.body);
    if (!id.success || !p.success) return reply.code(400).send({ error: 'invalid_body' });
    const u = getUser(db, id.data.id);
    if (!u) return reply.code(404).send({ error: 'not_found' });
    if (p.data.role === 'family' && u.role === 'admin' && adminCount() <= 1) return reply.code(409).send({ error: 'last_admin' });
    const updated = db.update(users).set(p.data).where(eq(users.id, u.id)).returning().get();
    if (p.data.role && p.data.role !== u.role) revokeAllSessions(db, u.id, u.id === req.user!.id ? req.sessionId : undefined);
    audit(req.user!.id, 'user.update', `user:${u.id}`, p.data);
    return toPublicUser(updated);
  });

  app.post('/users/:id/reset-password', async (req, reply) => {
    const id = Id.safeParse(req.params);
    const p = Pw.safeParse(req.body);
    if (!id.success || !p.success) return reply.code(400).send({ error: 'invalid_body' });
    if (p.data.password.length < MIN_PASSWORD_LENGTH) return reply.code(400).send({ error: 'password_too_short' });
    const u = getUser(db, id.data.id);
    if (!u) return reply.code(404).send({ error: 'not_found' });
    db.update(users).set({ passwordHash: await hashPassword(p.data.password) }).where(eq(users.id, u.id)).run();
    revokeAllSessions(db, u.id, u.id === req.user!.id ? req.sessionId : undefined);
    audit(req.user!.id, 'user.reset_password', `user:${u.id}`);
    return reply.code(204).send();
  });

  app.post('/users/:id/reset-totp', async (req, reply) => {
    const id = Id.safeParse(req.params);
    if (!id.success) return reply.code(400).send({ error: 'invalid_body' });
    const u = getUser(db, id.data.id);
    if (!u) return reply.code(404).send({ error: 'not_found' });
    db.update(users).set({ totpEnabled: false, totpSecretEnc: null }).where(eq(users.id, u.id)).run();
    revokeAllSessions(db, u.id);
    audit(req.user!.id, 'user.reset_totp', `user:${u.id}`);
    return reply.code(204).send();
  });

  app.get('/users/:id/sessions', async (req, reply) => {
    const id = Id.safeParse(req.params);
    if (!id.success) return reply.code(400).send({ error: 'invalid_body' });
    return listSessions(db, id.data.id, req.sessionId);
  });

  app.delete('/sessions/:sid', async (req, reply) => {
    const { sid } = req.params as { sid: string };
    revokeSession(db, sid);
    audit(req.user!.id, 'session.revoke', `session:${sid.slice(0, 8)}`);
    return reply.code(204).send();
  });
}
