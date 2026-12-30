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

    let effectiveOrigin: string | undefined;
    const origin = req.headers.origin;
    if (origin) {
      if (origin === 'null') return reply.code(403).send({ error: 'csrf' });
      effectiveOrigin = origin;
    } else if (typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
      try {
        effectiveOrigin = new URL(req.headers.referer).origin;
      } catch {
        return reply.code(403).send({ error: 'csrf' });
      }
    }

    if (!effectiveOrigin) return;
    const host = req.headers.host;
    const toOrigin = (raw: string) => {
      try {
        return new URL(raw).origin;
      } catch {
        return undefined;
      }
    };
    const allowed = new Set(
      [
        host ? `http://${host}` : undefined,
        host ? `https://${host}` : undefined,
        host ? toOrigin(`http://${host}`) : undefined,
        host ? toOrigin(`https://${host}`) : undefined,
        publicOrigin,
      ].filter(Boolean),
    );
    if (
      process.env.NODE_ENV !== 'production' &&
      (effectiveOrigin.startsWith('http://localhost:') ||
        effectiveOrigin === 'http://localhost' ||
        effectiveOrigin.startsWith('http://127.0.0.1:') ||
        effectiveOrigin === 'http://127.0.0.1')
    ) {
      allowed.add(effectiveOrigin);
    }
    if (!allowed.has(effectiveOrigin)) return reply.code(403).send({ error: 'csrf' });
  };
}
