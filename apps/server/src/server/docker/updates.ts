import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { AppDeps } from '../../app.js';
import type { Db } from '../../db/index.js';
import { imageUpdates } from '../../db/schema.js';
import { recordEvent } from '../../events/store.js';
import { listDeployConfigs } from '../projects/deploy-store.js';
import type { DockerPort } from './port.js';

export const CHECK_EVERY_MS = 6 * 3600_000;
const ACCEPT_ANY = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');
const ACCEPT_MANIFEST = [
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');
const VERSION_LABEL = 'org.opencontainers.image.version';
const CREATED_LABEL = 'org.opencontainers.image.created';

export interface ImageRef {
  registry: string;
  repository: string;
  tag: string;
  digest: string | null;
}

export function parseImageRef(ref: string): ImageRef {
  let rest = ref;
  let digest: string | null = null;
  const at = rest.indexOf('@');
  if (at >= 0) {
    digest = rest.slice(at + 1);
    rest = rest.slice(0, at);
  }
  const parts = rest.split('/');
  let registry = 'registry-1.docker.io';
  if (parts.length > 1 && (parts[0].includes('.') || parts[0].includes(':') || parts[0] === 'localhost')) registry = parts.shift()!;
  let last = parts.pop()!;
  let tag = 'latest';
  const colon = last.lastIndexOf(':');
  if (colon >= 0) {
    tag = last.slice(colon + 1);
    last = last.slice(0, colon);
  }
  parts.push(last);
  let repository = parts.join('/');
  if (registry === 'registry-1.docker.io' && !repository.includes('/')) repository = `library/${repository}`;
  return { registry, repository, tag, digest };
}

function parseChallenge(h: string | null): Record<string, string> | null {
  if (!h || !/^Bearer\s/i.test(h)) return null;
  return Object.fromEntries([...h.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
}

interface Platform {
  os?: string;
  arch?: string;
}

/** Resolves a `Basic ...` Authorization header for a private registry from deploy configs or Docker config.json. */
export function resolveRegistryBasicAuth(deps: Pick<AppDeps, 'db' | 'config'>, registry: string): string | undefined {
  const target = registry.toLowerCase();
  // 1. Credentials saved in CI/CD deploy configs (e.g. Forgejo / GHCR private repo token).
  try {
    if (deps.config?.secretKey) {
      for (const cfg of listDeployConfigs(deps.db, deps.config.secretKey)) {
        if (!cfg.token || !cfg.repoUrl) continue;
        try {
          const u = new URL(cfg.repoUrl);
          if (u.host.toLowerCase() !== target) continue;
          const ownerFromPath = u.pathname.replace(/^\/+/, '').split('/')[0] || '';
          const user = cfg.registryUser || ownerFromPath || 'x-access-token';
          return `Basic ${Buffer.from(`${user}:${cfg.token}`).toString('base64')}`;
        } catch {
          /* ignore invalid URL */
        }
      }
    }
  } catch {
    /* non-fatal */
  }
  // 2. Fallback to ~/.docker/config.json (if `docker login` was run on the host).
  try {
    const cfgPath = join(process.env.DOCKER_CONFIG || join(homedir(), '.docker'), 'config.json');
    if (existsSync(cfgPath)) {
      const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as { auths?: Record<string, { auth?: string }> };
      const auths = parsed.auths ?? {};
      for (const [key, val] of Object.entries(auths)) {
        if (!val?.auth) continue;
        const cleanKey = key.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
        if (cleanKey === target || (target === 'registry-1.docker.io' && cleanKey === 'index.docker.io')) {
          return `Basic ${val.auth}`;
        }
      }
    }
  } catch {
    /* ignore unreadable docker config */
  }
  return undefined;
}

/** GET to a registry; if it asks for a token, requests one (using basicAuth if available) and retries. */
async function registryGet(url: string, accept: string | undefined, ref: ImageRef, fetchImpl: typeof fetch, basicAuth?: string): Promise<Response | null> {
  const headers: Record<string, string> = { ...(accept ? { Accept: accept } : {}) };
  let res: Response;
  try {
    res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10_000) });
  } catch {
    return null;
  }
  if (res.status !== 401) return res;
  const wwwAuth = res.headers.get('www-authenticate');
  if (wwwAuth && /^Basic\s/i.test(wwwAuth)) {
    if (!basicAuth) return res;
    try {
      return await fetchImpl(url, { headers: { ...headers, Authorization: basicAuth }, signal: AbortSignal.timeout(10_000) });
    } catch {
      return null;
    }
  }
  const c = parseChallenge(wwwAuth);
  if (!c?.realm) return res;
  try {
    const q = new URLSearchParams();
    if (c.service) q.set('service', c.service);
    // Some registries (Forgejo) announce scope="*": the repository pull is requested anyway.
    q.set('scope', !c.scope || c.scope === '*' ? `repository:${ref.repository}:pull` : c.scope);
    const tokenHeaders: Record<string, string> = basicAuth ? { Authorization: basicAuth } : {};
    const t = await fetchImpl(`${c.realm}?${q}`, { headers: tokenHeaders, signal: AbortSignal.timeout(10_000) });
    if (!t.ok) return null;
    const body = (await t.json()) as { token?: string; access_token?: string };
    const token = body.token ?? body.access_token;
    if (!token) return null;
    return await fetchImpl(url, { headers: { ...headers, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
  } catch {
    return null;
  }
}

/** Manifest of the requested platform inside a multi-architecture index (ignores attestations). */
function platformManifestDigest(index: { manifests?: { digest?: string; platform?: { os?: string; architecture?: string }; annotations?: Record<string, string> }[] }, platform: Platform): string | null {
  const os = (platform.os ?? 'linux').toLowerCase();
  const arch = (platform.arch ?? 'amd64').toLowerCase();
  const pick = (index.manifests ?? []).find((e) => {
    const p = e.platform ?? {};
    const pos = (p.os ?? '').toLowerCase();
    const parch = (p.architecture ?? '').toLowerCase();
    if (pos === 'unknown' || parch === 'unknown') return false;
    if (e.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest') return false;
    return pos === os && parch === arch;
  });
  return pick?.digest ?? null;
}

const dateOf = (iso: string | undefined | null): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
};

export interface RemoteConfig {
  /** Digest of the `config` (the image identity, like Docker's `Id`). */
  digest: string;
  /** Published build date (seconds). */
  created: number | null;
  /** Version declared by the image (`org.opencontainers.image.version`). */
  version: string | null;
}

/**
 * Published info for the tag: resolves the manifest (for the multi-architecture index it uses the local platform's)
 * and the config blob (the build date and labels live there). `null` if it cannot be done.
 */
export async function remoteConfig(
  ref: string,
  platform: Platform = {},
  fetchImpl: typeof fetch = fetch,
  basicAuth?: string,
): Promise<RemoteConfig | null> {
  const r = parseImageRef(ref);
  if (r.digest) return null;
  const base = `https://${r.registry}/v2/${r.repository}`;
  const res = await registryGet(`${base}/manifests/${r.tag}`, ACCEPT_ANY, r, fetchImpl, basicAuth);
  if (!res?.ok) return null;
  const type = res.headers.get('content-type') ?? '';
  let manifest: { manifests?: unknown[]; config?: { digest?: string } };
  try {
    manifest = (await res.json()) as typeof manifest;
  } catch {
    return null;
  }
  if (type.includes('index') || type.includes('manifest.list') || Array.isArray(manifest.manifests)) {
    const digest = platformManifestDigest(manifest as Parameters<typeof platformManifestDigest>[0], platform);
    if (!digest) return null;
    const mres = await registryGet(`${base}/manifests/${digest}`, ACCEPT_MANIFEST, r, fetchImpl, basicAuth);
    if (!mres?.ok) return null;
    try {
      manifest = (await mres.json()) as typeof manifest;
    } catch {
      return null;
    }
  }
  const digest = manifest.config?.digest;
  if (!digest) return null;
  let created: number | null = null;
  let version: string | null = null;
  const blob = await registryGet(`${base}/blobs/${digest}`, undefined, r, fetchImpl, basicAuth);
  if (blob?.ok) {
    try {
      const c = (await blob.json()) as { created?: string; config?: { Labels?: Record<string, string> } };
      created = dateOf(c.created);
      version = c.config?.Labels?.[VERSION_LABEL] ?? null;
    } catch {
      /* no date/version */
    }
  }
  return { digest, created, version };
}

/** A valid digest is `sha256:` + 64 hex (demo mode's simulated Ids are not, and are treated as unknown). */
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const asDigest = (s: string | null | undefined): string | null => (s && DIGEST.test(s) ? s : null);

export function getUpdates(db: Db) {
  return new Map(db.select().from(imageUpdates).all().map((u) => [u.image, u]));
}

export function getUpdateFor(db: Db, image: string) {
  return db.select().from(imageUpdates).where(eq(imageUpdates.image, image)).get();
}

/** Date of the local image (OCI label if present, otherwise the one from `docker inspect`). */
function localCreatedOf(info: Awaited<ReturnType<DockerPort['inspectImage']>>): number | null {
  const labels = info?.Config?.Labels ?? {};
  return dateOf(labels[CREATED_LABEL]) ?? info?.Created ?? null;
}

const localVersionOf = (info: Awaited<ReturnType<DockerPort['inspectImage']>>): string | null => info?.Config?.Labels?.[VERSION_LABEL] ?? null;

/** Compares the identity (config digest) of an image with the published one and stores the state, date and version. */
async function checkImage(deps: AppDeps & { docker: DockerPort }, image: string, now: number, fetchImpl: typeof fetch): Promise<void> {
  const prev = getUpdateFor(deps.db, image);
  const info = await deps.docker.inspectImage(image);
  const local = asDigest(info?.Id);
  const basicAuth = resolveRegistryBasicAuth(deps, parseImageRef(image).registry);
  const remote = await remoteConfig(image, { os: info?.Os, arch: info?.Architecture }, fetchImpl, basicAuth);
  const remoteDigest = asDigest(remote?.digest);
  const status = !remoteDigest || !local ? 'unknown' : remoteDigest === local ? 'up_to_date' : 'available';
  const row = {
    image,
    localDigest: local,
    remoteDigest,
    localCreated: localCreatedOf(info),
    localVersion: localVersionOf(info),
    remoteCreated: remote?.created ?? null,
    remoteVersion: remote?.version ?? null,
    status,
    checkedAt: now,
  } as const;
  deps.db.insert(imageUpdates).values(row).onConflictDoUpdate({ target: imageUpdates.image, set: row }).run();
  if (status === 'available' && (prev?.status !== 'available' || prev.remoteDigest !== row.remoteDigest)) {
    recordEvent(deps.db, { type: 'container.update_available', target: image, severity: 'info', details: { local, remote: remoteDigest } }, now);
  }
}

/** Runs `fn` over the list with a maximum of tasks at a time (to avoid firing all network queries at once). */
async function withConcurrency<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

/** Compares the image of each container in use with the published one; each image at most every 6 h. */
export async function checkUpdates(deps: AppDeps & { docker: DockerPort }, now: number, fetchImpl: typeof fetch = fetch, force = false): Promise<void> {
  let containers;
  try {
    containers = await deps.docker.listContainers();
  } catch {
    return;
  }
  const images = [...new Set(containers.map((c) => c.Image).filter((i) => !i.startsWith('sha256:') && !i.startsWith('vigiarr-backup/')))];
  const due = images.filter((image) => {
    const prev = getUpdateFor(deps.db, image);
    return force || !prev || now - prev.checkedAt >= CHECK_EVERY_MS;
  });
  await withConcurrency(due, 6, (image) => checkImage(deps, image, now, fetchImpl));
}

/** Revalidates a single image (for the "Check now" button) and returns its row. */
export async function checkImageNow(deps: AppDeps & { docker: DockerPort }, image: string, now: number, fetchImpl: typeof fetch = fetch) {
  await checkImage(deps, image, now, fetchImpl);
  return getUpdateFor(deps.db, image);
}

/**
 * After updating a container, refreshes its state without going to the network: if the local image is already the one published
 * the last time, the update is real and it stops being marked as available.
 */
export async function refreshImageAfterUpdate(deps: AppDeps & { docker: DockerPort }, image: string, now: number): Promise<void> {
  const prev = getUpdateFor(deps.db, image);
  const info = await deps.docker.inspectImage(image).catch(() => null);
  const local = asDigest(info?.Id);
  const status = prev?.remoteDigest && local ? (prev.remoteDigest === local ? 'up_to_date' : 'available') : 'unknown';
  // checkedAt to 0 so the next scheduled step revalidates against the registry.
  const row = {
    image,
    localDigest: local,
    remoteDigest: prev?.remoteDigest ?? null,
    localCreated: localCreatedOf(info),
    localVersion: localVersionOf(info),
    remoteCreated: prev?.remoteCreated ?? null,
    remoteVersion: prev?.remoteVersion ?? null,
    status,
    checkedAt: 0,
  } as const;
  deps.db.insert(imageUpdates).values(row).onConflictDoUpdate({ target: imageUpdates.image, set: row }).run();
}
