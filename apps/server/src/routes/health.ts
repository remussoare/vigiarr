import type { FastifyInstance } from 'fastify';

export async function healthRoutes(app: FastifyInstance, opts: { version: string; startedAt: number }) {
  // startedAt: start time of THIS process (ms). The web uses it to know whether the panel
  // that responds is the new one after an update (the version alone is not enough in dev).
  const revision = process.env.VIGIARR_BUILD_REVISION?.trim() || null;
  const builtAt = process.env.VIGIARR_BUILD_CREATED?.trim() || null;
  app.get('/health', async () => ({
    ok: true,
    version: opts.version,
    startedAt: opts.startedAt,
    builtAt,
    revision: revision && revision !== 'desconocida' ? revision : null,
  }));
}
