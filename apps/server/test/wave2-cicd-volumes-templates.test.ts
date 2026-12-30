import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeApp } from './helpers.js';
import { ADMIN_PASS, adminCookie } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { createTar, parseTar } from '../src/server/docker/tar-mini.js';
import {
  listVolumeDir,
  readVolumeFile,
  VolumeFileError,
  writeVolumeFile,
} from '../src/server/docker/volume-files.js';
import { extractProxyUrls, toContainerView } from '../src/server/docker/model.js';
import { setMeta } from '../src/server/docker/meta.js';
import {
  pollProjectDeploysOnce,
  rollbackProjectDeploy,
  runProjectAutoDeploy,
  type GitPort,
} from '../src/server/projects/git-deploy.js';
import type { ComposeRunner } from '../src/server/projects/compose.js';
import { STACK_TEMPLATES } from '../src/server/projects/templates.js';
import { getDeployConfig, listDeployRuns } from '../src/server/projects/deploy-store.js';
import { findProjectByIdOrName } from '../src/server/projects/store.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('Wave 2: CI/CD 2.0 (rollback, healthcheck gate, async 202, OCI polling, folder rename)', () => {
  it('supports rollbackProjectDeploy, preserves .env, supports async 202, and runs healthcheck gate auto-rollback', async () => {
    const stacksDir = mkdtempSync(join(tmpdir(), 'vigiarr-w2-cicd-'));
    temps.push(stacksDir);
    const appDir = join(stacksDir, 'demoapp');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, 'compose.yaml'), 'services:\n  web:\n    image: nginx:alpine\n');
    writeFileSync(join(appDir, '.env'), 'API_SECRET=stay-safe\n');

    const shaV1 = '1111111111111111111111111111111111111111';
    const shaV2 = '2222222222222222222222222222222222222222';
    const shaBad = '3333333333333333333333333333333333333333';
    let remoteSha = shaV1;
    const checkedOut: string[] = [];

    const fakeGit: GitPort = {
      async lsRemoteHead() {
        return remoteSha;
      },
      async syncRepo(dir) {
        writeFileSync(join(dir, 'compose.yaml'), `services:\n  web:\n    image: nginx:alpine # ${remoteSha}\n`);
        return { commitSha: remoteSha, commitMessage: `deploy ${remoteSha.slice(0, 7)}`, log: `synced ${remoteSha}` };
      },
      async checkoutCommit(dir, sha) {
        checkedOut.push(sha);
        // Simulate git touching .env (should be safely restored by checkoutCommitSafe)
        writeFileSync(join(dir, '.env'), 'OVERWRITTEN=bad\n');
        writeFileSync(join(dir, 'compose.yaml'), `services:\n  web:\n    image: nginx:alpine # ${sha}\n`);
        return { commitSha: sha, commitMessage: `commit ${sha.slice(0, 7)}`, log: `checked out ${sha}` };
      },
    };

    const composeCalls: string[][] = [];
    const fakeCompose: ComposeRunner = async (args) => {
      composeCalls.push(args);
      if (args.includes('--format') && args.includes('json')) {
        return {
          code: 0,
          stdout: JSON.stringify({ name: 'my-vault', services: { vaultwarden: { image: 'vaultwarden/server:latest' } } }),
          stderr: '',
        };
      }
      return { code: 0, stdout: 'ok', stderr: '' };
    };

    const docker = new FakeDocker([
      {
        id: 'web-1',
        name: 'demoapp-web-1',
        image: 'nginx:alpine',
        state: 'running',
        labels: { 'com.docker.compose.project': 'demoapp' },
      },
    ]);

    let nowMs = 1_700_000_000_000;
    const { app, deps } = await makeApp({
      config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], stacksDir },
      docker,
      git: fakeGit,
      compose: fakeCompose,
      clock: () => nowMs,
      deployPolling: false,
    });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    // Configure git-deploy
    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/projects/demoapp/git-deploy',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        repoUrl: 'https://git.example.com/user/demoapp.git',
        branch: 'main',
        strategy: 'git_compose',
        buildOnDeploy: true,
      }),
    });
    expect(putRes.statusCode).toBe(200);

    // Deploy v1 synchronously
    const runV1 = await app.inject({
      method: 'POST',
      url: '/api/admin/projects/demoapp/git-deploy/run',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(runV1.statusCode).toBe(200);
    expect(runV1.json()).toMatchObject({ status: 'passed', commitSha: shaV1 });

    // Deploy v2 asynchronously -> 202 Accepted immediately
    remoteSha = shaV2;
    nowMs += 10_000;
    const runV2Async = await app.inject({
      method: 'POST',
      url: '/api/admin/projects/demoapp/git-deploy/run',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ async: true }),
    });
    expect(runV2Async.statusCode).toBe(202);
    expect(runV2Async.json()).toEqual({ status: 'queued', started: true });

    // Wait briefly for background deploy to settle
    await new Promise((r) => setTimeout(r, 50));
    expect(getDeployConfig(deps.db, deps.config.secretKey, 'demoapp')?.lastCommit).toBe(shaV2);

    // Rollback to v1 via API route -> preserves .env and updates lastCommit
    nowMs += 10_000;
    const rbRes = await app.inject({
      method: 'POST',
      url: '/api/admin/projects/demoapp/git-deploy/rollback',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ commitSha: shaV1 }),
    });
    expect(rbRes.statusCode).toBe(200);
    expect(rbRes.json()).toMatchObject({ status: 'passed', commitSha: shaV1 });
    expect(checkedOut).toContain(shaV1);
    expect(readFileSync(join(appDir, '.env'), 'utf8')).toBe('API_SECRET=stay-safe\n');
    expect(getDeployConfig(deps.db, deps.config.secretKey, 'demoapp')?.lastCommit).toBe(shaV1);

    // Reject invalid commit SHA
    const badRb = await app.inject({
      method: 'POST',
      url: '/api/admin/projects/demoapp/git-deploy/rollback',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ commitSha: 'not-a-sha;rm -rf' }),
    });
    expect(badRb.statusCode).toBe(400);

    // Healthcheck Gate: deploy shaBad while container crashes with ExitCode 1 -> auto-reverts to shaV1
    remoteSha = shaBad;
    docker.containers.get('web-1')!.state = 'exited';
    docker.containers.get('web-1')!.exitCode = 1;
    nowMs += 10_000;
    const badDeploy = await runProjectAutoDeploy(
      { ...deps, config: { ...deps.config, stacksDir }, git: fakeGit, compose: fakeCompose, docker, clock: () => nowMs },
      'demoapp',
      { trigger: 'manual', by: 'admin' },
    );
    expect(badDeploy.status).toBe('failed');
    expect(badDeploy.error).toContain(shaV1.slice(0, 7));
    expect(checkedOut[checkedOut.length - 1]).toBe(shaV1);
    expect(getDeployConfig(deps.db, deps.config.secretKey, 'demoapp')?.lastCommit).toBe(shaV1);

    // Verify rollbackProjectDeploy directly also works
    docker.containers.get('web-1')!.state = 'running';
    docker.containers.get('web-1')!.exitCode = 0;
    const directRb = await rollbackProjectDeploy(
      { ...deps, config: { ...deps.config, stacksDir }, git: fakeGit, compose: fakeCompose, docker, clock: () => nowMs + 5000 },
      'demoapp',
      shaV2,
      { id: 1, username: 'admin' },
    );
    expect(directRb.status).toBe('passed');
    expect(listDeployRuns(deps.db, getDeployConfig(deps.db, deps.config.secretKey, 'demoapp')!.projectId).length).toBeGreaterThanOrEqual(4);

    await app.close();
  });

  it('polls registry_image strategy projects and auto-deploys when a newer OCI digest is available', async () => {
    const stacksDir = mkdtempSync(join(tmpdir(), 'vigiarr-w2-oci-'));
    temps.push(stacksDir);
    const appDir = join(stacksDir, 'ocistack');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, 'compose.yaml'), 'services:\n  app:\n    image: ghcr.io/acme/app:latest\n');

    const localConfigDigest = 'sha256:' + 'a'.repeat(64);
    const remoteConfigDigest = 'sha256:' + 'b'.repeat(64);
    const docker = new FakeDocker([
      {
        id: 'oci-1',
        name: 'ocistack-app-1',
        image: 'ghcr.io/acme/app:latest',
        imageId: localConfigDigest,
        state: 'running',
        labels: { 'com.docker.compose.project': 'ocistack' },
      },
    ]);

    const composeCalls: string[][] = [];
    const fakeCompose: ComposeRunner = async (args) => {
      composeCalls.push(args);
      return { code: 0, stdout: 'pulled & up', stderr: '' };
    };

    const registryFetch: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('/token')) {
        return new Response(JSON.stringify({ token: 'tok' }), { status: 200 });
      }
      if (u.includes('/manifests/')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 2,
            mediaType: 'application/vnd.docker.distribution.manifest.v2+json',
            config: { digest: remoteConfigDigest },
          }),
          { status: 200, headers: { 'content-type': 'application/vnd.docker.distribution.manifest.v2+json' } },
        );
      }
      if (u.includes('/blobs/')) {
        return new Response(JSON.stringify({ created: '2026-01-01T00:00:00Z', config: { Labels: {} } }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    let nowMs = 1_700_000_000_000;
    const { app, deps } = await makeApp({
      config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], stacksDir },
      docker,
      compose: fakeCompose,
      clock: () => nowMs,
      deployPolling: false,
    });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/projects/ocistack/git-deploy',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        repoUrl: 'https://ghcr.io/acme/app',
        branch: 'main',
        strategy: 'registry_image',
        pollMode: 'watch',
        pollMinutes: 1,
      }),
    });
    expect(putRes.statusCode).toBe(200);

    const triggered = await pollProjectDeploysOnce({
      ...deps,
      config: { ...deps.config, stacksDir },
      docker,
      compose: fakeCompose,
      registryFetch,
      clock: () => nowMs + 120_000,
    });
    expect(triggered).toBe(1);
    expect(composeCalls.some((c) => c.includes('pull'))).toBe(true);
    expect(composeCalls.some((c) => c.includes('up'))).toBe(true);

    await app.close();
  });

  it('performs full technical folder rename via POST /api/admin/projects/:name/rename-folder', async () => {
    const stacksDir = mkdtempSync(join(tmpdir(), 'vigiarr-w2-rename-'));
    temps.push(stacksDir);
    const oldDir = join(stacksDir, 'oldstack');
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(join(oldDir, 'compose.yaml'), 'services:\n  app:\n    image: nginx:alpine\n');

    const composeCalls: string[][] = [];
    const fakeCompose: ComposeRunner = async (args) => {
      composeCalls.push(args);
      if (args.includes('--format') && args.includes('json')) {
        return {
          code: 0,
          stdout: JSON.stringify({ name: 'my-vault', services: { vaultwarden: { image: 'vaultwarden/server:latest' } } }),
          stderr: '',
        };
      }
      return { code: 0, stdout: 'ok', stderr: '' };
    };

    const docker = new FakeDocker([
      {
        id: 'rn-1',
        name: 'oldstack-app-1',
        image: 'nginx:alpine',
        state: 'running',
        labels: {
          'com.docker.compose.project': 'oldstack',
          'com.docker.compose.project.working_dir': oldDir,
        },
      },
    ]);

    const { app, deps } = await makeApp({
      config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], stacksDir },
      docker,
      compose: fakeCompose,
      deployPolling: false,
    });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    // Configure git deploy so we verify project_deploys.projectName also updates
    await app.inject({
      method: 'PUT',
      url: '/api/admin/projects/oldstack/git-deploy',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ repoUrl: 'https://git.example.com/u/oldstack.git', branch: 'main' }),
    });

    const renameRes = await app.inject({
      method: 'POST',
      url: '/api/admin/projects/oldstack/rename-folder',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ newFolderName: 'newstack' }),
    });
    expect(renameRes.statusCode).toBe(200);
    expect(renameRes.json()).toMatchObject({ ok: true, oldName: 'oldstack', name: 'newstack', restarted: true });
    expect(existsSync(join(stacksDir, 'oldstack'))).toBe(false);
    expect(existsSync(join(stacksDir, 'newstack', 'compose.yaml'))).toBe(true);
    expect(composeCalls.some((c) => c.includes('down'))).toBe(true);
    expect(composeCalls.some((c) => c.includes('up'))).toBe(true);
    expect(findProjectByIdOrName(deps.db, 'newstack')?.name).toBe('newstack');
    expect(getDeployConfig(deps.db, deps.config.secretKey, 'newstack')?.projectName).toBe('newstack');

    await app.close();
  });
});

describe('Wave 2: Offline Volume Explorer (tar-mini + stopped container + symlink protection + upload/download)', () => {
  it('encodes and decodes USTAR tar entries including regular files, dirs and symlinks', () => {
    const tar = createTar([
      { name: 'cfg', kind: 'dir' },
      { name: 'cfg/settings.yml', kind: 'file', content: Buffer.from('debug: true\n', 'utf8') },
      { name: 'cfg/escape', kind: 'symlink', linkname: '/etc/shadow' },
    ]);
    const parsed = parseTar(tar, { includeContent: true });
    expect(parsed.map((e) => ({ name: e.name, kind: e.kind }))).toEqual([
      { name: 'cfg/', kind: 'dir' },
      { name: 'cfg/settings.yml', kind: 'file' },
      { name: 'cfg/escape', kind: 'symlink' },
    ]);
    expect(parsed[1].content?.toString('utf8')).toBe('debug: true\n');
    expect(parsed[2].linkname).toBe('/etc/shadow');
  });

  it('lists, reads, writes, downloads and uploads volume files on an exited container and rejects symlinks', async () => {
    const docker = new FakeDocker([
      {
        id: 'crashed-1',
        name: 'broken-app',
        image: 'caddy:latest',
        state: 'exited',
        exitCode: 1,
        inspect: {
          Mounts: [
            { Type: 'bind', Source: '/opt/broken/config', Destination: '/config', RW: true },
            { Type: 'bind', Source: '/opt/broken/ro', Destination: '/readonly', RW: false },
          ],
        },
      },
    ]);
    docker.setFile('crashed-1', '/config/Caddyfile', 'bad syntax {{{\n');
    docker.setFile('crashed-1', '/config/nested/info.txt', 'hello offline\n');
    docker.setSymlink('crashed-1', '/config/evil-link', '/etc/passwd');

    // Direct unit checks on exited container (uses FakeDocker.getArchive / putArchive)
    const dirList = await listVolumeDir(docker, 'broken-app', '/config');
    expect(dirList.entries.map((e) => e.name)).toEqual(['nested', 'Caddyfile', 'evil-link']);

    const readRes = await readVolumeFile(docker, 'broken-app', '/config', 'Caddyfile');
    expect(readRes.content).toBe('bad syntax {{{\n');

    // Fix the broken config while container is stopped
    await writeVolumeFile(docker, 'broken-app', '/config', 'Caddyfile', 'app.example.com {\n  respond "ok"\n}\n');
    const afterFix = await readVolumeFile(docker, 'broken-app', '/config', 'Caddyfile');
    expect(afterFix.content).toContain('respond "ok"');

    // Reject reading or overwriting a symlink in tar
    await expect(readVolumeFile(docker, 'broken-app', '/config', 'evil-link')).rejects.toMatchObject({
      code: 'symlink_escape',
    });
    await expect(writeVolumeFile(docker, 'broken-app', '/config', 'evil-link', 'hacked')).rejects.toMatchObject({
      code: 'symlink_escape',
    });
    expect(VolumeFileError).toBeDefined();

    // Test HTTP routes: upload + download + symlink 403 on stopped container
    const { app, deps } = await makeApp({ docker, deployPolling: false });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    const payloadBytes = Buffer.from([0x00, 0x01, 0x02, 0x42, 0x7f]);
    const upRes = await app.inject({
      method: 'POST',
      url: '/api/admin/docker/containers/broken-app/files/upload',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        path: '/config/uploaded.bin',
        contentBase64: payloadBytes.toString('base64'),
      }),
    });
    expect(upRes.statusCode).toBe(200);
    expect(upRes.json()).toMatchObject({ mount: '/config', path: 'uploaded.bin', size: 5 });

    const dlRes = await app.inject({
      method: 'GET',
      url: '/api/admin/docker/containers/broken-app/files/download?path=/config/uploaded.bin',
      headers: { cookie },
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.rawPayload).toEqual(payloadBytes);

    const symDl = await app.inject({
      method: 'GET',
      url: '/api/admin/docker/containers/broken-app/files/download?path=/config/evil-link',
      headers: { cookie },
    });
    expect(symDl.statusCode).toBe(403);
    expect(symDl.json().error).toBe('symlink_escape');

    // Reject upload outside declared mounts
    const outsideUp = await app.inject({
      method: 'POST',
      url: '/api/admin/docker/containers/broken-app/files/upload',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/etc/cron.d/pwn', contentBase64: Buffer.from('hi').toString('base64') }),
    });
    expect(outsideUp.statusCode).toBe(400);

    await app.close();
  });
});

describe('Wave 2: 1-Click Stack Templates (B6)', () => {
  it('lists 10 templates with live port conflict detection and deploys from template with random secrets', async () => {
    const stacksDir = mkdtempSync(join(tmpdir(), 'vigiarr-w2-tpl-'));
    temps.push(stacksDir);

    const docker = new FakeDocker([
      {
        id: 'existing-jf',
        name: 'my-jellyfin',
        image: 'jellyfin/jellyfin:latest',
        state: 'running',
        ports: [{ private: 8096, public: 8096, type: 'tcp' }],
      },
    ]);
    const composeCalls: string[][] = [];
    const fakeCompose: ComposeRunner = async (args) => {
      composeCalls.push(args);
      if (args.includes('--format') && args.includes('json')) {
        return {
          code: 0,
          stdout: JSON.stringify({ name: 'my-vault', services: { vaultwarden: { image: 'vaultwarden/server:latest' } } }),
          stderr: '',
        };
      }
      return { code: 0, stdout: 'ok', stderr: '' };
    };

    const { app, deps } = await makeApp({
      config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], stacksDir },
      docker,
      compose: fakeCompose,
      deployPolling: false,
    });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/admin/projects/templates',
      headers: { cookie },
    });
    expect(listRes.statusCode).toBe(200);
    const { templates } = listRes.json();
    expect(templates).toHaveLength(STACK_TEMPLATES.length);
    expect(templates.length).toBe(10);

    const jfTpl = templates.find((t: any) => t.id === 'jellyfin');
    expect(jfTpl.defaultPorts[0].inUse).toBe(true);
    expect(jfTpl.defaultPorts[0].owners[0].name).toBe('my-jellyfin');

    // Attempt to deploy jellyfin on occupied default port 8096 -> 409 port_conflict
    const conflictRes = await app.inject({
      method: 'POST',
      url: '/api/admin/projects/from-template',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'jellyfin', name: 'jf-conflict' }),
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json().error).toBe('port_conflict');

    // Deploy vaultwarden on free port with auto-generated ADMIN_TOKEN secret
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/admin/projects/from-template',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        templateId: 'vaultwarden',
        name: 'my-vault',
        ports: { VAULTWARDEN_PORT: 8333 },
        env: { DOMAIN: 'https://vault.home.example.com' },
      }),
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.json()).toMatchObject({ ok: true, name: 'my-vault', templateId: 'vaultwarden' });

    const composeYaml = readFileSync(join(stacksDir, 'my-vault', 'docker-compose.yml'), 'utf8');
    const envFile = readFileSync(join(stacksDir, 'my-vault', '.env'), 'utf8');
    expect(composeYaml).toContain('vaultwarden/server:latest');
    expect(envFile).toContain('VAULTWARDEN_PORT=8333');
    expect(envFile).toContain('DOMAIN=https://vault.home.example.com');
    expect(envFile).toMatch(/ADMIN_TOKEN=[0-9a-f]{64}/);
    expect(statSync(join(stacksDir, 'my-vault', '.env')).mode & 0o777).toBe(0o600);

    // Wait briefly for deployProject background task
    await new Promise((r) => setTimeout(r, 30));
    expect(composeCalls.some((c) => c.includes('up'))).toBe(true);

    await app.close();
  });
});

describe('Wave 2: Reverse Proxy Domain Extraction & Uptime Monitor Sync (B7)', () => {
  it('extracts Traefik Host(...) and Caddy labels into toContainerView links ahead of LAN IP:port', () => {
    const traefikUrls = extractProxyUrls({
      'traefik.http.routers.jellyfin.rule': 'Host(`media.example.com`) || Host(`tv.example.com`)',
    });
    expect(traefikUrls).toEqual(['https://media.example.com', 'https://tv.example.com']);

    const caddyUrls = extractProxyUrls({
      caddy: 'app.midominio.com',
      caddy_0: 'https://docs.midominio.com, http://legacy.midominio.com:8080',
    });
    expect(caddyUrls).toEqual([
      'https://app.midominio.com',
      'https://docs.midominio.com',
      'http://legacy.midominio.com',
    ]);

    const view = toContainerView(
      {
        Id: 'jf1',
        Names: ['/jellyfin'],
        Image: 'jellyfin/jellyfin:latest',
        ImageID: 'sha256:1',
        State: 'running',
        Status: 'Up',
        Labels: { 'traefik.http.routers.jf.rule': 'Host(`jelly.example.com`)' },
        Ports: [{ PrivatePort: 8096, PublicPort: 8096, Type: 'tcp' }],
        Created: 1000,
      },
      null,
      undefined,
      { lanHost: '192.168.1.50', selfId: null },
    );
    expect(view.url).toBe('https://jelly.example.com');
    expect(view.links).toEqual(['https://jelly.example.com', 'http://192.168.1.50:8096']);
  });

  it('imports public HTTPS proxy domains into uptime_monitors via POST /api/admin/monitors/import-proxy', async () => {
    const docker = new FakeDocker([
      {
        id: 't1',
        name: 'jellyfin',
        image: 'jellyfin/jellyfin:latest',
        labels: { 'traefik.http.routers.jf.rule': 'Host(`jelly.example.com`)' },
      },
      {
        id: 't2',
        name: 'vault',
        image: 'vaultwarden/server:latest',
        labels: { caddy: 'vault.example.com', caddy_0: 'vault.local' },
      },
      {
        id: 't3',
        name: 'local-only',
        image: 'nginx:alpine',
        labels: { 'vigiarr.url': 'https://192.168.1.20:8443' },
      },
      {
        id: 't4',
        name: 'meta-svc',
        image: 'nginx:alpine',
        labels: {},
      },
    ]);

    const { app, deps } = await makeApp({ docker, deployPolling: false });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    // Add a public HTTPS URL in container_meta for meta-svc
    setMeta(deps.db, 'meta-svc', { url: 'https://panel.example.com/' }, Date.now());

    const first = await app.inject({
      method: 'POST',
      url: '/api/admin/monitors/import-proxy',
      headers: { cookie },
    });
    expect(first.statusCode).toBe(200);
    const body1 = first.json();
    expect(body1.imported).toBe(3);
    expect(body1.monitors.map((m: any) => m.url).sort()).toEqual([
      'https://jelly.example.com',
      'https://panel.example.com',
      'https://vault.example.com',
    ]);

    // Second run is idempotent -> 0 new monitors imported
    const second = await app.inject({
      method: 'POST',
      url: '/api/admin/monitors/import-proxy',
      headers: { cookie },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().imported).toBe(0);

    await app.close();
  });

  it('exposes queued follow-up deploys in /projects/deploys and allows cancelling them', async () => {
    const stacksDir = mkdtempSync(join(tmpdir(), 'vigiarr-queue-'));
    temps.push(stacksDir);
    const appDir = join(stacksDir, 'busyapp');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, 'compose.yaml'), 'services:\n  web:\n    image: nginx:alpine\n');

    const { app, deps } = await makeApp({
      config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], stacksDir },
      docker: new FakeDocker([]),
      compose: async () => ({ code: 0, stdout: 'ok', stderr: '' }),
      git: {
        async lsRemoteHead() { return '1111111111111111111111111111111111111111'; },
        async syncRepo() { return { commitSha: '1111111111111111111111111111111111111111', commitMessage: 'msg', log: 'ok' }; },
        async checkoutCommit(_d, sha) { return { commitSha: sha, commitMessage: 'msg', log: 'ok' }; },
      },
      deployPolling: false,
    });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    await app.inject({
      method: 'PUT',
      url: '/api/admin/projects/busyapp/git-deploy',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ repoUrl: 'https://git.example.com/u/busyapp.git', branch: 'main', strategy: 'git_compose' }),
    });

    // Simulate an in-flight deploy lock on project:busyapp
    deps.dockerLocks!.add('project:busyapp');
    const secondRun = await runProjectAutoDeploy(
      { ...deps, config: { ...deps.config, stacksDir } },
      'busyapp',
      { trigger: 'webhook', by: 'forgejo', commitSha: 'abcdef1234567890abcdef1234567890abcdef12' },
    );
    expect(secondRun.status).toBe('queued');

    const overview = await app.inject({ method: 'GET', url: '/api/admin/projects/deploys', headers: { cookie } });
    expect(overview.statusCode).toBe(200);
    expect(overview.json().queued).toMatchObject([
      { projectName: 'busyapp', trigger: 'webhook', by: 'forgejo', commitSha: 'abcdef1234567890abcdef1234567890abcdef12' },
    ]);

    const detail = await app.inject({ method: 'GET', url: '/api/admin/projects/busyapp/git-deploy', headers: { cookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().queued).toMatchObject({ projectName: 'busyapp', trigger: 'webhook' });

    const cancelled = await app.inject({ method: 'DELETE', url: '/api/admin/projects/busyapp/git-deploy/queue', headers: { cookie } });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toEqual({ ok: true, cancelled: true });

    const afterCancel = await app.inject({ method: 'GET', url: '/api/admin/projects/deploys', headers: { cookie } });
    expect(afterCancel.json().queued).toEqual([]);

    deps.dockerLocks!.delete('project:busyapp');
    await app.close();
  });
});
