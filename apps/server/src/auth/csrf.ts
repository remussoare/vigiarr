import type { FastifyReply, FastifyRequest } from 'fastify';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Blocks state-changing requests coming from another site, including "same-site" ones
 * (other apps on the same host with another port, or subdomains of the same domain).
 */
export function makeCsrfHook(publicUrl?: string) {
  const publicOrigin = publicUrl ? new URL(publicUrl).origin : undefined;
  return async function csrf(req: FastifyRequest, reply: FastifyReply) {
    if (SAFE.has(req.method)) return;
    const sfs = req.headers['sec-fetch-site'];
    if (sfs && sfs !== 'same-origin' && sfs !== 'none') return reply.code(403).send({ error: 'csrf' });
    const origin = req.headers.origin;
    if (!origin) return;
    const host = req.headers.host;
    const allowed = new Set([`http://${host}`, `https://${host}`, publicOrigin].filter(Boolean));
    if (process.env.NODE_ENV !== 'production' && (origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:'))) {
      allowed.add(origin);
    }
    if (!allowed.has(origin)) return reply.code(403).send({ error: 'csrf' });
  };
}
