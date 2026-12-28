import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/index.js';
import { getSession, LAST_SEEN_THROTTLE_MS, SESSION_COOKIE, sessionIdOf, type Session } from './sessions.js';
import { getUser, type User } from '../users/repo.js';
import { setSessionCookie } from './cookie.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: User;
    /** Id (hash) of the current session. */
    sessionId?: string;
  }
}

export type AuthResult =
  | { ok: true; user: User; session: Session }
  | { ok: false; status: 401 | 403; error: 'unauthenticated' | 'totp_required' };


/** Single authentication rule (HTTP and WebSocket). */
export function resolveAuth(db: Db, token: string | undefined, clock: () => number): AuthResult {
  if (!token) return { ok: false, status: 401, error: 'unauthenticated' };
  const session = getSession(db, token, clock);
  if (!session) return { ok: false, status: 401, error: 'unauthenticated' };
  const user = getUser(db, session.userId);
  if (!user) return { ok: false, status: 401, error: 'unauthenticated' };
  if (user.role === 'admin' && !session.totpPassed) return { ok: false, status: 403, error: 'totp_required' };
  return { ok: true, user, session };
}

export function makeGuards(db: Db, clock: () => number) {
  async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
    const token = req.cookies[SESSION_COOKIE];
    const r = resolveAuth(db, token, clock);
    if (!r.ok) return reply.code(r.status).send({ error: r.error });
    req.user = r.user;
    req.sessionId = sessionIdOf(token!);
    // While in use the session does not expire: the cookie is renewed each time activity is recorded (at most once per minute).
    // When idle, the server invalidates it after VIGIARR_SESSION_IDLE_DAYS days (see sessions.ts).
    if (clock() - r.session.lastSeenAt > LAST_SEEN_THROTTLE_MS) setSessionCookie(req, reply, token!);
  }
  async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
    await requireAuth(req, reply);
    if (reply.sent) return;
    if (req.user!.role !== 'admin') return reply.code(403).send({ error: 'forbidden' });
  }
  return { requireAuth, requireAdmin };
}
