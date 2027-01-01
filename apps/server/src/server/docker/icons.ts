import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { iconSlug } from './model.js';

/**
 * Container icons: catalog and download from homarr-labs/dashboard-icons.
 * They are stored in <dataDir>/icons and served by the panel itself (no CDN link),
 * so they work offline and without depending on a third party.
 */

const CDN = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons';
const CATALOG_TTL = 24 * 3600_000;
const MAX_BYTES = 2 * 1024 * 1024;
const RETRY_MS = 5 * 60_000;
/** If a search finds nothing and the catalog is over 1 h old, it is refreshed (at most once every 10 min). */
const ZERO_REFRESH_MS = 3600_000;
const ZERO_COOLDOWN_MS = 10 * 60_000;
/** Public path (served by /api/server/icons/:file). */
export const ICON_BASE = '/api/server/icons/';

const EXT_BY_TYPE: Record<string, string> = { 'image/svg+xml': 'svg', 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/gif': 'gif' };
const TYPE_BY_EXT: Record<string, string> = { svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' };

const SLUG = /^[a-z0-9][a-z0-9._-]{0,120}$/;
const FILE = /^[a-z0-9][a-z0-9._-]{0,150}\.(svg|png|webp|jpg|jpeg|gif)$/;

interface Entry {
  slug: string;
  aliases: string[];
  categories: string[];
}
interface IconHit {
  slug: string;
  /** CDN URL, only to preview in the search. */
  url: string;
}

export interface IconStore {
  /** Searches icons by name, alias or category (dashboard-icons catalog). */
  search(q: string, limit?: number): Promise<IconHit[]>;
  /** Local URL of the icon derived from the image, if already downloaded. */
  localUrl(image: string): string | null;
  /** Downloads the icon derived from the image in the background (non-blocking). */
  ensure(image: string): void;
  /** Downloads a catalog icon by its slug and returns the file name. */
  downloadSlug(slug: string): Promise<string>;
  /** Downloads an image from an http(s) URL and returns the file name. */
  downloadUrl(url: string): Promise<string>;
  /** Data to serve an icon file, or null if it does not exist or the name is not valid. */
  file(name: string): { path: string; type: string } | null;
}

/** Normalizes for comparison: lowercase and without accents. */
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** "Compact" form: without separators (draw-io → drawio, next-cloud → nextcloud). */
const compact = (s: string) => norm(s).replace(/[^a-z0-9]+/g, '');
/** Words of the query (separated by anything that is not a letter or digit). */
const words = (s: string) => norm(s).split(/[^a-z0-9]+/).filter(Boolean);
/** Do the letters of `needle` appear in order within `hay`? (drawio ⊂ draw-io) */
const subsequence = (needle: string, hay: string) => {
  let i = 0;
  for (const ch of hay) if (ch === needle[i] && ++i === needle.length) return true;
  return false;
};

/** Lower = better match; -1 = no match. */
function scoreEntry(e: Entry, nq: string, cq: string, tq: string[]): number {
  const ns = norm(e.slug);
  if (ns === nq) return 0;
  if (ns.startsWith(nq)) return 1;
  if (ns.includes(nq)) return 2;
  if (!cq) return -1;
  const cs = compact(e.slug);
  if (cs === cq) return 3;
  if (cs.includes(cq)) return 4;
  if (tq.length && tq.every((t) => cs.includes(t))) return 5;
  if (e.aliases.some((a) => { const na = norm(a); return na === nq || na.startsWith(nq) || na.includes(nq) || compact(a).includes(cq); })) return 6;
  if (e.categories.some((c) => { const nc = norm(c); return nc === nq || nc.includes(nq) || compact(c).includes(cq); })) return 7;
  if (cq.length >= 3 && subsequence(cq, cs)) return 8;
  return -1;
}

const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 12);

export function createIconStore(opts: {
  dataDir: string;
  fetchImpl?: typeof fetch;
  dnsLookup?: (host: string) => Promise<Array<{ address: string }>>;
  offline?: boolean;
}): IconStore {
  const dir = join(opts.dataDir, 'icons');
  const catalogFile = join(dir, 'catalog.json');
  const doFetch = opts.fetchImpl ?? fetch;
  let catalog: { at: number; entries: Entry[] } | null = null;
  let loading: Promise<void> | null = null;
  let lastZeroRefresh = 0;
  const inFlight = new Set<string>();

  const exists = (name: string) => existsSync(join(dir, name));

  const readDiskCatalog = (): { at: number; entries: Entry[] } | null => {
    try {
      const raw = JSON.parse(readFileSync(catalogFile, 'utf8')) as { at?: unknown; entries?: unknown };
      if (typeof raw?.at === 'number' && Array.isArray(raw.entries)) return raw as { at: number; entries: Entry[] };
    } catch {
      /* no disk cache */
    }
    return null;
  };

  /** Loads the catalog (memory → disk → network). Never throws: without a catalog there are simply no results. */
  async function loadCatalog(force = false): Promise<void> {
    if (!force && catalog && Date.now() - catalog.at < CATALOG_TTL) return;
    if (opts.offline) {
      catalog ??= readDiskCatalog() ?? { at: Date.now(), entries: [] };
      return;
    }
    if (loading) return loading;
    loading = (async () => {
      try {
        const [treeRes, metaRes] = await Promise.all([
          doFetch(`${CDN}/tree.json`, { signal: AbortSignal.timeout(10_000) }),
          doFetch(`${CDN}/metadata.json`, { signal: AbortSignal.timeout(15_000) }).catch(() => null),
        ]);
        if (!treeRes.ok) throw new Error(`tree_${treeRes.status}`);
        const tree = (await treeRes.json()) as { svg?: string[] };
        const meta = metaRes?.ok ? ((await metaRes.json()) as Record<string, { aliases?: string[]; categories?: string[] }>) : {};
        const entries: Entry[] = (tree.svg ?? [])
          .map((f) => f.replace(/\.svg$/, ''))
          .filter((s) => SLUG.test(s))
          .map((slug) => ({ slug, aliases: meta[slug]?.aliases ?? [], categories: meta[slug]?.categories ?? [] }));
        catalog = { at: Date.now(), entries };
        mkdirSync(dir, { recursive: true });
        writeFileSync(catalogFile, JSON.stringify(catalog));
      } catch {
        // No network: the on-disk catalog is used; if there is none, retry in a few minutes.
        catalog = readDiskCatalog() ?? { at: Date.now() - CATALOG_TTL + RETRY_MS, entries: [] };
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  /** Filters the catalog by relevance (no network). */
  function runSearch(q: string, limit: number): IconHit[] {
    const nq = norm(q).trim();
    if (!nq) return [];
    const cq = compact(q);
    const tq = words(q);
    const scored: { score: number; slug: string }[] = [];
    for (const e of catalog?.entries ?? []) {
      const score = scoreEntry(e, nq, cq, tq);
      if (score >= 0) scored.push({ score, slug: e.slug });
    }
    scored.sort((a, b) => a.score - b.score || a.slug.length - b.slug.length || a.slug.localeCompare(b.slug));
    return scored.slice(0, limit).map((x) => ({ slug: x.slug, url: `${CDN}/svg/${x.slug}.svg` }));
  }

  /**
   * Searches the cached catalog (ignores separators: drawio ↔ draw-io). If nothing is found and the catalog
   * is over 1 h old, it refreshes it and retries once (in case the icon is new in the repository).
   */
  async function search(q: string, limit = 60): Promise<IconHit[]> {
    await loadCatalog();
    const hits = runSearch(q, limit);
    if (hits.length || opts.offline) return hits;
    const age = catalog ? Date.now() - catalog.at : Infinity;
    if (age > ZERO_REFRESH_MS && Date.now() - lastZeroRefresh > ZERO_COOLDOWN_MS) {
      lastZeroRefresh = Date.now();
      await loadCatalog(true);
      return runSearch(q, limit);
    }
    return hits;
  }

  function localUrl(image: string): string | null {
    const slug = iconSlug(image);
    return exists(`${slug}.svg`) ? ICON_BASE + `${slug}.svg` : null;
  }

  const EXT_BY = (name: string) => name.split('.').pop()?.toLowerCase() ?? '';

  function isBlockedIconIp(ip: string): boolean {
    const h = ip.toLowerCase().replace(/^\[|\]$/g, '');
    if (h.startsWith('::ffff:')) {
      const rest = h.slice(7);
      if (net.isIPv4(rest)) return isBlockedIconIp(rest);
      const parts = rest.split(':');
      if (parts.length === 2) {
        const hi = parseInt(parts[0], 16);
        const lo = parseInt(parts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          return isBlockedIconIp(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
        }
      }
      return true;
    }
    return (
      h === '::1' ||
      h === '::' ||
      h === '0.0.0.0' ||
      /^0\./.test(h) ||
      /^127\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^fe80:/i.test(h)
    );
  }

  async function isBlockedIconHost(urlStr: string): Promise<boolean> {
    try {
      const u = new URL(urlStr);
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) return true;
      const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (!h || h === 'localhost' || h.endsWith('.localhost')) return true;
      if (net.isIP(h)) return isBlockedIconIp(h);
      if (isBlockedIconIp(h)) return true;
      if (!opts.fetchImpl || opts.dnsLookup) {
        const lookup = opts.dnsLookup ?? ((host: string) => dns.lookup(host, { all: true }));
        const records = await lookup(h);
        if (!records.length || records.some((r) => isBlockedIconIp(r.address))) return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  async function fetchBuffer(url: string, checkHost = false): Promise<{ buf: Buffer; type: string }> {
    if (opts.offline) throw new Error('offline');
    let cur = url;
    let res: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      if (checkHost && (await isBlockedIconHost(cur))) throw new Error('icon_url');
      res = await doFetch(cur, { redirect: checkHost ? 'manual' : 'follow', signal: AbortSignal.timeout(12_000), headers: { Accept: 'image/svg+xml,image/*;q=0.8,*/*;q=0.5', 'User-Agent': 'vigiarr' } });
      if (checkHost && res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        try { await res.body?.cancel(); } catch { /* ignore */ }
        if (!loc) break;
        cur = new URL(loc, cur).toString();
        continue;
      }
      break;
    }
    if (!res || !res.ok) throw new Error(`icon_http_${res?.status ?? 0}`);
    const cl = Number(res.headers.get('content-length') ?? '0');
    if (Number.isFinite(cl) && cl > MAX_BYTES) throw new Error('icon_size');
    let buf: Buffer;
    if (res.body && typeof (res.body as any).getReader === 'function') {
      const reader = (res.body as ReadableStream<Uint8Array>).getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > MAX_BYTES) {
              await reader.cancel().catch(() => undefined);
              throw new Error('icon_size');
            }
            chunks.push(Buffer.from(value));
          }
        }
      } finally {
        reader.releaseLock();
      }
      buf = Buffer.concat(chunks, total);
    } else {
      buf = Buffer.from(await res.arrayBuffer());
    }
    if (!buf.length || buf.length > MAX_BYTES) throw new Error('icon_size');
    return { buf, type: (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() };
  }

  const looksLikeImage = (type: string, name: string, buf: Buffer) => type.startsWith('image/') || (/\.svg$/i.test(name) && buf.subarray(0, 1024).toString('utf8').includes('<svg'));

  function write(name: string, buf: Buffer): string {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), buf);
    return name;
  }

  async function downloadSlug(slug: string): Promise<string> {
    if (!SLUG.test(slug)) throw new Error('icon_slug');
    const name = `${slug}.svg`;
    const { buf, type } = await fetchBuffer(`${CDN}/svg/${name}`);
    if (!looksLikeImage(type, name, buf)) throw new Error('icon_type');
    return write(name, buf);
  }

  async function downloadUrl(url: string): Promise<string> {
    if (await isBlockedIconHost(url)) throw new Error('icon_url');
    const u = new URL(url);
    const { buf, type } = await fetchBuffer(url, true);
    if (!looksLikeImage(type, u.pathname, buf)) throw new Error('icon_type');
    const ext = EXT_BY_TYPE[type] ?? (EXT_BY(u.pathname) in TYPE_BY_EXT ? EXT_BY(u.pathname) : 'svg');
    return write(`u-${hash(url)}.${ext}`, buf);
  }

  return {
    search,
    localUrl,
    ensure(image) {
      if (opts.offline) return;
      const slug = iconSlug(image);
      if (!SLUG.test(slug)) return;
      const name = `${slug}.svg`;
      if (exists(name) || inFlight.has(name)) return;
      inFlight.add(name);
      void downloadSlug(slug).catch(() => undefined).finally(() => inFlight.delete(name));
    },
    downloadSlug,
    downloadUrl,
    file(name) {
      if (!FILE.test(name)) return null;
      const path = join(dir, name);
      if (!existsSync(path)) return null;
      return { path, type: TYPE_BY_EXT[EXT_BY(name)] ?? 'application/octet-stream' };
    },
  };
}
