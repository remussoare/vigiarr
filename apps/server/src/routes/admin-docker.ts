import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app.js';
import type { DockerPort } from '../server/docker/port.js';
import { HasDependentsError, LeftoverOldError, NoBackupError, StuckNewError, rollbackContainer, updateContainer } from '../server/docker/update-run.js';
import { dockerError } from './server.js';
import { z } from 'zod';
import { BuiltinNetworkError, ConfirmMismatchError, NAME, NameTakenError, cleanDocker, createNetwork, createVolume, deleteContainer, deleteImage, deleteNetwork, deleteStack, deleteVolume, dockerUsage, pruneOrphanVolumes } from '../server/docker/cleanup.js';
import { LeftoverNotAllowedError, actOnLeftover, listLeftovers } from '../server/docker/leftovers.js';
import {
  deleteVolumeEntry,
  downloadVolumeFile,
  getContainerMounts,
  listVolumeDir,
  MAX_UPLOAD_BYTES,
  mkdirVolumeDir,
  readVolumeFile,
  uploadVolumeFile,
  VolumeFileError,
  writeVolumeFile,
} from '../server/docker/volume-files.js';
import { setMeta } from '../server/docker/meta.js';
import { ICON_BASE } from '../server/docker/icons.js';
import { checkImageNow, checkUpdates, effectiveUpdateStatus, getUpdateFor, getUpdates, resolveContainerImageRef } from '../server/docker/updates.js';
import { desc, eq } from 'drizzle-orm';
import { findContainer, runAction } from '../server/docker/actions.js';
import { readLines } from '../server/docker/logs.js';
import { maskEnv } from '../server/docker/inspect.js';
import { sanitizeOutput } from '../server/projects/compose.js';
import { projectDeployRuns } from '../db/schema.js';
import { diagnoseDockerWithAi, getAiStatus } from '../rules/ai.js';
import { logAudit } from '../audit/log.js';

const HttpUrl = z.string().trim().url().refine((u) => /^https?:\/\//i.test(u)).refine((u) => { const x = new URL(u); return !x.username && !x.password; });
/** Custom icon: an http(s) URL or a file already downloaded and served by the panel. */
const LocalIcon = z.string().regex(/^\/api\/server\/icons\/[a-z0-9][a-z0-9._-]{0,150}\.(svg|png|webp|jpg|jpeg|gif)$/);
const IconRef = z.union([HttpUrl, LocalIcon]);
const IconBody = z.union([z.object({ auto: z.literal(true) }), z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,120}$/) }), z.object({ url: HttpUrl })]);
const Meta = z
  .object({ status: z.enum(['new', 'visible', 'hidden']).optional(), important: z.boolean().optional(), icon: IconRef.nullable().optional(), url: HttpUrl.nullable().optional(), links: z.array(HttpUrl).min(1).max(6).nullable().optional() })
  .refine((m) => Object.values(m).some((v) => v !== undefined));

const RenameContainerBody = z.object({
  name: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/),
});

const DiagnoseBody = z.object({
  kind: z.enum(['container', 'deploy']),
  target: z.string().trim().min(1).max(200),
  logTail: z.string().max(40_000).optional(),
});

function sanitizeLogTail(raw: string, maxLines = 60): string {
  const cleaned = sanitizeOutput(raw, 32 * 1024)
    .replace(/([A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|AUTH)[A-Z0-9_]*\s*[=:]\s*)(\S+)/gi, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***');
  const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
  return lines.slice(-maxLines).join('\n');
}

/** /api/admin/docker/*: administrator only (the /api/admin guard already requires it). */
export async function adminDockerRoutes(app: FastifyInstance, deps: AppDeps & { docker: DockerPort }) {
  const clock = deps.clock ?? Date.now;

  // AI root-cause diagnosis for failed Docker containers or Git/Compose deploys (admin only)
  app.post('/docker/diagnose', async (req, reply) => {
    const parsed = DiagnoseBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    if (!getAiStatus(deps).configured) {
      return reply.code(400).send({ error: 'ai_not_configured' });
    }

    const { kind, target } = parsed.data;
    let rawLog = parsed.data.logTail ?? '';
    let metadata = '';

    if (kind === 'container') {
      try {
        const { raw } = await findContainer(deps.docker, target);
        if (!rawLog.trim()) {
          const lines = await readLines(await deps.docker.logs(raw.Id, { tail: 60, follow: false })).catch(() => []);
          rawLog = lines.map((l) => l.text).join('\n');
        }
        const ins = await deps.docker.inspectContainer(raw.Id).catch(() => null);
        if (ins) {
          const envMasked = maskEnv(ins.Config?.Env ?? [])
            .slice(0, 30)
            .map((e) => `${e.key}=${e.value}`)
            .join('\n');
          metadata = [
            `Image: ${ins.Config?.Image ?? raw.Image}`,
            `Status: ${ins.State?.Status ?? raw.State}`,
            `ExitCode: ${ins.State?.ExitCode ?? '?'}`,
            `OOMKilled: ${Boolean(ins.State?.OOMKilled)}`,
            (ins.State as { Error?: string } | undefined)?.Error ? `DockerError: ${sanitizeOutput(String((ins.State as { Error?: string }).Error), 512)}` : '',
            envMasked ? `Env (masked):\n${envMasked}` : '',
          ]
            .filter(Boolean)
            .join('\n');
        }
      } catch (e) {
        if (!rawLog.trim()) return dockerError(e, reply);
      }
    } else {
      if (!rawLog.trim()) {
        const lastRun = deps.db
          .select()
          .from(projectDeployRuns)
          .where(eq(projectDeployRuns.projectName, target))
          .orderBy(desc(projectDeployRuns.startedAt))
          .limit(1)
          .get();
        if (lastRun) {
          rawLog = [lastRun.error ?? '', lastRun.log ?? ''].filter(Boolean).join('\n');
          metadata = `Deploy trigger: ${lastRun.trigger}, status: ${lastRun.status}, commit: ${lastRun.commitSha ?? 'unknown'}`;
        }
      }
    }

    const sanitizedLog = sanitizeLogTail(rawLog, 60);
    try {
      const result = await diagnoseDockerWithAi(deps, {
        kind,
        target,
        logTail: sanitizedLog,
        metadata,
      });
      logAudit(deps.db, { userId: req.user!.id, action: 'docker.ai_diagnose', target: `${kind}:${target}`, details: { provider: result.provider, model: result.model } }, clock);
      return result;
    } catch (err) {
      return reply.code(502).send({ error: 'ai_diagnose_failed', detail: (err as Error).message });
    }
  });

  app.post('/docker/containers/:name/rename', async (req, reply) => {
    const p = z.object({ name: z.string().min(1) }).safeParse(req.params);
    const b = RenameContainerBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const { raw } = await findContainer(deps.docker, p.data.name);
      if (raw.Labels?.['com.docker.compose.project']) {
        return reply.code(409).send({ error: 'managed_by_compose' });
      }
      const currentName = (raw.Names?.[0] ?? p.data.name).replace(/^\//, '');
      await deps.docker.renameContainer(raw.Id, b.data.name);
      deps.db.$client.transaction(() => {
        deps.db.$client.prepare('UPDATE container_meta SET name = ? WHERE name = ?').run(b.data.name, currentName);
        deps.db.$client.prepare('UPDATE update_backups SET container = ? WHERE container = ?').run(b.data.name, currentName);
      })();
      logAudit(deps.db, {
        userId: req.user!.id,
        action: 'container.rename',
        target: `container:${b.data.name}`,
        details: { from: currentName, to: b.data.name },
      }, clock);
      return { ok: true, name: b.data.name };
    } catch (e) {
      return dockerError(e, reply);
    }
  });
  app.post('/docker/containers/:name/update', async (req, reply) => {
    try {
      await updateContainer(deps, req.user!, (req.params as { name: string }).name);
      return reply.code(204).send();
    } catch (e) {
      if (e instanceof LeftoverOldError) return reply.code(409).send({ error: 'leftover_old' });
      if (e instanceof HasDependentsError) return reply.code(409).send({ error: 'has_dependents', dependents: e.dependents });
      if (e instanceof StuckNewError) return reply.code(502).send({ error: 'restore_incomplete', detail: e.message, stuck: e.stuck, original: e.original });
      return dockerError(e, reply);
    }
  });

  app.post('/docker/containers/:name/rollback', async (req, reply) => {
    try {
      await rollbackContainer(deps, req.user!, (req.params as { name: string }).name);
      return reply.code(204).send();
    } catch (e) {
      if (e instanceof NoBackupError) return reply.code(409).send({ error: 'no_backup' });
      if (e instanceof LeftoverOldError) return reply.code(409).send({ error: 'leftover_old' });
      if (e instanceof HasDependentsError) return reply.code(409).send({ error: 'has_dependents', dependents: e.dependents });
      if (e instanceof StuckNewError) return reply.code(502).send({ error: 'restore_incomplete', detail: e.message, stuck: e.stuck, original: e.original });
      return dockerError(e, reply);
    }
  });

  const run = (fn: () => Promise<unknown>) => async (_req: unknown, reply: import('fastify').FastifyReply) => {
    try {
      await fn();
      return reply.code(204).send();
    } catch (e) {
      if (e instanceof ConfirmMismatchError) return reply.code(400).send({ error: 'confirm_mismatch' });
      if (e instanceof BuiltinNetworkError) return reply.code(409).send({ error: 'builtin_network' });
      if (e instanceof NameTakenError) return reply.code(409).send({ error: 'name_taken' });
      return dockerError(e, reply);
    }
  };

  app.get('/docker/usage', async (_req, reply) => {
    try {
      return await dockerUsage(deps);
    } catch (e) {
      return dockerError(e, reply);
    }
  });

  // Check for updates manually: revalidates against the registries without waiting for the periodic job.
  // A container's update status (local and published version/date/sha), without going out to the network.
  app.get('/docker/containers/:name/update-status', async (req, reply) => {
    try {
      const { raw } = await findContainer(deps.docker, (req.params as { name: string }).name);
      const imageRef = await resolveContainerImageRef(deps.docker, raw);
      const stored = getUpdateFor(deps.db, imageRef) ?? getUpdateFor(deps.db, raw.Image);
      const u = effectiveUpdateStatus(stored, raw.ImageID);
      return u ? { image: u.image, status: u.status, checkedAt: u.checkedAt, localDigest: u.localDigest, remoteDigest: u.remoteDigest, localVersion: u.localVersion, localCreated: u.localCreated, remoteVersion: u.remoteVersion, remoteCreated: u.remoteCreated } : { image: imageRef, status: 'unknown', checkedAt: null, localDigest: null, remoteDigest: null, localVersion: null, localCreated: null, remoteVersion: null, remoteCreated: null };
    } catch (e) {
      return dockerError(e, reply);
    }
  });

  // Revalidates only this container against the registry (sha/version/date) and returns the status.
  app.post('/docker/containers/:name/update-check', async (req, reply) => {
    try {
      const { raw } = await findContainer(deps.docker, (req.params as { name: string }).name);
      const imageRef = await resolveContainerImageRef(deps.docker, raw);
      const checked = await checkImageNow(deps, imageRef, clock(), fetch, {
        localImageId: raw.ImageID,
        projectName: raw.Labels?.['com.docker.compose.project'],
      });
      const u = effectiveUpdateStatus(checked, raw.ImageID);
      return u ? { image: u.image, status: u.status, checkedAt: u.checkedAt, localDigest: u.localDigest, remoteDigest: u.remoteDigest, localVersion: u.localVersion, localCreated: u.localCreated, remoteVersion: u.remoteVersion, remoteCreated: u.remoteCreated } : { image: imageRef, status: 'unknown', checkedAt: null, localDigest: null, remoteDigest: null, localVersion: null, localCreated: null, remoteVersion: null, remoteCreated: null };
    } catch (e) {
      return dockerError(e, reply);
    }
  });

  // Raw container inspection (`docker inspect` JSON): admin only (it carries variables with secrets).
  app.get('/docker/containers/:name/inspect', async (req, reply) => {
    try {
      const { raw } = await findContainer(deps.docker, (req.params as { name: string }).name);
      return await deps.docker.inspectContainer(raw.Id);
    } catch (e) {
      return dockerError(e, reply);
    }
  });

  // Search icons in the dashboard-icons catalog (to assign them by hand).
  app.get('/docker/icons/search', async (req) => {
    const q = String((req.query as { q?: string }).q ?? '');
    return { results: await deps.icons!.search(q, 60) };
  });

  // Assign icon: from the catalog (slug) or a URL; it is downloaded and stored in the panel. auto=true goes back to the image's one.
  app.post('/docker/containers/:name/icon', async (req, reply) => {
    const p = IconBody.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    const name = (req.params as { name: string }).name;
    try {
      await findContainer(deps.docker, name);
      if ('auto' in p.data) {
        setMeta(deps.db, name, { icon: null }, clock());
        return { icon: null };
      }
      const file = 'slug' in p.data ? await deps.icons!.downloadSlug(p.data.slug) : await deps.icons!.downloadUrl(p.data.url);
      const icon = `${ICON_BASE}${file}`;
      setMeta(deps.db, name, { icon }, clock());
      logAudit(deps.db, { userId: req.user!.id, action: 'docker.icon', target: `container:${name}`, details: { icon } }, clock);
      return { icon };
    } catch (e) {
      const code = (e as Error).message;
      if (code === 'offline') return reply.code(409).send({ error: 'offline' });
      if (code === 'icon_type' || code === 'icon_size') return reply.code(422).send({ error: code });
      if (code === 'icon_url' || code === 'icon_slug') return reply.code(400).send({ error: code });
      if (code.startsWith('icon_http_')) return reply.code(502).send({ error: 'icon_fetch' });
      return dockerError(e, reply);
    }
  });

  app.post('/docker/updates/check', async (_req, reply) => {
    try {
      await checkUpdates(deps, clock(), fetch, true);
      return [...getUpdates(deps.db).values()].map((u) => ({ image: u.image, status: u.status, checkedAt: u.checkedAt }));
    } catch (e) {
      return dockerError(e, reply);
    }
  });

  app.post('/docker/clean', async (req, reply) => {
    try {
      return await cleanDocker(deps, req.user!, clock());
    } catch (e) {
      return dockerError(e, reply);
    }
  });

  app.delete('/docker/containers/:name', (req, reply) =>
    run(() => {
      const q = req.query as { force?: string; volumes?: string };
      return deleteContainer(deps, req.user!, (req.params as { name: string }).name, q.force === '1', q.volumes === '1');
    })(req, reply));

  // Admin only: pause, resume and force stop.
  const Power = z.object({ name: z.string().min(1).max(255), action: z.enum(['pause', 'unpause', 'kill']) });
  app.post('/docker/containers/:name/:action', async (req, reply) => {
    const p = Power.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    try {
      await runAction(deps, req.user!, p.data.name, p.data.action);
      return reply.code(204).send();
    } catch (e) {
      return dockerError(e, reply);
    }
  });
  app.delete('/docker/images/:id', (req, reply) => run(() => deleteImage(deps, req.user!, (req.params as { id: string }).id))(req, reply));
  const Name = z.object({ name: z.string().regex(NAME) });
  app.post('/docker/volumes', (req, reply) => {
    const p = Name.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    return run(() => createVolume(deps, req.user!, p.data.name))(req, reply);
  });
  app.post('/docker/networks', (req, reply) => {
    const p = Name.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    return run(() => createNetwork(deps, req.user!, p.data.name))(req, reply);
  });
  // Leftovers from updates, forgotten tasks and half-built compose containers, to review by hand.
  app.get('/docker/leftovers', async (_req, reply) => {
    try {
      return { items: await listLeftovers(deps) };
    } catch (e) {
      return dockerError(e, reply);
    }
  });
  for (const action of ['delete', 'restore'] as const) {
    app.post(`/docker/leftovers/:name/${action}`, async (req, reply) => {
      try {
        await actOnLeftover(deps, req.user!, (req.params as { name: string }).name, action);
        return reply.code(204).send();
      } catch (e) {
        if (e instanceof LeftoverNotAllowedError) return reply.code(409).send({ error: 'not_allowed' });
        return dockerError(e, reply);
      }
    });
  }
  app.post('/docker/volumes/prune', async (req, reply) => {
    try {
      return await pruneOrphanVolumes(deps, req.user!);
    } catch (e) {
      return dockerError(e, reply);
    }
  });
  app.delete('/docker/volumes/:name', (req, reply) =>
    run(() => deleteVolume(deps, req.user!, (req.params as { name: string }).name, (req.body as { confirm?: unknown } | undefined)?.confirm))(req, reply));
  app.delete('/docker/stacks/:stack', async (req, reply) => {
    const stack = (req.params as { stack: string }).stack;
    const body = (req.body as { confirm?: unknown; deleteVolumes?: boolean; deleteDataFolder?: boolean } | undefined) ?? {};
    try {
      return await deleteStack(deps, req.user!, stack, {
        confirm: body.confirm,
        deleteVolumes: Boolean(body.deleteVolumes),
        deleteDataFolder: Boolean(body.deleteDataFolder),
      });
    } catch (e) {
      if (e instanceof ConfirmMismatchError) return reply.code(400).send({ error: 'confirm_mismatch' });
      return dockerError(e, reply);
    }
  });
  app.delete('/docker/networks/:id', (req, reply) => run(() => deleteNetwork(deps, req.user!, (req.params as { id: string }).id))(req, reply));

  app.patch('/docker/containers/:name/meta', async (req, reply) => {
    const p = Meta.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'invalid_body' });
    const name = (req.params as { name: string }).name;
    setMeta(deps.db, name, p.data, clock());
    logAudit(deps.db, { userId: req.user!.id, action: 'docker.meta', target: `container:${name}`, details: p.data }, clock);
    return reply.code(204).send();
  });

  // ---- Container volume files explorer & editor (admin only) ----
  const volErr = (e: unknown, reply: import('fastify').FastifyReply) => {
    if (e instanceof VolumeFileError) {
      if (e.code === 'not_found') return reply.code(404).send({ error: e.code });
      if (e.code === 'read_only_mount' || e.code === 'symlink_escape') return reply.code(403).send({ error: e.code });
      if (e.code === 'file_too_large') return reply.code(413).send({ error: e.code });
      if (e.code === 'container_stopped') return reply.code(409).send({ error: e.code });
      if (e.code === 'invalid_path') return reply.code(400).send({ error: e.code });
      return reply.code(502).send({ error: e.code, detail: e.message });
    }
    return dockerError(e, reply);
  };

  const WriteVolBody = z.object({
    mount: z.string().min(1).max(400),
    path: z.string().min(1).max(1000),
    content: z.string().max(600_000),
  });
  const MkdirVolBody = z.object({
    mount: z.string().min(1).max(400),
    path: z.string().min(1).max(1000),
  });

  app.get('/docker/containers/:name/files/mounts', async (req, reply) => {
    try {
      return await getContainerMounts(deps.docker, (req.params as { name: string }).name);
    } catch (e) {
      return volErr(e, reply);
    }
  });

  app.get('/docker/containers/:name/files/list', async (req, reply) => {
    const q = req.query as { mount?: string; path?: string };
    if (!q.mount) return reply.code(400).send({ error: 'invalid_path' });
    try {
      return await listVolumeDir(deps.docker, (req.params as { name: string }).name, q.mount, q.path ?? '');
    } catch (e) {
      return volErr(e, reply);
    }
  });

  app.get('/docker/containers/:name/files/read', async (req, reply) => {
    const q = req.query as { mount?: string; path?: string };
    if (!q.mount || !q.path) return reply.code(400).send({ error: 'invalid_path' });
    try {
      return await readVolumeFile(deps.docker, (req.params as { name: string }).name, q.mount, q.path);
    } catch (e) {
      return volErr(e, reply);
    }
  });

  app.put('/docker/containers/:name/files/write', async (req, reply) => {
    const b = WriteVolBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    const name = (req.params as { name: string }).name;
    try {
      const res = await writeVolumeFile(deps.docker, name, b.data.mount, b.data.path, b.data.content);
      logAudit(deps.db, { userId: req.user!.id, action: 'docker.volume_file_write', target: `container:${name}`, details: { mount: b.data.mount, path: res.path, size: res.size } }, clock);
      return res;
    } catch (e) {
      return volErr(e, reply);
    }
  });

  app.post('/docker/containers/:name/files/mkdir', async (req, reply) => {
    const b = MkdirVolBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    const name = (req.params as { name: string }).name;
    try {
      const res = await mkdirVolumeDir(deps.docker, name, b.data.mount, b.data.path);
      logAudit(deps.db, { userId: req.user!.id, action: 'docker.volume_mkdir', target: `container:${name}`, details: { mount: b.data.mount, path: res.path } }, clock);
      return res;
    } catch (e) {
      return volErr(e, reply);
    }
  });

  app.delete('/docker/containers/:name/files/delete', async (req, reply) => {
    const q = req.query as { mount?: string; path?: string };
    if (!q.mount || !q.path) return reply.code(400).send({ error: 'invalid_path' });
    const name = (req.params as { name: string }).name;
    try {
      const res = await deleteVolumeEntry(deps.docker, name, q.mount, q.path);
      logAudit(deps.db, { userId: req.user!.id, action: 'docker.volume_file_delete', target: `container:${name}`, details: { mount: q.mount, path: res.path } }, clock);
      return res;
    } catch (e) {
      return volErr(e, reply);
    }
  });

  app.get('/docker/containers/:name/files/download', async (req, reply) => {
    const q = req.query as { mount?: string; path?: string };
    if (!q.path) return reply.code(400).send({ error: 'invalid_path' });
    const name = (req.params as { name: string }).name;
    try {
      const res = await downloadVolumeFile(deps.docker, name, q.path, q.mount);
      const safeName = res.filename.replace(/["\\\r\n]/g, '_');
      reply.header('Content-Type', 'application/octet-stream');
      reply.header('Content-Disposition', `attachment; filename="${safeName}"`);
      return reply.send(res.content);
    } catch (e) {
      return volErr(e, reply);
    }
  });

  const UploadVolBody = z.object({
    mount: z.string().min(1).max(400).optional(),
    path: z.string().min(1).max(1000),
    contentBase64: z.string().max(Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 64),
  });

  app.post('/docker/containers/:name/files/upload', { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const b = UploadVolBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    const name = (req.params as { name: string }).name;
    const raw = b.data.contentBase64.replace(/\s+/g, '');
    if (raw.length > 0 && !/^[A-Za-z0-9+/]*={0,2}$/.test(raw)) {
      return reply.code(400).send({ error: 'invalid_base64' });
    }
    const buf = Buffer.from(raw, 'base64');
    if (buf.length > MAX_UPLOAD_BYTES) {
      return reply.code(413).send({ error: 'file_too_large' });
    }
    try {
      const res = await uploadVolumeFile(deps.docker, name, b.data.path, buf, b.data.mount);
      logAudit(deps.db, { userId: req.user!.id, action: 'docker.volume_file_upload', target: `container:${name}`, details: { mount: res.mount, path: res.path, size: res.size } }, clock);
      return res;
    } catch (e) {
      return volErr(e, reply);
    }
  });
}
