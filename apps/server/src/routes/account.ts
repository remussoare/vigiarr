import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { MIN_PASSWORD_LENGTH } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { users } from '../db/schema.js';
import { makeGuards } from '../auth/guards.js';
import { listSessions, revokeAllSessions, revokeUserSession } from '../auth/sessions.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import { clearFailedLogins, reserveAttempt } from '../auth/rate-limit.js';

const PwChange = z.object({ current: z.string().max(1024), next: z.string().max(1024) });
const ThemeChange = z.object({
  theme: z.enum(['auto', 'nordic', 'soft-ui', 'noche', 'ambar', 'tesla-negro', 'grafito']),
});

export async function accountRoutes(app: FastifyInstance, deps: AppDeps) {
  const { requireAuth } = makeGuards(deps.db, deps.clock ?? Date.now);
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
    if (reserveAttempt(deps.db, key, (deps.clock ?? Date.now)()) === null) return reply.code(429).send({ error: 'locked' });
    if (!(await verifyPassword(req.user!.passwordHash, p.data.current))) return reply.code(401).send({ error: 'invalid_credentials' });
    clearFailedLogins(deps.db, key);
    if (p.data.next.length < MIN_PASSWORD_LENGTH) return reply.code(400).send({ error: 'password_too_short' });
    deps.db.update(users).set({ passwordHash: await hashPassword(p.data.next) }).where(eq(users.id, req.user!.id)).run();
    revokeAllSessions(deps.db, req.user!.id, req.sessionId);
    return reply.code(204).send();
  });
}
