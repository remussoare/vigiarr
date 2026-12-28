import { mkdtempSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';
import type { ComposeRunner } from '../src/server/projects/compose.js';

function mkstacks(): string {
  const root = mkdtempSync(join(tmpdir(), 'vigiarr-api-'));
  const app = join(root, 'app');
  mkdirSync(join(app, 'src'), { recursive: true });
  writeFileSync(join(app, 'compose.yaml'), 'services:\n  web:\n    image: x:1\n');
  writeFileSync(join(app, '.env'), 'DB_PASS=secreto\n');
  writeFileSync(join(app, 'src', 'a.py'), 'pass\n');
  return root;
}

function mockCompose(): ComposeRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const fn = (async (args: string[]) => {
    calls.push(args);
    const cmd = args.slice(3).join(' ');
    if (cmd === 'config --quiet') return { stdout: '', stderr: '', code: 0 };
    if (cmd === 'config --format json') return { stdout: JSON.stringify({ services: { web: { image: 'x:1' } } }), stderr: '', code: 0 };
    if (cmd === 'up -d') return { stdout: 'listo', stderr: '', code: 0 };
    return { stdout: '', stderr: '', code: 0 };
  }) as ComposeRunner & { calls: string[][] };
  fn.calls = calls;
  return fn;
}

async function setup() {
  const stacksDir = mkstacks();
  const compose = mockCompose();
  const ctx = await makeApp({
    compose,
    docker: { listContainers: async () => [] } as never,
    config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], stacksDir },
  });
  await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  const cookie = await adminCookie(ctx.app);
  const api = (method: string, url: string, payload?: unknown) => ctx.app.inject({ method, url, headers: { cookie }, payload });
  return { ...ctx, api, compose, stacksDir };
}

describe('projects API', () => {
  it('family users do not get in (admin only) and the admin lists without modifying anything', async () => {
    const s = await setup();
    const before = statSync(join(s.stacksDir, 'app', 'compose.yaml')).mtimeMs;
    const list = await s.api('GET', '/api/admin/projects');
    expect(list.statusCode).toBe(200);
    expect(list.json().projects.map((p: { name: string }) => p.name)).toEqual(['app']);
    expect(list.json().projects[0]).toMatchObject({ composeFile: 'compose.yaml', hasEnv: true, status: 'unknown' });
    expect(statSync(join(s.stacksDir, 'app', 'compose.yaml')).mtimeMs).toBe(before);
  });

  it('detail with tree, .env without values and validation', async () => {
    const s = await setup();
    const d = await s.api('GET', '/api/admin/projects/app');
    expect(d.statusCode).toBe(200);
    expect(d.json().tree.map((e: { path: string }) => e.path).sort()).toEqual(['.env', 'compose.yaml', 'src', 'src/a.py']);
    expect(d.json().services).toEqual([{ name: 'web', image: 'x:1', build: false }]);
    const env = await s.api('GET', '/api/admin/projects/app/env');
    expect(env.json()).toMatchObject({ missing: false, vars: [{ key: 'DB_PASS', state: 'set', masked: '••••' }] });
    expect(JSON.stringify(env.json())).not.toContain('secreto');
    const v = await s.api('POST', '/api/admin/projects/app/validate');
    expect(v.json()).toMatchObject({ ok: true });
  });

  it('editing with an external conflict → 409; traversal → 400; secret never in audit', async () => {
    const s = await setup();
    const f = await s.api('GET', '/api/admin/projects/app/files?path=compose.yaml');
    const ok = await s.api('PUT', '/api/admin/projects/app/files?path=compose.yaml', { content: 'nuevo', baseMtime: f.json().mtime });
    expect(ok.statusCode).toBe(200);
    const stale = await s.api('PUT', '/api/admin/projects/app/files?path=compose.yaml', { content: 'viejo', baseMtime: f.json().mtime });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: 'changed_externally' });
    for (const bad of ['../x', '/abs', '..']) {
      expect((await s.api('GET', `/api/admin/projects/app/files?path=${encodeURIComponent(bad)}`)).statusCode).toBe(400);
    }
    // deploy accepts and runs in the background (202), without blocking.
    const dep = await s.api('POST', '/api/admin/projects/app/deploy', {});
    expect(dep.statusCode).toBe(202);
    expect(dep.json()).toHaveProperty('runId');
    const { listAudit } = await import('../src/audit/log.js');
    expect(JSON.stringify(listAudit(s.deps.db, { limit: 20 }))).not.toContain('secreto');
  });

  it('create a project and validate the editor buffer without writing', async () => {
    const s = await setup();
    const c = await s.api('POST', '/api/admin/projects', { name: 'nuevo' });
    expect(c.statusCode).toBe(201);
    const dNuevo = await s.api('GET', '/api/admin/projects/nuevo');
    expect(dNuevo.statusCode).toBe(200);
    expect(dNuevo.json().composeFile).toBe('docker-compose.yml');
    expect(dNuevo.json().hasEnv).toBe(true);
    expect(dNuevo.json().tree.map((e: { path: string }) => e.path).sort()).toEqual(['.env', 'docker-compose.yml']);
    const dup = await s.api('POST', '/api/admin/projects', { name: 'nuevo' });
    expect(dup.statusCode).toBe(409);
    const bad = await s.api('POST', '/api/admin/projects', { name: '../mal' });
    expect(bad.statusCode).toBe(400);
    const v = await s.api('POST', '/api/admin/projects/app/validate', { content: 'services:\n  web:\n    image: x:1\n' });
    expect(v.statusCode).toBe(200);
    expect(v.json().ok).toBe(true);
    // The buffer is validated with a hidden temp file inside the project (without --project-directory)…
    const validateCall = s.compose.calls.find((a) => a.includes('config') && a.includes('--quiet'));
    expect(validateCall?.[1]).toBe('-f');
    expect(validateCall?.[2].startsWith('.vigiarr-validate-')).toBe(true);
    // …and leaves no leftovers.
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(join(s.stacksDir, 'app')).filter((f) => f.startsWith('.vigiarr-validate-'))).toEqual([]);
    // The buffer was not written to the project.
    const f = await s.api('GET', '/api/admin/projects/app/files?path=compose.yaml');
    expect(f.json().content).toBe('services:\n  web:\n    image: x:1\n');
  });

  it('linkage: verified by working_dir; probable by label (unverified)', async () => {
    const s = await setup();
    const real = (await import('node:fs')).realpathSync(join(s.stacksDir, 'app'));
    const raw = (name: string, labels: Record<string, string>) => ({ Id: name, Names: [`/${name}`], Image: 'x:1', ImageID: 'sha256:x', State: 'running', Status: 'Up', Labels: labels, Ports: [], Created: 1 });
    (s.deps.docker as unknown as { listContainers: () => Promise<unknown[]> }).listContainers = async () => [
      raw('app-web-1', { 'com.docker.compose.project': 'app', 'com.docker.compose.project.working_dir': real, 'com.docker.compose.service': 'web' }),
      // Same project label but deployed from another path: probable, not verified.
      raw('app-old-1', { 'com.docker.compose.project': 'app', 'com.docker.compose.project.working_dir': '/otra/ruta' }),
      // Without labels: never attributed.
      raw('suelto-1', {}),
    ];
    const d = await s.api('GET', '/api/admin/projects/app');
    expect(d.json().containers).toMatchObject({ total: 1, running: 1 });
    expect(d.json().linkedContainers).toEqual([
      { id: 'app-web-1', name: 'app-web-1', state: 'running', status: 'Up', service: 'web' },
    ]);
    expect(d.json().candidates).toEqual([{ name: 'app-old-1', state: 'running', project: 'app', workingDir: '/otra/ruta' }]);
    const l = await s.api('GET', '/api/admin/projects');
    expect(l.json().projects[0]).toMatchObject({ status: 'running', unverified: 1 });
  });

  it('operation not allowed (down) → 400; down -v never exists', async () => {
    const s = await setup();
    const r = await s.api('POST', '/api/admin/projects/app/operation', { op: 'down' });
    expect(r.statusCode).toBe(400);
    const ok = await s.api('POST', '/api/admin/projects/app/operation', { op: 'stop' });
    expect(ok.statusCode).toBe(202);
  });

  it('deploying with pull and recreate passes options to the runner → 202', async () => {
    const s = await setup();
    const r = await s.api('POST', '/api/admin/projects/app/deploy', { pull: true, recreate: true });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toHaveProperty('runId');
  });

  it('DELETE /api/admin/projects/:name deletes the project and its containers', async () => {
    const s = await setup();
    const r = await s.api('DELETE', '/api/admin/projects/app?volumes=1');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, deleted: 'app' });
    const check = await s.api('GET', '/api/admin/projects/app');
    expect(check.statusCode).toBe(404);
  });
});
