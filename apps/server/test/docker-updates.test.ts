import { describe, it, expect, vi } from 'vitest';
import { parseImageRef, remoteConfig, checkUpdates, getUpdates, refreshImageAfterUpdate, checkImageNow } from '../src/server/docker/updates.js';
import { upsertDeployConfig } from '../src/server/projects/deploy-store.js';
import { formatPullProgress } from '../src/server/docker/port.js';
import { formatComposeProgressLine } from '../src/server/projects/compose.js';
import { startActivityRun } from '../src/server/activity/store.js';
import { eq } from 'drizzle-orm';
import { makeApp } from './helpers.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { listEvents } from '../src/events/store.js';
import { imageUpdates, activityRuns } from '../src/db/schema.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, loginCookie, ADMIN_PASS, FAMILY_PASS } from './auth-helpers.js';

// Digests in real format (sha256: + 64 hex): the simulated Ids must have it to be compared.
const A = `sha256:${'a'.repeat(64)}`;
const B = `sha256:${'b'.repeat(64)}`;
const C = `sha256:${'c'.repeat(64)}`;

describe('image references', () => {
  it.each([
    ['nginx:1.27', 'registry-1.docker.io', 'library/nginx', '1.27'],
    ['linuxserver/sonarr', 'registry-1.docker.io', 'linuxserver/sonarr', 'latest'],
    ['ghcr.io/immich-app/immich-server:release', 'ghcr.io', 'immich-app/immich-server', 'release'],
    ['lscr.io/linuxserver/radarr:latest', 'lscr.io', 'linuxserver/radarr', 'latest'],
    ['localhost:5000/app', 'localhost:5000', 'app', 'latest'],
  ])('%s', (ref, registry, repository, tag) => {
    expect(parseImageRef(ref)).toEqual({ registry, repository, tag, digest: null });
  });
  it('with a pinned digest', () => {
    expect(parseImageRef('nginx@sha256:abc').digest).toBe('sha256:abc');
  });
});

const MANIFEST = 'application/vnd.oci.image.manifest.v1+json';
const INDEX = 'application/vnd.oci.image.index.v1+json';

const CREATED = '2026-09-12T01:25:17Z';

/** Simulated registry: requires an anonymous token; serves a manifest (single or index + platform) and the config blob. */
function registryFetch(opts: { configDigest?: string; version?: string; created?: string; index?: { platformDigest: string; platformConfigDigest: string }; private?: boolean } = {}) {
  const calls: string[] = [];
  const ok = (body: unknown, type: string) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': type } });
  const config = { created: opts.created ?? CREATED, config: { Labels: { 'org.opencontainers.image.version': opts.version ?? 'v1.0.0' } } };
  const f = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const auth = (init?.headers as Record<string, string>)?.Authorization;
    if (url.startsWith('https://auth.example/token')) return new Response(JSON.stringify({ token: opts.private ? undefined : 'tkn' }), { status: opts.private ? 401 : 200 });
    if (!auth) return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="https://auth.example/token",service="registry.docker.io",scope="repository:library/nginx:pull"' } });
    if (url.includes('/blobs/')) return ok(config, 'application/octet-stream');
    if (opts.index && url.endsWith('/manifests/1.27')) {
      return ok(
        { mediaType: INDEX, manifests: [{ digest: opts.index.platformDigest, platform: { os: 'linux', architecture: 'amd64' } }, { digest: 'sha256:att', platform: { os: 'unknown', architecture: 'unknown' }, annotations: { 'vnd.docker.reference.type': 'attestation-manifest' } }] },
        INDEX,
      );
    }
    if (opts.index && url.endsWith(`/manifests/${opts.index.platformDigest}`)) {
      return ok({ mediaType: MANIFEST, config: { digest: opts.index.platformConfigDigest } }, MANIFEST);
    }
    return ok({ mediaType: MANIFEST, config: { digest: opts.configDigest ?? B } }, MANIFEST);
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('remote info (identity, version and date)', () => {
  it('requests an anonymous token and returns config.digest, version and date from the blob', async () => {
    const { f, calls } = registryFetch({ configDigest: C, version: 'v9.9.9', created: CREATED });
    expect(await remoteConfig('nginx:1.27', {}, f)).toEqual({ digest: C, version: 'v9.9.9', created: Math.floor(Date.parse(CREATED) / 1000) });
    expect(calls[0]).toBe('GET https://registry-1.docker.io/v2/library/nginx/manifests/1.27');
    expect(calls[1]).toBe('GET https://auth.example/token?service=registry.docker.io&scope=repository%3Alibrary%2Fnginx%3Apull');
  });
  it('private registry → null', async () => {
    const { f } = registryFetch({ configDigest: C, private: true });
    expect(await remoteConfig('ghcr.io/vigiarr/vigiarr:latest', {}, f)).toBeNull();
  });
  it('registry with scope="*" in the challenge: requests the repository pull anyway', async () => {
    const calls: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (url.includes('/token')) return new Response(JSON.stringify({ token: 'tkn' }), { status: 200 });
      if (!auth) return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="https://git.example/v2/token",service="container_registry",scope="*"' } });
      return new Response(JSON.stringify({ mediaType: MANIFEST, config: { digest: C } }), { status: 200, headers: { 'Content-Type': MANIFEST } });
    }) as unknown as typeof fetch;
    expect((await remoteConfig('git.example/owner/vigiarr:latest', {}, f))?.digest).toBe(C);
    expect(calls[1]).toContain('scope=repository%3Aowner%2Fvigiarr%3Apull');
  });
  it('multi-architecture index: resolves the config of the platform manifest', async () => {
    const { f } = registryFetch({ index: { platformDigest: 'sha256:plat', platformConfigDigest: C } });
    expect((await remoteConfig('nginx:1.27', { os: 'linux', arch: 'amd64' }, f))?.digest).toBe(C);
  });
});

describe('check for updates', () => {
  it('flags available and records the event only once', async () => {
    const docker = new FakeDocker([{ id: 'n1n1n1n1n1n1', name: 'web', image: 'nginx:1.27', imageId: A }]);
    const { deps } = await makeApp({ docker });
    const { f } = registryFetch({ configDigest: B });
    await checkUpdates({ ...deps, docker }, 1000, f);
    await checkUpdates({ ...deps, docker }, 1000 + 7 * 3600_000, f);
    expect(getUpdates(deps.db).get('nginx:1.27')).toMatchObject({ status: 'available', localDigest: A, remoteDigest: B, remoteVersion: 'v1.0.0', remoteCreated: Math.floor(Date.parse(CREATED) / 1000) });
    expect(listEvents(deps.db, { limit: 10 }).filter((e) => e.type === 'container.update_available')).toHaveLength(1);
  });
  it('same identity → up to date; does not repeat before 6 h', async () => {
    const docker = new FakeDocker([{ id: 'n1n1n1n1n1n1', name: 'web', image: 'nginx:1.27', imageId: A }]);
    const { deps } = await makeApp({ docker });
    const { f, calls } = registryFetch({ configDigest: A });
    await checkUpdates({ ...deps, docker }, 1000, f);
    const n = calls.length;
    await checkUpdates({ ...deps, docker }, 2000, f);
    expect(calls.length).toBe(n);
    expect(getUpdates(deps.db).get('nginx:1.27')?.status).toBe('up_to_date');
  });
  it('forcing revalidates even if 6 h have not passed', async () => {
    const docker = new FakeDocker([{ id: 'n1n1n1n1n1n1', name: 'web', image: 'nginx:1.27', imageId: A }]);
    const { deps } = await makeApp({ docker });
    await checkUpdates({ ...deps, docker }, 1000, registryFetch({ configDigest: B }).f);
    // Without forcing, at 2 s it would be skipped; forcing, it queries again and now comes out up to date.
    await checkUpdates({ ...deps, docker }, 2000, registryFetch({ configDigest: A }).f, true);
    expect(getUpdates(deps.db).get('nginx:1.27')?.status).toBe('up_to_date');
  });
});

describe('refresh after updating (no network)', () => {
  it('if the local identity is already the published one → up to date', async () => {
    const docker = new FakeDocker([{ id: 'n1n1n1n1n1n1', name: 'web', image: 'nginx:1.27', imageId: A }]);
    const { deps } = await makeApp({ docker });
    deps.db.insert(imageUpdates).values({ image: 'nginx:1.27', localDigest: B, remoteDigest: A, status: 'available', checkedAt: 1000 }).run();
    await refreshImageAfterUpdate({ ...deps, docker }, 'nginx:1.27', 2000);
    expect(getUpdates(deps.db).get('nginx:1.27')).toMatchObject({ status: 'up_to_date', localDigest: A, remoteDigest: A });
  });

  it('if the local identity does not match the published one → still available', async () => {
    const docker = new FakeDocker([{ id: 'n1n1n1n1n1n1', name: 'web', image: 'nginx:1.27', imageId: A }]);
    const { deps } = await makeApp({ docker });
    deps.db.insert(imageUpdates).values({ image: 'nginx:1.27', localDigest: B, remoteDigest: B, status: 'available', checkedAt: 1000 }).run();
    await refreshImageAfterUpdate({ ...deps, docker }, 'nginx:1.27', 2000);
    expect(getUpdates(deps.db).get('nginx:1.27')?.status).toBe('available');
  });
});

describe('manual update check (admin)', () => {
  async function adminReq(docker: FakeDocker) {
    const { deps, app } = await makeApp({ docker });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    return { deps, app, cookie: await adminCookie(app) };
  }
  it('revalidates against the registry and returns the state', async () => {
    const docker = new FakeDocker([{ id: 'n1n1n1n1n1n1', name: 'web', image: 'nginx:1.27', imageId: A }]);
    const { app, cookie } = await adminReq(docker);
    vi.stubGlobal('fetch', registryFetch({ configDigest: B }).f);
    const r = await app.inject({ method: 'POST', url: '/api/admin/docker/updates/check', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual(expect.arrayContaining([{ image: 'nginx:1.27', status: 'available', checkedAt: expect.any(Number) }]));
  });
  it('state and check per container (admin)', async () => {
    const docker = new FakeDocker([{ id: 'n1n1n1n1n1n1', name: 'web', image: 'nginx:1.27', imageId: A }]);
    const { app, cookie } = await adminReq(docker);
    vi.stubGlobal('fetch', registryFetch({ configDigest: B, version: 'v2.0.0' }).f);
    const r = await app.inject({ method: 'POST', url: '/api/admin/docker/containers/web/update-check', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ image: 'nginx:1.27', status: 'available', localDigest: A, remoteDigest: B, remoteVersion: 'v2.0.0' });
    // The GET reads what is stored, without going out to the network.
    const g = await app.inject({ method: 'GET', url: '/api/admin/docker/containers/web/update-status', headers: { cookie } });
    expect(g.statusCode).toBe(200);
    expect(g.json()).toMatchObject({ status: 'available', remoteVersion: 'v2.0.0' });
  });
  it('family users cannot', async () => {
    const docker = new FakeDocker([{ id: 'n1n1n1n1n1n1', name: 'web', image: 'nginx:1.27', imageId: A }]);
    const { deps, app } = await makeApp({ docker });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const cookie = await loginCookie(app, 'ana', FAMILY_PASS);
    const r = await app.inject({ method: 'POST', url: '/api/admin/docker/updates/check', headers: { cookie } });
    expect(r.statusCode).toBe(403);
  });
});

describe('image pull progress formatting and activity step update', () => {
  it('formats MB, GB, unknown total and zero bytes cleanly', () => {
    const MB = 1024 * 1024;
    expect(formatPullProgress('Descargando imagen', { downloadedBytes: 0, totalBytes: 0, phase: 'downloading' })).toBe('Descargando imagen');
    expect(formatPullProgress('Descargando imagen', { downloadedBytes: 48.2 * MB, totalBytes: 142 * MB, phase: 'downloading' })).toBe(
      'Descargando imagen · 48.2 MB / 142.0 MB (34%)',
    );
    expect(formatPullProgress('Descargando imagen', { downloadedBytes: 1536 * MB, totalBytes: 2048 * MB, phase: 'downloading' })).toBe(
      'Descargando imagen · 1.50 GB / 2.00 GB (75%)',
    );
    expect(formatPullProgress('Descargando imagen', { downloadedBytes: 12.5 * MB, totalBytes: 0, phase: 'downloading' })).toBe(
      'Descargando imagen · 12.5 MB',
    );
    expect(
      formatPullProgress('Descargando imagen', {
        downloadedBytes: 50 * MB,
        totalBytes: 100 * MB,
        phase: 'downloading',
        speedBps: 12.4 * MB,
      }),
    ).toBe('Descargando imagen · 50.0 MB / 100.0 MB (50%) · 12.4 MB/s');
    expect(
      formatPullProgress('Descargando imagen', {
        downloadedBytes: 100 * MB,
        totalBytes: 100 * MB,
        phase: 'extracting',
        extractedLayers: 4,
        totalLayers: 7,
      }),
    ).toBe('Descargando imagen · Extracting (4/7)');
  });

  it('extracts live compose progress from BuildKit, pull and container lines', () => {
    expect(formatComposeProgressLine('Compilando', '#7 [backend 3/6] RUN npm ci')).toBe('Compilando · [backend 3/6] RUN npm ci');
    expect(formatComposeProgressLine('Descargando', 'abc123 Downloading 45.2MB / 120.5MB')).toBe('Descargando · Descargando 45.2MB / 120.5MB');
    expect(formatComposeProgressLine('Desplegando', 'Container poolflow-web-1 Starting')).toBe('Desplegando · poolflow-web-1 (Starting)');
    expect(formatComposeProgressLine('Desplegando', '   ')).toBeNull();
  });

  it('updates the current running activity step in place via updateStep', async () => {
    const { deps } = await makeApp();
    const run = startActivityRun(deps, { kind: 'container.update', target: 'web', userId: null, by: 'admin' });
    run.step('Descargando imagen');
    run.updateStep('Descargando imagen · 50.0 MB / 100.0 MB (50%)');
    const saved = deps.db.select().from(activityRuns).where(eq(activityRuns.id, run.id)).get();
    expect(saved?.steps).toHaveLength(1);
    expect(saved?.steps[0]).toMatchObject({ label: 'Descargando imagen · 50.0 MB / 100.0 MB (50%)', ok: null });
  });

  it('authenticates against private Forgejo/OCI registries using saved deploy token', async () => {
    const docker = new FakeDocker([
      { id: 'pf1pf1pf1pf1', name: 'poolflow-backend-1', image: 'git.remuss.dev/remussoare/poolflow-backend:latest', imageId: A },
    ]);
    const { deps } = await makeApp({ docker });
    upsertDeployConfig(deps.db, deps.config.secretKey, {
      projectId: 'poolflow',
      projectName: 'poolflow',
      repoUrl: 'https://git.remuss.dev/remussoare/pool-flow.git',
      branch: 'main',
      strategy: 'registry_image',
      registryUser: 'remussoare',
      token: 'secret-pat-123',
    });

    let tokenAuthHeader: string | undefined;
    const f = (async (url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (url.includes('/v2/token')) {
        tokenAuthHeader = auth;
        if (!auth?.startsWith('Basic ')) return new Response(null, { status: 401 });
        return new Response(JSON.stringify({ token: 'priv-jwt' }), { status: 200 });
      }
      if (auth !== 'Bearer priv-jwt') {
        return new Response(null, {
          status: 401,
          headers: { 'WWW-Authenticate': 'Bearer realm="https://git.remuss.dev/v2/token",service="container_registry",scope="*"' },
        });
      }
      if (url.includes('/blobs/')) {
        return new Response(JSON.stringify({ created: CREATED, config: { Labels: { 'org.opencontainers.image.version': 'v1.2.0' } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ mediaType: MANIFEST, config: { digest: B } }), {
        status: 200,
        headers: { 'Content-Type': MANIFEST },
      });
    }) as unknown as typeof fetch;

    const row = await checkImageNow({ ...deps, docker }, 'git.remuss.dev/remussoare/poolflow-backend:latest', 5000, f);
    expect(tokenAuthHeader).toBe(`Basic ${Buffer.from('remussoare:secret-pat-123').toString('base64')}`);
    expect(row).toMatchObject({ status: 'available', localDigest: A, remoteDigest: B, remoteVersion: 'v1.2.0' });
  });

  it('detects available update when running container ImageID differs from newly pulled/built tag digest', async () => {
    // Tag poolflow-web:latest already points to B, while the running container still executes A
    const docker = new FakeDocker([
      { id: 'pf2pf2pf2pf2', name: 'poolflow-web-1', image: 'poolflow-web:latest', imageId: A, labels: { 'com.docker.compose.project': 'poolflow' } },
    ]);
    docker.images.set(B, { Id: B, RepoTags: ['poolflow-web:latest'], RepoDigests: [], Size: 100, Created: 200, Architecture: 'amd64', Os: 'linux' });
    docker.images.set(A, { Id: A, RepoTags: [], RepoDigests: [], Size: 100, Created: 100, Architecture: 'amd64', Os: 'linux' });
    const { deps } = await makeApp({ docker });

    const offlineFetch = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
    const row = await checkImageNow({ ...deps, docker }, 'poolflow-web:latest', 5000, offlineFetch, {
      localImageId: A,
      projectName: 'poolflow',
    });
    expect(row).toMatchObject({ status: 'available', localDigest: A, remoteDigest: B });
  });

  it('picks the matching project token when multiple repos share the same Forgejo host', async () => {
    const docker = new FakeDocker([
      { id: 'pf3pf3pf3pf3', name: 'poolflow-front-1', image: 'git.remuss.dev/remussoare/poolflow-front:latest', imageId: A, labels: { 'com.docker.compose.project': 'poolflow' } },
    ]);
    const { deps } = await makeApp({ docker });
    upsertDeployConfig(deps.db, deps.config.secretKey, {
      projectId: 'vigiarr',
      projectName: 'vigiarr',
      repoUrl: 'https://git.remuss.dev/remussoare/vigiarr.git',
      registryUser: 'remussoare',
      token: 'vigiarr-only-token',
    });
    upsertDeployConfig(deps.db, deps.config.secretKey, {
      projectId: 'poolflow',
      projectName: 'poolflow',
      repoUrl: 'https://git.remuss.dev/remussoare/pool-flow.git',
      registryUser: 'remussoare',
      token: 'poolflow-token',
    });

    const goodBasic = `Basic ${Buffer.from('remussoare:poolflow-token').toString('base64')}`;
    const f = (async (url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (url.includes('/v2/token')) {
        if (auth !== goodBasic) return new Response(null, { status: 401 });
        return new Response(JSON.stringify({ token: 'ok-jwt' }), { status: 200 });
      }
      if (auth !== 'Bearer ok-jwt') {
        return new Response(null, {
          status: 401,
          headers: { 'WWW-Authenticate': 'Bearer realm="https://git.remuss.dev/v2/token",service="container_registry",scope="*"' },
        });
      }
      return new Response(JSON.stringify({ mediaType: MANIFEST, config: { digest: B } }), {
        status: 200,
        headers: { 'Content-Type': MANIFEST },
      });
    }) as unknown as typeof fetch;

    const row = await checkImageNow({ ...deps, docker }, 'git.remuss.dev/remussoare/poolflow-front:latest', 5000, f, {
      localImageId: A,
      projectName: 'poolflow',
    });
    expect(row).toMatchObject({ status: 'available', localDigest: A, remoteDigest: B });
  });
});
