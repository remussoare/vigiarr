import { createReadStream, readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { logAudit } from '../audit/log.js';
import { validateLocalBackupPath, validateRemoteUrl } from '../server/backups/destinations.js';
import { resolveLocalBackupFile, verifyBackupArchive } from '../server/backups/restore.js';
import { BackupBusyError, BackupNotFoundError, runBackupTarget } from '../server/backups/scheduler.js';
import {
  createBackupTarget,
  deleteBackupTarget,
  listBackupRuns,
  listBackupTargets,
  updateBackupTarget,
} from '../server/backups/store.js';
import type { BackupTargetConfig, LocalBackupConfig, S3BackupConfig, WebDavBackupConfig } from '../server/backups/types.js';

const MAX_TARGETS = 25;
const MAX_VERIFY_BASE64_BYTES = 128 * 1024 * 1024; // 128 MB max base64 verify payload

const ConfigSchema = z.object({
  path: z.string().trim().max(500).optional(),
  url: z.string().trim().max(500).optional(),
  username: z.string().trim().max(200).optional(),
  password: z.string().max(500).optional(),
  endpoint: z.string().trim().max(500).optional(),
  bucket: z.string().trim().max(200).optional(),
  region: z.string().trim().max(100).optional(),
  accessKeyId: z.string().trim().max(200).optional(),
  secretAccessKey: z.string().max(500).optional(),
  prefix: z.string().trim().max(200).optional(),
  backupPassword: z.string().max(500).optional(),
});

const TargetCreateBody = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(['local', 'webdav', 's3']),
  config: ConfigSchema,
  includeDb: z.boolean().default(true),
  includeStacks: z.boolean().default(true),
  volumes: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  encryptArchive: z.boolean().default(true),
  scheduleHours: z.number().int().min(1).max(24 * 30).nullable().optional(),
  retentionCount: z.number().int().min(1).max(100).default(7),
  enabled: z.boolean().default(true),
});

const TargetUpdateBody = TargetCreateBody.partial().extend({
  clearBackupPassword: z.boolean().optional(),
});

const VerifyBody = z.object({
  runId: z.number().int().positive().optional(),
  archiveBase64: z.string().min(1).max(MAX_VERIFY_BASE64_BYTES).optional(),
  backupPassword: z.string().max(500).optional(),
});

function validateTargetConfig(
  kind: 'local' | 'webdav' | 's3',
  cfg: z.infer<typeof ConfigSchema>,
  isUpdate: boolean,
): { ok: true; config: BackupTargetConfig } | { ok: false; error: string } {
  const backupPassword = cfg.backupPassword && cfg.backupPassword.length > 0 ? cfg.backupPassword : undefined;
  if (kind === 'local') {
    const rawPath = cfg.path ?? '';
    if (!rawPath && !isUpdate) return { ok: false, error: 'invalid_local_path' };
    if (rawPath) {
      try {
        validateLocalBackupPath(rawPath);
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    }
    const out: LocalBackupConfig = {
      path: rawPath,
      ...(backupPassword ? { backupPassword } : {}),
    };
    return { ok: true, config: out };
  }
  if (kind === 'webdav') {
    const rawUrl = cfg.url ?? '';
    if (!rawUrl && !isUpdate) return { ok: false, error: 'invalid_url' };
    if (rawUrl) {
      try {
        validateRemoteUrl(rawUrl);
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    }
    const out: WebDavBackupConfig = {
      url: rawUrl,
      username: cfg.username ?? '',
      ...(cfg.password ? { password: cfg.password } : {}),
      ...(backupPassword ? { backupPassword } : {}),
    };
    return { ok: true, config: out };
  }
  const rawEndpoint = cfg.endpoint ?? '';
  if (!rawEndpoint && !isUpdate) return { ok: false, error: 'invalid_url' };
  if (rawEndpoint) {
    try {
      validateRemoteUrl(rawEndpoint);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
  if (!isUpdate && (!cfg.bucket?.trim() || !cfg.accessKeyId?.trim() || !cfg.secretAccessKey?.trim())) {
    return { ok: false, error: 'missing_s3_credentials' };
  }
  const out: S3BackupConfig = {
    endpoint: rawEndpoint,
    bucket: cfg.bucket ?? '',
    region: cfg.region || 'auto',
    accessKeyId: cfg.accessKeyId ?? '',
    secretAccessKey: cfg.secretAccessKey ?? '',
    prefix: cfg.prefix ?? '',
    ...(backupPassword ? { backupPassword } : {}),
  };
  return { ok: true, config: out };
}

export async function adminBackupRoutes(app: FastifyInstance, deps: AppDeps) {
  const clock = deps.clock ?? Date.now;

  app.get('/backups/targets', async () => {
    const targets = listBackupTargets(deps.db, deps.config.secretKey);
    const runs = listBackupRuns(deps.db, { limit: 40 });
    let volumes: string[] = [];
    if (deps.docker) {
      try {
        const list = await deps.docker.listVolumes();
        volumes = list
          .map((v) => v.Name)
          .filter((n): n is string => Boolean(n) && !/^[0-9a-f]{64}$/i.test(n))
          .sort();
      } catch {
        volumes = [];
      }
    }
    return { targets, runs, volumes };
  });

  app.post('/backups/targets', async (req, reply) => {
    const parsed = TargetCreateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    if (listBackupTargets(deps.db, deps.config.secretKey).length >= MAX_TARGETS) {
      return reply.code(400).send({ error: 'too_many_targets' });
    }
    const validated = validateTargetConfig(parsed.data.kind, parsed.data.config, false);
    if (!validated.ok) return reply.code(400).send({ error: validated.error });

    const created = createBackupTarget(
      deps.db,
      deps.config.secretKey,
      {
        ...parsed.data,
        config: validated.config,
        scheduleHours: parsed.data.scheduleHours ?? null,
      },
      clock(),
    );
    logAudit(
      deps.db,
      { userId: req.user?.id ?? null, action: 'admin.backup.create', target: created.name, details: { kind: created.kind } },
      clock,
    );
    return reply.code(201).send(created);
  });

  app.put('/backups/targets/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = TargetUpdateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

    const existing = listBackupTargets(deps.db, deps.config.secretKey).find((t) => t.id === id);
    if (!existing) return reply.code(404).send({ error: 'not_found' });

    const nextKind = parsed.data.kind ?? existing.kind;
    if (parsed.data.config !== undefined) {
      const validated = validateTargetConfig(nextKind, parsed.data.config, true);
      if (!validated.ok) return reply.code(400).send({ error: validated.error });
    }

    const updated = updateBackupTarget(deps.db, deps.config.secretKey, id, parsed.data);
    if (!updated) return reply.code(404).send({ error: 'not_found' });
    logAudit(deps.db, { userId: req.user?.id ?? null, action: 'admin.backup.update', target: id }, clock);
    deps.alertsRealtime?.trigger(true);
    return updated;
  });

  app.delete('/backups/targets/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!deleteBackupTarget(deps.db, id)) return reply.code(404).send({ error: 'not_found' });
    logAudit(deps.db, { userId: req.user?.id ?? null, action: 'admin.backup.delete', target: id }, clock);
    deps.alertsRealtime?.trigger(true);
    return reply.code(204).send();
  });

  app.post('/backups/targets/:id/run', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const run = await runBackupTarget(
        deps,
        id,
        req.user ? { id: req.user.id, username: req.user.username } : null,
      );
      logAudit(
        deps.db,
        { userId: req.user?.id ?? null, action: 'admin.backup.run', target: id, details: { runId: run.id, status: run.status } },
        clock,
      );
      return run;
    } catch (err) {
      if (err instanceof BackupNotFoundError) return reply.code(404).send({ error: 'not_found' });
      if (err instanceof BackupBusyError) return reply.code(409).send({ error: 'busy' });
      throw err;
    }
  });

  app.get('/backups/runs', async (req) => {
    const q = req.query as { targetId?: string; limit?: string };
    const limit = q.limit ? Number(q.limit) : 40;
    return {
      runs: listBackupRuns(deps.db, {
        targetId: q.targetId || undefined,
        limit: Number.isFinite(limit) ? limit : 40,
      }),
    };
  });

  app.get('/backups/runs/:id/download', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isFinite(id) || id <= 0) return reply.code(400).send({ error: 'bad_request' });
    const resolved = resolveLocalBackupFile(deps.db, deps.config.secretKey, id);
    if (!resolved) return reply.code(404).send({ error: 'not_found' });

    logAudit(
      deps.db,
      { userId: req.user?.id ?? null, action: 'admin.backup.download', target: resolved.filename },
      clock,
    );

    return reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="${resolved.filename}"`)
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .send(createReadStream(resolved.filePath));
  });

  app.post('/backups/verify', async (req, reply) => {
    const parsed = VerifyBody.safeParse(req.body);
    if (!parsed.success || (!parsed.data.runId && !parsed.data.archiveBase64)) {
      return reply.code(400).send({ error: 'invalid_body' });
    }

    let data: Buffer;
    let password = parsed.data.backupPassword;

    if (parsed.data.runId) {
      const resolved = resolveLocalBackupFile(deps.db, deps.config.secretKey, parsed.data.runId);
      if (!resolved) return reply.code(404).send({ error: 'not_found' });
      data = readFileSync(resolved.filePath);
      if (!password && resolved.backupPassword) password = resolved.backupPassword;
    } else {
      data = Buffer.from(parsed.data.archiveBase64!, 'base64');
    }

    try {
      const result = verifyBackupArchive(data, deps.config.secretKey, password);
      return result;
    } catch (err) {
      return reply.code(400).send({
        valid: false,
        error: (err as Error)?.message || 'invalid_archive',
      });
    }
  });
}
