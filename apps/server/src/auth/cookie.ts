import type { FastifyReply, FastifyRequest } from 'fastify';
import { PENDING_TTL_MS, SESSION_COOKIE, SESSION_MAX_AGE_S } from './sessions.js';

export function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string, pending = false) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: pending ? PENDING_TTL_MS / 1000 : SESSION_MAX_AGE_S,
    secure: req.protocol === 'https',
  });
}
