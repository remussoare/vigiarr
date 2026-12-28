import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app.js';
import { getDeployConfig } from '../server/projects/deploy-store.js';
import { runProjectAutoDeploy, verifyWebhookRequest } from '../server/projects/git-deploy.js';

/**
 * Universal Git / CI webhook receiver (Forgejo, Gitea, GitHub, GitLab, Bearer CI).
 * Registered under `/api` -> `POST /api/deploy/webhook/:projectId`.
 * Preserves exact raw body bytes so HMAC-SHA256 signature verification never fails due to JSON re-serialization.
 */
export async function deployWebhookRoutes(app: FastifyInstance, deps: AppDeps) {
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    done(null, typeof body === 'string' ? body : String(body ?? ''));
  });
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => {
    done(null, typeof body === 'string' ? body : String(body ?? ''));
  });

  const hits = new Map<string, { count: number; resetAt: number }>();
  const RATE_WINDOW_MS = 60_000;
  const RATE_MAX = 30;

  app.post('/deploy/webhook/:projectId', async (req, reply) => {
    const projectId = (req.params as { projectId?: string }).projectId?.trim();
    if (!projectId || projectId.length > 128) return reply.code(400).send({ error: 'invalid_project' });

    const now = (deps.clock ?? Date.now)();
    const rateKey = `${req.ip}|${projectId}`;
    const bucket = hits.get(rateKey);
    if (bucket && bucket.resetAt > now) {
      if (bucket.count >= RATE_MAX) return reply.code(429).send({ error: 'rate_limited' });
      bucket.count++;
    } else {
      if (hits.size > 1000) hits.clear();
      hits.set(rateKey, { count: 1, resetAt: now + RATE_WINDOW_MS });
    }

    const cfg = getDeployConfig(deps.db, deps.config.secretKey, projectId);
    if (!cfg || !cfg.webhookEnabled) return reply.code(401).send({ error: 'unauthorized' });

    const rawBody = typeof req.body === 'string' ? req.body : req.body ? JSON.stringify(req.body) : '';
    const v = verifyWebhookRequest(req.headers, rawBody, cfg.webhookSecret, cfg.branch);
    if (!v.ok) return reply.code(401).send({ error: 'unauthorized' });
    if (v.ignored) return reply.code(200).send({ ok: true, ignored: true, reason: v.reason });

    const sync = (req.query as { sync?: string })?.sync === '1';
    const triggerOpts = {
      trigger: 'webhook' as const,
      by: `webhook:${v.provider ?? 'ci'}`,
      commitSha: v.commitSha,
      commitMessage: v.commitMessage,
    };

    if (sync) {
      const res = await runProjectAutoDeploy(deps, cfg.projectId, triggerOpts);
      const code = res.status === 'failed' ? 500 : 200;
      return reply.code(code).send({ ok: res.status !== 'failed', ...res });
    }

    void runProjectAutoDeploy(deps, cfg.projectId, triggerOpts).catch(() => undefined);
    return reply.code(202).send({
      ok: true,
      status: 'started',
      project: cfg.projectName,
      branch: cfg.branch,
      provider: v.provider,
    });
  });
}
