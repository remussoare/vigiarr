import { t } from '../i18n/index.js';
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { DockerPort } from '../server/docker/port.js';
import { findPortOwners } from '../server/docker/port-conflict.js';
import { dockerError } from './server.js';
import { logAudit } from '../audit/log.js';
import { discoverProjects, scanTree, stacksDirExists, stacksOf, summarizeProject } from '../server/projects/scanner.js';
import {
  FsConflictError,
  FsInvalidError,
  FsNotFoundError,
  FsTooLargeError,
  PROJECT_NAME,
  createEntry,
  deleteEntry,
  readTextFile,
  renameEntry,
  resolveInProject,
  resolveProjectDir,
  writeTextFile,
} from '../server/projects/fs.js';
import { listEnvVars, parseEnvVars } from '../server/projects/env.js';
import { composeLogs, effectiveConfig, validateBuffer, validateCompose, type ComposeRunner } from '../server/projects/compose.js';
import { buildProject, deleteProject, deployProject, executeTechnicalRename, previewTechnicalRename, renameProjectVisual, runProjectOperation } from '../server/projects/operations.js';
import { linkage, type LinkCandidate, type LinkedContainer, type LinkedInfo } from '../server/projects/linkage.js';
import { deleteProjectRecord, findProjectByIdOrName, syncDiscoveredProject } from '../server/projects/store.js';
import {
  deleteDeployConfig,
  getDeployConfig,
  listDeployConfigs,
  listDeployRuns,
  listRecentDeployRuns,
  regenerateWebhookSecret,
  toPublicDeployConfig,
  upsertDeployConfig,
} from '../server/projects/deploy-store.js';
import { COMMIT_SHA_RE, cancelQueuedDeploy, createProjectFromGit, listQueuedDeploys, rollbackProjectDeploy, runProjectAutoDeploy } from '../server/projects/git-deploy.js';
import { getStackTemplate, renderTemplateEnv, STACK_TEMPLATES } from '../server/projects/templates.js';
import { getSettings } from '../settings/store.js';

type Deps = AppDeps & { docker: DockerPort };

function fsError(e: unknown, reply: FastifyReply) {
  if (e instanceof FsNotFoundError) return reply.code(404).send({ error: 'not_found' });
  if (e instanceof FsConflictError) return reply.code(409).send({ error: e.message || 'changed_externally' });
  if (e instanceof FsTooLargeError) return reply.code(413).send({ error: 'too_large' });
  if (e instanceof FsInvalidError) return reply.code(400).send({ error: (e as Error).message || 'invalid_path' });
  return dockerError(e, reply);
}

function runner(deps: Deps): ComposeRunner {
  if (!deps.compose) throw new Error('sin runner de compose');
  return deps.compose;
}

const Name = z.object({ name: z.string().min(1).max(128) });
const PathQ = z.object({ path: z.string().min(1).max(1024) });
const ContentBody = z.object({ content: z.string().max(512 * 1024), baseMtime: z.number().optional() });


function statusOf(l: LinkedInfo, hasCompose: boolean): 'running' | 'stopped' | 'partial' | 'unknown' | 'unlinked' {
  if (!hasCompose && l.total === 0 && l.candidates.length === 0) return 'unlinked';
  if (l.total === 0) return 'unknown';
  if (l.running === l.total) return 'running';
  if (l.running === 0) return 'stopped';
  return 'partial';
}

/** /api/admin/projects/*: administrator only (the /api/admin guard already requires it). */
export async function adminProjectsRoutes(app: FastifyInstance, deps: Deps) {
  const stacksDir = () => stacksOf(deps.config);
  const clock = deps.clock ?? Date.now;

  const CreateProjectBody = z.object({ name: z.string().regex(PROJECT_NAME) });
  app.post('/projects', async (req, reply) => {
    const b = CreateProjectBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      mkdirSync(stacksDir(), { recursive: true });
      const root = realpathSync(stacksDir());
      const dir = join(root, b.data.name);
      try {
        mkdirSync(dir);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return reply.code(409).send({ error: 'name_taken' });
        throw e;
      }
      const defaultCompose = `services:\n  app:\n    image: nginx:alpine\n    restart: unless-stopped\n`;
      writeFileSync(join(dir, 'docker-compose.yml'), defaultCompose, { mode: 0o644 });
      writeFileSync(join(dir, '.env'), `${t('server.project.envHeader', { name: b.data.name })}\n`, { mode: 0o600 });
      logAudit(deps.db, { userId: req.user!.id, action: 'project.create', target: `project:${b.data.name}` }, clock);
      return reply.code(201).send({ ok: true, name: b.data.name });
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const folderOf = (idOrName: string): string => {
    const rec = findProjectByIdOrName(deps.db, idOrName);
    return rec ? rec.name : idOrName;
  };

  app.get('/projects', async () => {
    if (!stacksDirExists(stacksDir())) return { stacksDir: stacksDir(), missing: true, projects: [] };
    const projects = discoverProjects(stacksDir());
    const deployByProject = new Map(
      listDeployConfigs(deps.db, deps.config.secretKey).map((d) => [d.projectId, toPublicDeployConfig(d)]),
    );
    const out = [];
    for (const p of projects) {
      const record = syncDiscoveredProject(deps.db, stacksDir(), p.name, p.composeFile, p.composeProjectName ?? null, clock());
      const link = await linkage(deps, stacksDir(), p.name, p.mtime, { composeProjectName: record.composeProjectName });
      const dep = deployByProject.get(record.id);
      out.push({
        ...p,
        id: record.id,
        displayName: record.displayName,
        path: record.path,
        composeProjectName: record.composeProjectName,
        containers: { total: link.total, running: link.running, stopped: link.stopped },
        drift: link.drift,
        status: statusOf(link, !!p.composeFile),
        unverified: link.candidates.length,
        deploy: dep
          ? {
              strategy: dep.strategy,
              pollMode: dep.pollMode,
              webhookEnabled: dep.webhookEnabled,
              lastStatus: dep.lastStatus,
              lastDeployedAt: dep.lastDeployedAt,
              lastCommit: dep.lastCommit,
            }
          : null,
      });
    }
    return { stacksDir: stacksDir(), missing: false, projects: out };
  });

  app.get('/projects/deploys', async () => {
    const deploys = listDeployConfigs(deps.db, deps.config.secretKey).map((d) => {
      const pub = toPublicDeployConfig(d);
      return { ...pub, webhookSecret: '' };
    });
    const runs = listRecentDeployRuns(deps.db, 40);
    const queued = listQueuedDeploys();
    const s = getSettings(deps.db);
    return {
      deploys,
      runs,
      queued,
      defaults: {
        watchMinutes: s.deployWatchMinutes ?? 2,
        autoHours: s.deployAutoHours ?? 6,
      },
    };
  });

  // ---- Curated 1-Click Stack Templates ("Plantillas Vigiarr") ----
  app.get('/projects/templates', async () => {
    const templates = await Promise.all(
      STACK_TEMPLATES.map(async (tpl) => {
        const defaultPorts = await Promise.all(
          tpl.defaultPorts.map(async (p) => {
            const owners = await findPortOwners(deps.docker, p.defaultPort, p.proto);
            return {
              ...p,
              inUse: owners.length > 0,
              owners,
            };
          }),
        );
        return {
          id: tpl.id,
          name: tpl.name,
          category: tpl.category,
          icon: tpl.icon,
          descriptionEs: tpl.descriptionEs,
          descriptionEn: tpl.descriptionEn,
          defaultPorts,
          envVars: tpl.envVars,
        };
      }),
    );
    return { templates };
  });

  const FromTemplateBody = z.object({
    templateId: z.string().trim().min(1).max(64),
    name: z.string().trim().regex(PROJECT_NAME),
    ports: z.record(z.string(), z.coerce.number().int().min(1).max(65535)).optional(),
    env: z.record(z.string(), z.string().max(1024)).optional(),
    deploy: z.boolean().optional(),
  });

  app.post('/projects/from-template', async (req, reply) => {
    const b = FromTemplateBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    const tpl = getStackTemplate(b.data.templateId);
    if (!tpl) return reply.code(404).send({ error: 'template_not_found' });

    try {
      const { envContent, resolvedPorts } = renderTemplateEnv(tpl, {
        ports: b.data.ports,
        env: b.data.env,
      });

      // Validate that none of the selected host ports are already occupied by another container
      for (const rp of resolvedPorts) {
        const owners = await findPortOwners(deps.docker, rp.port, rp.proto);
        if (owners.length > 0) {
          return reply.code(409).send({
            error: 'port_conflict',
            key: rp.key,
            port: rp.port,
            proto: rp.proto,
            owners,
          });
        }
      }

      mkdirSync(stacksDir(), { recursive: true });
      const root = realpathSync(stacksDir());
      const dir = join(root, b.data.name);
      if (existsSync(dir)) return reply.code(409).send({ error: 'name_taken' });
      mkdirSync(dir);

      writeFileSync(join(dir, 'docker-compose.yml'), tpl.composeYaml, { mode: 0o644 });
      writeFileSync(join(dir, '.env'), envContent, { mode: 0o600 });

      const rec = syncDiscoveredProject(deps.db, stacksDir(), b.data.name, 'docker-compose.yml', null, clock());
      let runId: number | null = null;
      if (b.data.deploy !== false && deps.compose) {
        runId = await deployProject({ ...deps, config: { stacksDir: stacksDir() } }, req.user!, rec.name, {});
      }

      logAudit(
        deps.db,
        {
          userId: req.user!.id,
          action: 'project.create_template',
          target: `project:${rec.name}`,
          details: { templateId: tpl.id, ports: resolvedPorts },
        },
        clock,
      );

      return reply.code(201).send({ ok: true, id: rec.id, name: rec.name, templateId: tpl.id, runId });
    } catch (e) {
      return fsError(e, reply);
    }
  });

  app.get('/projects/:name', async (req, reply) => {
    const p = Name.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    if (!stacksDirExists(stacksDir())) return reply.code(404).send({ error: 'not_found' });
    const param = p.data.name;
    let record = findProjectByIdOrName(deps.db, param);
    const folder = record ? record.name : param;
    const s = summarizeProject(stacksDir(), folder);
    if (!s) return reply.code(404).send({ error: 'not_found' });
    if (!record) {
      record = syncDiscoveredProject(deps.db, stacksDir(), s.name, s.composeFile, s.composeProjectName ?? null, clock());
    } else if (s.composeProjectName && record.composeProjectName !== s.composeProjectName) {
      record = syncDiscoveredProject(deps.db, stacksDir(), s.name, s.composeFile, s.composeProjectName, clock());
    }
    let composeProjectName = record.composeProjectName;
    let services: { name: string; image: string | null; build: boolean }[] = [];
    let valid: boolean | null = null;
    let errors: string[] = [];
    if (s.composeFile && deps.compose) {
      try {
        const eff = await effectiveConfig(runner(deps), resolveProjectDir(stacksDir(), s.name), s.composeFile);
        services = eff.services;
        valid = true;
        if (eff.name && eff.name !== composeProjectName) {
          composeProjectName = eff.name;
          record = syncDiscoveredProject(deps.db, stacksDir(), s.name, s.composeFile, composeProjectName, clock());
        }
      } catch (e) {
        valid = false;
        errors = [(e as Error).message];
      }
    }
    const tree = scanTree(`${stacksDir()}/${s.name}`);
    const link = await linkage(deps, stacksDir(), s.name, s.mtime, { composeProjectName });
    return {
      ...s,
      id: record.id,
      displayName: record.displayName,
      path: record.path,
      composeProjectName,
      tree: tree.entries,
      truncated: tree.truncated,
      containers: { total: link.total, running: link.running, stopped: link.stopped },
      drift: link.drift,
      status: statusOf(link, !!s.composeFile),
      candidates: link.candidates,
      linkedContainers: link.containers,
      services,
      valid,
      errors,
    };
  });


  app.get('/projects/:name/files', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const q = PathQ.safeParse(req.query);
    if (!p.success || !q.success) return reply.code(400).send({ error: 'invalid_path' });
    try {
      const folder = folderOf(p.data.name);
      const res = readTextFile(stacksDir(), folder, q.data.path);
      if (/(^|\/)\.env($|\.)/i.test(q.data.path)) {
        logAudit(deps.db, { userId: req.user!.id, action: 'project.env_reveal', target: `project:${folder}`, details: { path: q.data.path } }, clock);
      }
      return res;
    } catch (e) {
      return fsError(e, reply);
    }
  });

  app.put('/projects/:name/files', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const q = PathQ.safeParse(req.query);
    const b = ContentBody.safeParse(req.body);
    if (!p.success || !q.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const folder = folderOf(p.data.name);
      const mtime = writeTextFile(stacksDir(), folder, q.data.path, b.data.content, { baseMtime: b.data.baseMtime });
      logAudit(deps.db, { userId: req.user!.id, action: 'project.file_save', target: `project:${folder}`, details: { path: q.data.path } }, clock);
      return { ok: true, mtime };
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const CreateBody = z.object({ path: z.string().min(1).max(1024), type: z.enum(['file', 'dir']) });
  app.post('/projects/:name/files', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = CreateBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const folder = folderOf(p.data.name);
      createEntry(stacksDir(), folder, b.data.path, b.data.type);
      logAudit(deps.db, { userId: req.user!.id, action: 'project.file_create', target: `project:${folder}`, details: { path: b.data.path, type: b.data.type } }, clock);
      return reply.code(201).send({ ok: true });
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const RenameBody = z.object({ from: z.string().min(1).max(1024), to: z.string().min(1).max(1024) });
  app.patch('/projects/:name/files', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = RenameBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const folder = folderOf(p.data.name);
      renameEntry(stacksDir(), folder, b.data.from, b.data.to);
      logAudit(deps.db, { userId: req.user!.id, action: 'project.file_rename', target: `project:${folder}`, details: { from: b.data.from, to: b.data.to } }, clock);
      return { ok: true };
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const DeleteQ = PathQ.extend({ confirm: z.string().max(120).optional() });
  app.delete('/projects/:name/files', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const q = DeleteQ.safeParse(req.query);
    if (!p.success || !q.success) return reply.code(400).send({ error: 'invalid_path' });
    try {
      const folder = folderOf(p.data.name);
      const r = deleteEntry(stacksDir(), folder, q.data.path, q.data.confirm);
      logAudit(deps.db, { userId: req.user!.id, action: 'project.file_delete', target: `project:${folder}`, details: { path: r.deleted } }, clock);
      return { ok: true };
    } catch (e) {
      return fsError(e, reply);
    }
  });

  // .env as text. The listing returns no values; revealing is recorded in the audit log.
  app.get('/projects/:name/env', async (req, reply) => {
    const p = Name.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    const folder = folderOf(p.data.name);
    const reveal = (req.query as { reveal?: string }).reveal === '1';
    try {
      resolveInProject(stacksDir(), folder, '.env');
    } catch (e) {
      if (reveal) return reply.code(404).send({ error: 'not_found', missing: true });
      return { missing: true, vars: [] };
    }
    try {
      const f = readTextFile(stacksDir(), folder, '.env');
      if (!reveal) return { missing: false, mtime: f.mtime, vars: listEnvVars(f.content) };
      logAudit(deps.db, { userId: req.user!.id, action: 'project.env_reveal', target: `project:${folder}` }, clock);
      return { missing: false, mtime: f.mtime, content: f.content, vars: parseEnvVars(f.content).map((v) => v.key) };
    } catch (e) {
      if (e instanceof FsNotFoundError) return reveal ? reply.code(404).send({ error: 'not_found', missing: true }) : { missing: true, vars: [] };
      return fsError(e, reply);
    }
  });

  app.put('/projects/:name/env', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = ContentBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const folder = folderOf(p.data.name);
      // Create when it does not exist (restrictive 0600 permission, atomic write).
      resolveProjectDir(stacksDir(), folder);
      let mtime: number;
      try {
        mtime = writeTextFile(stacksDir(), folder, '.env', b.data.content, { baseMtime: b.data.baseMtime, mode: 0o600 });
      } catch (e) {
        if (e instanceof FsNotFoundError) {
          const envAbs = join(resolveProjectDir(stacksDir(), folder), '.env');
          writeFileSync(envAbs, b.data.content, { flag: 'wx', mode: 0o600 });
          mtime = statSync(envAbs).mtimeMs;
        } else throw e;
      }
      logAudit(deps.db, { userId: req.user!.id, action: 'project.env_save', target: `project:${folder}` }, clock);
      return { ok: true, mtime };
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const ValidateBody = z.object({ content: z.string().max(512 * 1024).optional() });
  app.post('/projects/:name/validate', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = ValidateBody.safeParse(req.body ?? {});
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const folder = folderOf(p.data.name);
      const s = summarizeProject(stacksDir(), folder);
      if (!s?.composeFile) return reply.code(409).send({ error: s && s.ambiguousCompose.length ? 'ambiguous_compose' : 'no_compose' });
      const dir = resolveProjectDir(stacksDir(), folder);
      // With `content` the editor buffer is validated without writing the project (live).
      const v =
        b.data.content !== undefined
          ? await validateBuffer(runner(deps), dir, s.composeFile, b.data.content)
          : await validateCompose(runner(deps), dir, s.composeFile);
      // Live validation is not audited (noise); only the explicit file validation.
      if (b.data.content === undefined) {
        logAudit(deps.db, { userId: req.user!.id, action: v.ok ? 'project.validate_ok' : 'project.validate_failed', target: `project:${folder}` }, clock);
      }
      return v;
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const SaveItem = z.object({ path: z.string().min(1).max(1024), content: z.string().max(512 * 1024), baseMtime: z.number().optional() });
  const DeployBody = z.object({
    save: z.array(SaveItem).max(10).optional(),
    pull: z.boolean().optional(),
    recreate: z.boolean().optional(),
  });
  app.post('/projects/:name/deploy', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = DeployBody.safeParse(req.body ?? {});
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const folder = folderOf(p.data.name);
      resolveProjectDir(stacksDir(), folder);
      const runId = await deployProject({ ...deps, config: { stacksDir: stacksDir() } }, req.user!, folder, {
        save: b.data.save,
        pull: b.data.pull,
        recreate: b.data.recreate,
      });
      return reply.code(202).send({ runId });
    } catch (e) {
      return fsError(e, reply);
    }
  });

  app.post('/projects/:name/build', async (req, reply) => {
    const p = Name.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    try {
      const folder = folderOf(p.data.name);
      resolveProjectDir(stacksDir(), folder);
      const runId = await buildProject({ ...deps, config: { stacksDir: stacksDir() } }, req.user!, folder);
      return reply.code(202).send({ runId });
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const OpBody = z.object({ op: z.enum(['up', 'stop', 'start', 'restart', 'pull']) });
  app.post('/projects/:name/operation', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = OpBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const folder = folderOf(p.data.name);
      resolveProjectDir(stacksDir(), folder);
      const runId = await runProjectOperation({ ...deps, config: { stacksDir: stacksDir() } }, req.user!, folder, b.data.op);
      return reply.code(202).send({ runId });
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const DeleteQuery = z.object({ volumes: z.enum(['1', '0', 'true', 'false']).optional() });
  app.delete('/projects/:name', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const q = DeleteQuery.safeParse(req.query ?? {});
    if (!p.success || !q.success) return reply.code(400).send({ error: 'invalid_param' });
    try {
      const folder = folderOf(p.data.name);
      resolveProjectDir(stacksDir(), folder);
      const withVolumes = q.data.volumes === '1' || q.data.volumes === 'true';
      const result = await deleteProject(
        { ...deps, config: { stacksDir: stacksDir() } },
        req.user!,
        folder,
        { volumes: withVolumes },
      );
      deleteProjectRecord(deps.db, p.data.name);
      return reply.code(200).send(result);
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const RenameProjectBody = z
    .object({
      displayName: z.string().trim().min(1).max(128).optional(),
      newName: z.string().trim().min(1).max(128).optional(),
    })
    .refine((b) => (b.displayName && b.displayName.length > 0) || (b.newName && b.newName.length > 0), {
      message: 'invalid_body',
    });

  app.post('/projects/:name/rename', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = RenameProjectBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    if (!stacksDirExists(stacksDir())) return reply.code(404).send({ error: 'not_found' });
    const targetDisplayName = b.data.displayName ?? b.data.newName!;
    try {
      const result = await renameProjectVisual(
        { ...deps, config: { stacksDir: stacksDir() } },
        req.user!,
        p.data.name,
        targetDisplayName,
      );
      return reply.code(200).send(result);
    } catch (e) {
      if (e instanceof FsNotFoundError) return reply.code(404).send({ error: 'not_found' });
      if (e instanceof FsConflictError) return reply.code(409).send({ error: e.message || 'already_exists' });
      if (e instanceof FsInvalidError) return reply.code(400).send({ error: e.message || 'invalid_body' });
      return fsError(e, reply);
    }
  });

  const TechnicalRenamePreviewBody = z.object({
    newDirectoryName: z.string().trim().min(1).max(128),
  });
  app.post('/projects/:name/technical-rename/preview', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = TechnicalRenamePreviewBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      return await previewTechnicalRename(
        { ...deps, config: { stacksDir: stacksDir() } },
        p.data.name,
        b.data.newDirectoryName,
      );
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const RenameFolderBody = z
    .object({
      newFolderName: z.string().trim().min(1).max(128).optional(),
      newDirectoryName: z.string().trim().min(1).max(128).optional(),
    })
    .refine((v) => !!(v.newFolderName || v.newDirectoryName), { message: 'invalid_body' });

  app.post('/projects/:name/rename-folder', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = RenameFolderBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    const targetName = (b.data.newFolderName ?? b.data.newDirectoryName)!;
    try {
      const result = await executeTechnicalRename(
        { ...deps, config: { stacksDir: stacksDir() } },
        req.user!,
        p.data.name,
        targetName,
      );
      return reply.code(200).send(result);
    } catch (e) {
      return fsError(e, reply);
    }
  });

  const LogsQ = z.object({ service: z.string().max(100).optional(), tail: z.coerce.number().int().min(1).max(2000).optional() });
  app.get('/projects/:name/logs', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const q = LogsQ.safeParse(req.query);
    if (!p.success || !q.success) return reply.code(400).send({ error: 'invalid_path' });
    try {
      const folder = folderOf(p.data.name);
      const s = summarizeProject(stacksDir(), folder);
      if (!s?.composeFile) return reply.code(409).send({ error: 'no_compose' });
      const logs = await composeLogs(runner(deps), resolveProjectDir(stacksDir(), folder), s.composeFile, q.data.service ?? null, q.data.tail ?? 200);
      return { logs };
    } catch (e) {
      return fsError(e, reply);
    }
  });

  // ---- Universal Git / Webhook / Polling Auto-Deploy ----
  const RepoUrl = z
    .string()
    .trim()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), 'http(s)')
    .refine((u) => { const x = new URL(u); return !x.username && !x.password; }, 'sin credenciales en la URL');

  const SafeBranch = z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((b) => /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/.test(b) && !b.includes('..'), 'invalid_branch');

  const GitDeployBody = z.object({
    repoUrl: RepoUrl,
    branch: SafeBranch.optional(),
    strategy: z.enum(['git_compose', 'registry_image']).optional(),
    token: z.string().max(512).nullable().optional(),
    registryUser: z
      .string()
      .trim()
      .max(120)
      .refine((u) => !u || /^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,119}$/.test(u), 'invalid_registry_user')
      .nullable()
      .optional(),
    webhookEnabled: z.boolean().optional(),
    pollMode: z.enum(['off', 'watch', 'scheduled']).optional(),
    pollMinutes: z.number().int().min(1).max(60).nullable().optional(),
    pollHours: z.number().int().min(1).max(168).nullable().optional(),
    buildOnDeploy: z.boolean().optional(),
  });

  const FromGitBody = GitDeployBody.extend({
    name: z.string().trim().min(1).max(64),
    envContent: z.string().max(64 * 1024).optional(),
  });

  app.post('/projects/from-git', async (req, reply) => {
    const b = FromGitBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const res = await createProjectFromGit(
        { ...deps, config: { ...deps.config, stacksDir: stacksDir() } },
        b.data,
        req.user!,
      );
      logAudit(deps.db, { userId: req.user!.id, action: 'project.create_git', target: `project:${res.projectName}`, details: { repoUrl: b.data.repoUrl, branch: b.data.branch ?? 'main' } }, clock);
      return reply.code(201).send(res);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === 'invalid_project_name') return reply.code(400).send({ error: 'invalid_name' });
      if (msg === 'project_exists') return reply.code(409).send({ error: 'already_exists' });
      return reply.code(500).send({ error: msg || 'deploy_failed' });
    }
  });

  app.get('/projects/:name/git-deploy', async (req, reply) => {
    const p = Name.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    const folder = folderOf(p.data.name);
    let rec = findProjectByIdOrName(deps.db, p.data.name) ?? findProjectByIdOrName(deps.db, folder);
    if (!rec) {
      const s = summarizeProject(stacksDir(), folder);
      if (!s) return reply.code(404).send({ error: 'not_found' });
      rec = syncDiscoveredProject(deps.db, stacksDir(), s.name, s.composeFile, s.composeProjectName ?? null, clock());
    }
    const cfg = getDeployConfig(deps.db, deps.config.secretKey, rec.id);
    const runs = cfg ? listDeployRuns(deps.db, rec.id, 20) : [];
    const queued = listQueuedDeploys(rec.id)[0] ?? null;
    const s = getSettings(deps.db);
    return {
      projectId: rec.id,
      config: cfg ? toPublicDeployConfig(cfg) : null,
      runs,
      queued,
      publicUrl: deps.config.publicUrl ?? null,
      defaults: {
        watchMinutes: s.deployWatchMinutes ?? 2,
        autoHours: s.deployAutoHours ?? 6,
      },
    };
  });

  app.put('/projects/:name/git-deploy', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = GitDeployBody.safeParse(req.body);
    if (!p.success || !b.success) return reply.code(400).send({ error: 'invalid_body' });
    const folder = folderOf(p.data.name);
    let rec = findProjectByIdOrName(deps.db, p.data.name) ?? findProjectByIdOrName(deps.db, folder);
    if (!rec) {
      const s = summarizeProject(stacksDir(), folder);
      if (!s) return reply.code(404).send({ error: 'not_found' });
      rec = syncDiscoveredProject(deps.db, stacksDir(), s.name, s.composeFile, s.composeProjectName ?? null, clock());
    }
    const cfg = upsertDeployConfig(
      deps.db,
      deps.config.secretKey,
      { ...b.data, projectId: rec.id, projectName: rec.name },
      clock(),
    );
    logAudit(deps.db, { userId: req.user!.id, action: 'project.git_deploy_save', target: `project:${rec.name}`, details: { repoUrl: cfg.repoUrl, branch: cfg.branch, strategy: cfg.strategy, pollMode: cfg.pollMode, webhookEnabled: cfg.webhookEnabled } }, clock);
    return {
      projectId: rec.id,
      config: toPublicDeployConfig(cfg),
      runs: listDeployRuns(deps.db, rec.id, 20),
    };
  });

  app.post('/projects/:name/git-deploy/regenerate-secret', async (req, reply) => {
    const p = Name.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    const rec = findProjectByIdOrName(deps.db, p.data.name) ?? findProjectByIdOrName(deps.db, folderOf(p.data.name));
    if (!rec) return reply.code(404).send({ error: 'not_found' });
    const cfg = regenerateWebhookSecret(deps.db, deps.config.secretKey, rec.id, clock());
    if (!cfg) return reply.code(404).send({ error: 'deploy_not_configured' });
    logAudit(deps.db, { userId: req.user!.id, action: 'project.git_deploy_secret_rotate', target: `project:${rec.name}`, details: {} }, clock);
    return { config: toPublicDeployConfig(cfg) };
  });

  app.post('/projects/:name/git-deploy/run', async (req, reply) => {
    const p = Name.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    const rec = findProjectByIdOrName(deps.db, p.data.name) ?? findProjectByIdOrName(deps.db, folderOf(p.data.name));
    if (!rec) return reply.code(404).send({ error: 'not_found' });
    const q = (req.query ?? {}) as { async?: string };
    const body = (req.body ?? {}) as { async?: boolean };
    const isAsync = body.async === true || q.async === '1' || q.async === 'true';

    if (isAsync) {
      const cfg = getDeployConfig(deps.db, deps.config.secretKey, rec.id);
      if (!cfg) return reply.code(404).send({ error: 'deploy_not_configured' });
      void runProjectAutoDeploy(
        { ...deps, config: { ...deps.config, stacksDir: stacksDir() } },
        rec.id,
        { trigger: 'manual', by: req.user!.username, userId: req.user!.id },
      ).catch(() => undefined);
      return reply.code(202).send({ status: 'queued', started: true });
    }

    try {
      const res = await runProjectAutoDeploy(
        { ...deps, config: { ...deps.config, stacksDir: stacksDir() } },
        rec.id,
        { trigger: 'manual', by: req.user!.username, userId: req.user!.id },
      );
      return reply.code(res.status === 'failed' ? 500 : 200).send(res);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === 'deploy_not_configured') return reply.code(404).send({ error: msg });
      return reply.code(500).send({ error: msg });
    }
  });

  app.delete('/projects/:name/git-deploy/queue', async (req, reply) => {
    const p = Name.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    const rec = findProjectByIdOrName(deps.db, p.data.name) ?? findProjectByIdOrName(deps.db, folderOf(p.data.name));
    if (!rec) return reply.code(404).send({ error: 'not_found' });
    const cancelled = cancelQueuedDeploy(rec.id);
    if (cancelled) {
      logAudit(deps.db, { userId: req.user!.id, action: 'project.git_deploy_queue_cancel', target: `project:${rec.name}`, details: {} }, clock);
    }
    return { ok: true, cancelled };
  });

  const RollbackDeployBody = z.object({
    commitSha: z.string().trim().regex(COMMIT_SHA_RE),
  });

  app.post('/projects/:name/git-deploy/rollback', async (req, reply) => {
    const p = Name.safeParse(req.params);
    const b = RollbackDeployBody.safeParse(req.body);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    if (!b.success) return reply.code(400).send({ error: 'invalid_commit_sha' });
    const rec = findProjectByIdOrName(deps.db, p.data.name) ?? findProjectByIdOrName(deps.db, folderOf(p.data.name));
    if (!rec) return reply.code(404).send({ error: 'not_found' });
    try {
      const res = await rollbackProjectDeploy(
        { ...deps, config: { ...deps.config, stacksDir: stacksDir() } },
        rec.id,
        b.data.commitSha,
        req.user!,
      );
      logAudit(
        deps.db,
        {
          userId: req.user!.id,
          action: 'project.git_deploy_rollback',
          target: `project:${rec.name}`,
          details: { commitSha: b.data.commitSha, status: res.status },
        },
        clock,
      );
      return reply.code(res.status === 'failed' ? 500 : 200).send(res);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === 'deploy_not_configured') return reply.code(404).send({ error: msg });
      if (msg === 'invalid_commit_sha') return reply.code(400).send({ error: msg });
      if (msg === 'busy') return reply.code(409).send({ error: msg });
      return reply.code(500).send({ error: msg });
    }
  });

  app.delete('/projects/:name/git-deploy', async (req, reply) => {
    const p = Name.safeParse(req.params);
    if (!p.success) return reply.code(404).send({ error: 'not_found' });
    const rec = findProjectByIdOrName(deps.db, p.data.name) ?? findProjectByIdOrName(deps.db, folderOf(p.data.name));
    if (!rec) return reply.code(404).send({ error: 'not_found' });
    deleteDeployConfig(deps.db, rec.id);
    logAudit(deps.db, { userId: req.user!.id, action: 'project.git_deploy_delete', target: `project:${rec.name}`, details: {} }, clock);
    return { ok: true };
  });
}

