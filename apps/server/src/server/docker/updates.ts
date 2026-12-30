import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { AppDeps } from '../../app.js';
import type { Db } from '../../db/index.js';
import { imageUpdates } from '../../db/schema.js';
import { recordEvent } from '../../events/store.js';
import { listDeployConfigs } from '../projects/deploy-store.js';
import type { DockerPort, RawContainer } from './port.js';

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

/** Resolves ordered `Basic ...` Authorization headers for a private registry (best project/repo match first, then same host, then ~/.docker/config.json). */
export function resolveRegistryAuthCandidates(
  deps: Pick<AppDeps, 'db' | 'config'>,
  registry: string,
  repository?: string,
  projectName?: string,
): string[] {
  const target = registry.toLowerCase();
  const repoLower = (repository ?? '').toLowerCase();
  const projLower = (projectName ?? '').toLowerCase();
  const prioritized: string[] = [];
  const secondary: string[] = [];
  const pushUnique = (arr: string[], val: string) => {
    if (!prioritized.includes(val) && !secondary.includes(val)) arr.push(val);
  };

  // 1. Credentials saved in CI/CD deploy configs (e.g. Forgejo / GHCR private repo token).
  try {
    if (deps.config?.secretKey) {
      for (const cfg of listDeployConfigs(deps.db, deps.config.secretKey)) {
        if (!cfg.token || !cfg.repoUrl) continue;
        try {
          const u = new URL(cfg.repoUrl);
          if (u.host.toLowerCase() !== target) continue;
          const pathSegs = u.pathname.replace(/^\/+/, '').replace(/\.git$/i, '').split('/');
          const ownerFromPath = pathSegs[0] || '';
          const repoFromPath = (pathSegs[1] || '').toLowerCase();
          const user = cfg.registryUser || ownerFromPath || 'x-access-token';
          const hdr = `Basic ${Buffer.from(`${user}:${cfg.token}`).toString('base64')}`;
          const cfgProj = cfg.projectName.toLowerCase();
          const normProj = cfgProj.replace(/[^a-z0-9]/g, '');
          const normRepo = repoLower.replace(/[^a-z0-9]/g, '');
          const isExactMatch =
            (projLower && cfgProj === projLower) ||
            (repoFromPath && repoLower.includes(repoFromPath)) ||
            (normProj && normRepo.includes(normProj));
          pushUnique(isExactMatch ? prioritized : secondary, hdr);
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
          pushUnique(secondary, `Basic ${val.auth}`);
        }
      }
    }
  } catch {
    /* ignore unreadable docker config */
  }
  return [...prioritized, ...secondary];
}

/** Resolves the first `Basic ...` Authorization header for a private registry (kept for backwards compatibility). */
export function resolveRegistryBasicAuth(deps: Pick<AppDeps, 'db' | 'config'>, registry: string): string | undefined {
  return resolveRegistryAuthCandidates(deps, registry)[0];
}

const DOCKER_HUB_HOSTS = new Set(['registry-1.docker.io', 'index.docker.io', 'docker.io']);
const DOCKER_HUB_AUTH_HOSTS = new Set(['auth.docker.io', 'login.docker.com']);

function isExplicitLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    h === 'localhost' ||
    h === '::1' ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  );
}

function registrableDomain(host: string): string | null {
  if (!host || /^[\d.]+$/.test(host) || host.includes(':')) return null;
  const parts = host.toLowerCase().split('.').filter(Boolean);
  if (parts.length < 2) return null;
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  const twoPartSuffix = tld.length === 2 && ['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'mil'].includes(sld);
  const need = twoPartSuffix ? 3 : 2;
  if (parts.length < need) return null;
  return parts.slice(-need).join('.');
}

function validateRealmForAuth(realm: string, registry: string): { valid: boolean; sendAuth: boolean } {
  let realmUrl: URL;
  let regHost: string;
  try {
    realmUrl = new URL(realm);
    regHost = new URL(`https://${registry}`).hostname.toLowerCase();
  } catch {
    return { valid: false, sendAuth: false };
  }
  const protoOk = realmUrl.protocol === 'https:' || (realmUrl.protocol === 'http:' && isExplicitLocalHost(regHost));
  if (!protoOk) return { valid: false, sendAuth: false };

  const realmHost = realmUrl.hostname.toLowerCase();
  if (realmHost === regHost) return { valid: true, sendAuth: true };
  if (DOCKER_HUB_HOSTS.has(regHost) && DOCKER_HUB_AUTH_HOSTS.has(realmHost)) return { valid: true, sendAuth: true };
  if (realmHost.endsWith(`.${regHost}`) || regHost.endsWith(`.${realmHost}`)) return { valid: true, sendAuth: true };
  const d1 = registrableDomain(regHost);
  const d2 = registrableDomain(realmHost);
  if (d1 && d2 && d1 === d2) return { valid: true, sendAuth: true };
  return { valid: true, sendAuth: false };
}

/** GET to a registry; if it asks for a token, requests one (using basicAuth if trusted realm) and retries. */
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
  const realmCheck = validateRealmForAuth(c.realm, ref.registry);
  if (!realmCheck.valid) return null;
  try {
    const q = new URLSearchParams();
    if (c.service) q.set('service', c.service);
    // Some registries (Forgejo) announce scope="*": the repository pull is requested anyway.
    q.set('scope', !c.scope || c.scope === '*' ? `repository:${ref.repository}:pull` : c.scope);
    const tokenHeaders: Record<string, string> = basicAuth && realmCheck.sendAuth ? { Authorization: basicAuth } : {};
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
  basicAuth?: string | string[],
): Promise<RemoteConfig | null> {
  const candidates = Array.isArray(basicAuth) ? (basicAuth.length ? basicAuth : [undefined]) : [basicAuth];
  const r = parseImageRef(ref);
  if (r.digest) return null;
  const base = `https://${r.registry}/v2/${r.repository}`;
  let res: Response | null = null;
  let workingAuth: string | undefined;
  for (const cand of candidates) {
    const attempt = await registryGet(`${base}/manifests/${r.tag}`, ACCEPT_ANY, r, fetchImpl, cand);
    if (attempt?.ok) {
      res = attempt;
      workingAuth = cand;
      break;
    }
    res = attempt;
    if (attempt && attempt.status !== 401 && attempt.status !== 403) break;
  }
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
    const mres = await registryGet(`${base}/manifests/${digest}`, ACCEPT_MANIFEST, r, fetchImpl, workingAuth);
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
  const blob = await registryGet(`${base}/blobs/${digest}`, undefined, r, fetchImpl, workingAuth);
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

/** Resolves the real image reference of a container even when its local tag was reassigned and `raw.Image` became `sha256:...`. */
export async function resolveContainerImageRef(docker: DockerPort, raw: Pick<RawContainer, 'Id' | 'Image'>): Promise<string> {
  if (!raw.Image.startsWith('sha256:')) return raw.Image;
  const ins = await docker.inspectContainer(raw.Id).catch(() => null);
  const cfgImg = ins?.Config?.Image;
  return cfgImg && !cfgImg.startsWith('sha256:') ? cfgImg : raw.Image;
}

/**
 * Computes the effective update status for a specific container by comparing its running `ImageID`
 * against the stored `remoteDigest` (so pulling a new `:latest` without recreating the container still reports `available`).
 */
export function effectiveUpdateStatus<
  T extends { status: 'available' | 'up_to_date' | 'unknown'; localDigest: string | null; remoteDigest: string | null },
>(row: T | undefined, containerImageId?: string | null): T | undefined {
  if (!row) return undefined;
  const runningDigest = asDigest(containerImageId);
  if (!runningDigest) return row;
  if (row.remoteDigest) {
    const status = runningDigest === row.remoteDigest ? ('up_to_date' as const) : ('available' as const);
    return { ...row, localDigest: runningDigest, status };
  }
  return { ...row, localDigest: runningDigest };
}

/** Compares the identity (config digest) of an image with the published one and stores the state, date and version. */
async function checkImage(
  deps: AppDeps & { docker: DockerPort },
  image: string,
  now: number,
  fetchImpl: typeof fetch,
  opts?: { localImageId?: string; projectName?: string },
): Promise<void> {
  const prev = getUpdateFor(deps.db, image);
  const tagInfo = await deps.docker.inspectImage(image);
  const runningInfo =
    opts?.localImageId && opts.localImageId !== tagInfo?.Id
      ? (await deps.docker.inspectImage(opts.localImageId)) ?? tagInfo
      : tagInfo;
  const local = asDigest(opts?.localImageId) ?? asDigest(runningInfo?.Id);
  const parsed = parseImageRef(image);
  const authCandidates = resolveRegistryAuthCandidates(deps, parsed.registry, parsed.repository, opts?.projectName);
  const remote = await remoteConfig(image, { os: runningInfo?.Os, arch: runningInfo?.Architecture }, fetchImpl, authCandidates);
  let remoteDigest = asDigest(remote?.digest);
  let remoteCreated = remote?.created ?? null;
  let remoteVersion = remote?.version ?? null;
  // If no remote registry manifest exists (e.g. local build) but the local tag already points to a newer image than the running container:
  const tagDigest = asDigest(tagInfo?.Id);
  if (!remoteDigest && local && tagDigest && tagDigest !== local) {
    remoteDigest = tagDigest;
    remoteCreated = localCreatedOf(tagInfo);
    remoteVersion = localVersionOf(tagInfo);
  }
  const status = !remoteDigest || !local ? 'unknown' : remoteDigest === local ? 'up_to_date' : 'available';
  const row = {
    image,
    localDigest: local,
    remoteDigest,
    localCreated: localCreatedOf(runningInfo),
    localVersion: localVersionOf(runningInfo),
    remoteCreated,
    remoteVersion,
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
  const byImage = new Map<string, { localImageId?: string; projectName?: string }>();
  for (const c of containers) {
    const img = await resolveContainerImageRef(deps.docker, c);
    if (!img || img.startsWith('sha256:') || img.startsWith('vigiarr-backup/')) continue;
    if (!byImage.has(img)) {
      byImage.set(img, { localImageId: c.ImageID, projectName: c.Labels?.['com.docker.compose.project'] });
    }
  }
  const due = [...byImage.entries()].filter(([image]) => {
    const prev = getUpdateFor(deps.db, image);
    return force || !prev || now - prev.checkedAt >= CHECK_EVERY_MS;
  });
  await withConcurrency(due, 6, ([image, meta]) => checkImage(deps, image, now, fetchImpl, meta));
}

/** Revalidates a single image (for the "Check now" button) and returns its row. */
export async function checkImageNow(
  deps: AppDeps & { docker: DockerPort },
  image: string,
  now: number,
  fetchImpl: typeof fetch = fetch,
  opts?: { localImageId?: string; projectName?: string },
) {
  await checkImage(deps, image, now, fetchImpl, opts);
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
