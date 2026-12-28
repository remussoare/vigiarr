import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MIN_PASSWORD_LENGTH } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { users } from '../db/schema.js';
import { countUsers, toPublicUser } from '../users/repo.js';
import { hashPassword } from '../auth/passwords.js';
import { isAllowedSetupHost, makeIsHome } from '../net/home.js';
import { getSettings } from '../settings/store.js';

const Body = z.object({ username: z.string().trim().min(1).max(64), password: z.string().max(1024) });

export async function setupRoutes(app: FastifyInstance, deps: AppDeps) {
  const isHome = makeIsHome(deps.config);
  app.get('/setup/status', async () => ({ needsSetup: countUsers(deps.db) === 0, language: getSettings(deps.db).language }));  // public: the login screen needs the language

  app.post('/setup', async (req, reply) => {
    // While there is no admin, nobody from the internet can claim the installation.
    if (!isHome(req) || !isAllowedSetupHost(req.headers.host, deps.config.publicUrl)) return reply.code(403).send({ error: 'setup_requires_lan' });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const { password } = parsed.data;
    const username = parsed.data.username.toLowerCase();
    if (password.length < MIN_PASSWORD_LENGTH) return reply.code(400).send({ error: 'password_too_short' });
    if (countUsers(deps.db) > 0) return reply.code(409).send({ error: 'already_setup' });
    const passwordHash = await hashPassword(password);
    // Check and insert in the same synchronous transaction: avoids two admins from simultaneous requests.
    const created = deps.db.$client.transaction(() => {
      if (countUsers(deps.db) > 0) return null;
      return deps.db.insert(users).values({ username, passwordHash, role: 'admin', theme: getSettings(deps.db).defaultTheme, createdAt: Date.now() }).returning().get();
    })();
    if (!created) return reply.code(409).send({ error: 'already_setup' });
    return reply.code(201).send(toPublicUser(created));
  });
}
