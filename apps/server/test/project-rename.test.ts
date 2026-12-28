import { mkdtempSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { adminCookie, loginCookie, ADMIN_PASS, FAMILY_PASS } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';
import type { ComposeRunner } from '../src/server/projects/compose.js';
import { openDb } from '../src/db/index.js';
import { syncDiscoveredProject } from '../src/server/projects/store.js';
import { linkage } from '../src/server/projects/linkage.js';

function mkstacks(): string {
  const root = mkdtempSync(join(tmpdir(), 'vigiarr-rename-'));
  const app = join(root, 'app');
  mkdirSync(join(app, 'src'), { recursive: true });
  writeFileSync(join(app, 'compose.yaml'), 'name: app-compose\nservices:\n  web:\n    image: x:1\n');
  writeFileSync(join(app, '.env'), 'A=1\n');
  return root;
}

function mockCompose(): ComposeRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const fn = (async (args: string[]) => {
    calls.push(args);
    return { stdout: '', stderr: '', code: 0 };
  }) as ComposeRunner & { calls: string[][] };
  fn.calls = calls;
  return fn;
}

async function setup(containers: any[] = []) {
  const stacksDir = mkstacks();
  const compose = mockCompose();
  const ctx = await makeApp({
    compose,
    docker: { listContainers: async () => containers } as never,
    config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], stacksDir },
  });
  await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
  const cookie = await adminCookie(ctx.app);
  const familyCookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);
  const api = (method: string, url: string, payload?: unknown) => ctx.app.inject({ method, url, headers: { cookie }, payload });
  const familyApi = (method: string, url: string, payload?: unknown) => ctx.app.inject({ method, url, headers: { cookie: familyCookie }, payload });
  return { ...ctx, api, familyApi, compose, stacksDir };
}

describe('10 mandatory tests for identity separation and renaming', () => {
  // 1. Visually renaming a project keeps its ID and its relations.
  it('1. visually renaming a project keeps its ID and its relations', async () => {
    const s = await setup();
    const getRes1 = await s.api('GET', '/api/admin/projects/app');
    expect(getRes1.statusCode).toBe(200);
    const initial = getRes1.json();
    expect(initial.id).toBeDefined();

    const renameRes = await s.api('POST', '/api/admin/projects/app/rename', { displayName: 'Mi Gran Aplicación' });
    expect(renameRes.statusCode).toBe(200);
    const renamed = renameRes.json();
    expect(renamed.id).toBe(initial.id);
    expect(renamed.displayName).toBe('Mi Gran Aplicación');

    // Querying by ID keeps relations and returns the new displayName
    const getRes2 = await s.api('GET', `/api/admin/projects/${initial.id}`);
    expect(getRes2.statusCode).toBe(200);
    expect(getRes2.json().id).toBe(initial.id);
    expect(getRes2.json().displayName).toBe('Mi Gran Aplicación');
    expect(getRes2.json().name).toBe('app');
  });

  // 2. The visual rename does not run Docker commands.
  it('2. the visual rename does not run Docker or Compose commands', async () => {
    const s = await setup();
    const prevCalls = s.compose.calls.length;
    const res = await s.api('POST', '/api/admin/projects/app/rename', { displayName: 'Nuevo Nombre Visual' });
    expect(res.statusCode).toBe(200);
    expect(s.compose.calls.length).toBe(prevCalls);
  });

  // 3. Containers keep working after changing display_name (even while running).
  it('3. containers keep working after changing display_name (even if they were running)', async () => {
    const s = await setup();
    const runningContainer = {
      Id: 'rrr222',
      Names: ['/app-web-1'],
      State: 'running',
      Status: 'Up 2 hours',
      Labels: {
        'com.docker.compose.project': 'app-compose',
        'com.docker.compose.project.working_dir': join(s.stacksDir, 'app'),
      },
    };
    (s.deps.docker as any).listContainers = async () => [runningContainer];

    // Now the visual rename does NOT fail with 409 project_running, it succeeds
    const res = await s.api('POST', '/api/admin/projects/app/rename', { displayName: 'App En Marcha' });
    expect(res.statusCode).toBe(200);
    expect(res.json().displayName).toBe('App En Marcha');

    // Check that the folder on disk was not moved
    expect(existsSync(join(s.stacksDir, 'app'))).toBe(true);

    // The containers are still reported as running
    const detail = await s.api('GET', '/api/admin/projects/app');
    expect(detail.json().containers.running).toBe(1);
    expect(detail.json().status).toBe('running');
  });

  // 4. Restarting Vigiarr keeps the visible name.
  it('4. restarting Vigiarr keeps the visible name (persisted in the DB)', async () => {
    const s = await setup();
    await s.api('POST', '/api/admin/projects/app/rename', { displayName: 'Nombre Persistido' });

    // We simulate a restart by creating a new app that shares the same database
    const ctx2 = await makeApp({
      db: s.deps.db,
      compose: s.compose,
      docker: s.deps.docker,
      config: s.deps.config,
    });
    await createUser(ctx2.deps.db, { username: 'admin2', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(ctx2.app, 'admin2', ADMIN_PASS);
    const res = await ctx2.app.inject({ method: 'GET', url: '/api/admin/projects/app', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().displayName).toBe('Nombre Persistido');

  });

  // 5. Two projects with identical visible names are not confused if their identities differ.
  it('5. two projects with identical visible names are not confused if their identities differ', async () => {
    const s = await setup();
    // Create a second project on disk
    mkdirSync(join(s.stacksDir, 'app2'), { recursive: true });
    writeFileSync(join(s.stacksDir, 'app2', 'compose.yaml'), 'name: app2-compose\nservices:\n  w:\n    image: x\n');

    const res1 = await s.api('POST', '/api/admin/projects/app/rename', { displayName: 'Mismo Nombre Visible' });
    const res2 = await s.api('POST', '/api/admin/projects/app2/rename', { displayName: 'Mismo Nombre Visible' });
    expect(res1.statusCode).toBe(200);
    expect(res2.statusCode).toBe(200);

    const id1 = res1.json().id;
    const id2 = res2.json().id;
    expect(id1).not.toBe(id2);

    const p1 = await s.api('GET', `/api/admin/projects/${id1}`);
    const p2 = await s.api('GET', `/api/admin/projects/${id2}`);
    expect(p1.json().name).toBe('app');
    expect(p2.json().name).toBe('app2');
    expect(p1.json().id).toBe(id1);
    expect(p2.json().id).toBe(id2);
  });

  // 6. A rename does not cause wrong associations or duplicates.
  it('6. a rename does not cause wrong associations or duplicates', async () => {
    const s = await setup();
    await s.api('POST', '/api/admin/projects/app/rename', { displayName: 'Nuevo Nombre' });

    const listRes = await s.api('GET', '/api/admin/projects');
    expect(listRes.statusCode).toBe(200);
    const projects = listRes.json().projects;
    const matching = projects.filter((p: any) => p.name === 'app' || p.displayName === 'Nuevo Nombre');
    expect(matching.length).toBe(1);
    expect(matching[0].name).toBe('app');
    expect(matching[0].displayName).toBe('Nuevo Nombre');
  });

  // 7. Resources with mismatched labels or paths are flagged for review, without modifying them.
  it('7. resources with mismatched labels or paths are flagged for review, without modifying them', async () => {
    const s = await setup();
    const containerDiscrepante = {
      Id: 'disc-999',
      Names: ['/app-discrepante'],
      State: 'running',
      Status: 'Up 1 hour',
      Labels: {
        'com.docker.compose.project': 'app-compose',
        'com.docker.compose.project.working_dir': '/otra/carpeta/que/ya/no/existe',
      },
    };
    (s.deps.docker as any).listContainers = async () => [containerDiscrepante];

    const detail = await s.api('GET', '/api/admin/projects/app');
    expect(detail.statusCode).toBe(200);
    expect(detail.json().containers.running).toBe(0);
    expect(detail.json().candidates.length).toBe(1);
    expect(detail.json().candidates[0].name).toBe('app-discrepante');
    expect(detail.json().candidates[0].workingDir).toBe('/otra/carpeta/que/ya/no/existe');
  });

  // 8. Technical name changes detect conflicts before acting.
  it('8. technical name changes detect conflicts before acting', async () => {
    const s = await setup();
    mkdirSync(join(s.stacksDir, 'ya-existe'));
    const previewRes = await s.api('POST', '/api/admin/projects/app/technical-rename/preview', { newDirectoryName: 'ya-existe' });
    expect(previewRes.statusCode).toBe(409);
    expect(previewRes.json().error).toBe('already_exists');
  });

  // 9. Existing projects are still recognised after the migration.
  it('9. existing projects in stacks are recognised and synchronised after the migration', async () => {
    const s = await setup();
    const list = await s.api('GET', '/api/admin/projects');
    expect(list.statusCode).toBe(200);
    const p = list.json().projects.find((x: any) => x.name === 'app');
    expect(p).toBeDefined();
    expect(p.id).toBeDefined();
    expect(p.displayName).toBe('app');
  });

  // 10. Update failures do not leave partially modified associations.
  it('10. validation failures when renaming do not leave partially modified associations', async () => {
    const s = await setup();
    const initialDetail = (await s.api('GET', '/api/admin/projects/app')).json();

    // Try a rename with an invalid name (empty or only spaces)
    const badRes = await s.api('POST', '/api/admin/projects/app/rename', { displayName: '   ' });
    expect(badRes.statusCode).toBe(400);

    const postDetail = (await s.api('GET', '/api/admin/projects/app')).json();
    expect(postDetail.displayName).toBe(initialDetail.displayName);
    expect(postDetail.id).toBe(initialDetail.id);
  });

  // 11. Sync stores the full project path and subpaths resolve by UUID
  it('11. sync stores the full project path and subpaths resolve by UUID', async () => {
    const s = await setup();
    const detail = (await s.api('GET', '/api/admin/projects/app')).json();
    expect(detail.path).toBe(join(s.stacksDir, 'app'));

    // Access to a subpath using the UUID instead of the folder name
    const fileRes = await s.api('GET', `/api/admin/projects/${detail.id}/files?path=compose.yaml`);
    expect(fileRes.statusCode).toBe(200);
    expect(fileRes.json().content).toContain('app-compose');
  });

  // 12. previewTechnicalRename validates safe names and an existing origin
  it('12. previewTechnicalRename validates safe names and an existing origin', async () => {
    const s = await setup();
    // Path traversal or invalid name is rejected
    const traversalRes = await s.api('POST', '/api/admin/projects/app/technical-rename/preview', { newDirectoryName: '../../fuera' });
    expect(traversalRes.statusCode).toBe(400);

    // Nonexistent origin returns 404
    const notFoundRes = await s.api('POST', '/api/admin/projects/no-existe/technical-rename/preview', { newDirectoryName: 'nuevo-valido' });
    expect(notFoundRes.statusCode).toBe(404);
  });
});
