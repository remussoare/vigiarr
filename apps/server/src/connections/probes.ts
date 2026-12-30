import { t } from '../i18n/index.js';
import { request } from 'node:http';
import type { ServiceId } from '@vigiarr/shared';
import { transmissionRpcUrl } from '../media/adapters/transmission.js';
import { loginQbittorrent, parseQbittorrentCredentials } from '../media/adapters/qbittorrent.js';
import { probeAdguard, probePihole, probeTailscale, probeWgEasy } from '../server/network/dns-vpn.js';
import { probeMqtt } from '../casa/mqtt-client.js';

export const DOCKER_SOCKET = '/var/run/docker.sock';
type Conn = { url: string; apiKey: string | null };
export type ProbeResult = { ok: boolean; detail: string };

function target(service: ServiceId, c: Conn): { path: string; headers: Record<string, string> } {
  const k = c.apiKey ?? '';
  switch (service) {
    case 'seerr':
      return { path: '/api/v1/status', headers: { 'X-Api-Key': k } };
    case 'radarr':
    case 'sonarr':
      return { path: '/api/v3/system/status', headers: { 'X-Api-Key': k } };
    case 'prowlarr':
      return { path: '/api/v1/system/status', headers: { 'X-Api-Key': k } };
    case 'sabnzbd': {
      const qs = new URLSearchParams({ mode: 'version', output: 'json' });
      if (k) qs.set('apikey', k);
      return { path: `/api?${qs.toString()}`, headers: {} };
    }
    case 'qbittorrent':
      return { path: '/api/v2/app/version', headers: {} };
    case 'jellyfin':
      return { path: '/System/Info', headers: { Authorization: `MediaBrowser Token="${k}"` } };
    case 'plex':
      return { path: '/identity', headers: { 'X-Plex-Token': k, Accept: 'application/json' } };
    case 'glances':
      return { path: '/api/4/status', headers: {} };
    case 'transmission': {
      const h: Record<string, string> = {};
      if (k) h.Authorization = `Basic ${Buffer.from(k).toString('base64')}`;
      return { path: '/transmission/rpc', headers: h };
    }
    case 'homeassistant':
      return { path: '/api/', headers: { Authorization: `Bearer ${k}` } };
    case 'ollama': {
      const h: Record<string, string> = {};
      if (k) h.Authorization = `Bearer ${k}`;
      return { path: '/api/tags', headers: h };
    }
    case 'opencode':
    case 'openai': {
      const h: Record<string, string> = {};
      if (k) h.Authorization = `Bearer ${k}`;
      const endsWithV1 = c.url.replace(/\/+$/, '').endsWith('/v1');
      return { path: endsWithV1 ? '/models' : '/v1/models', headers: h };
    }
    case 'claude': {
      const h: Record<string, string> = {
        'anthropic-version': '2023-06-01',
      };
      if (k) h['x-api-key'] = k;
      const endsWithV1 = c.url.replace(/\/+$/, '').endsWith('/v1');
      return { path: endsWithV1 ? '/models' : '/v1/models', headers: h };
    }
    case 'gemini': {
      const h: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (k) h['x-goog-api-key'] = k;
      const endsWithV1Beta = c.url.replace(/\/+$/, '').endsWith('/v1beta');
      // Key only in the header: in the URL it would end up in proxy logs.
      return { path: endsWithV1Beta ? '/models' : '/v1beta/models', headers: h };
    }
    case 'openrouter': {
      const h: Record<string, string> = {
        'HTTP-Referer': 'https://vigiarr.local',
        'X-Title': 'Vigiarr',
      };
      if (k) h.Authorization = `Bearer ${k}`;
      const endsWithV1 = c.url.replace(/\/+$/, '').endsWith('/v1');
      // /models is public: /key requires a valid key.
      return { path: endsWithV1 ? '/key' : '/v1/key', headers: h };
    }
    case 'cleanuparr':
      // No Swagger or loose endpoints: the only thing it exposes is /api/v2/stats, with the key in X-Api-Key.
      return { path: '/api/v2/stats', headers: { 'X-Api-Key': k } };
    default:
      return { path: '/', headers: {} };
  }
}

function dockerPing(timeoutMs: number): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const req = request({ socketPath: DOCKER_SOCKET, path: '/_ping', timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200 ? { ok: true, detail: 'OK' } : { ok: false, detail: `HTTP ${res.statusCode}` });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, detail: 'timeout' }); });
    req.on('error', (e: NodeJS.ErrnoException) => resolve({ ok: false, detail: e.code === 'ENOENT' || e.code === 'EACCES' ? t('connections.probe.dockerSocket', { code: String(e.code) }) : e.message }));
    req.end();
  });
}

export async function probe(service: ServiceId, conn: Conn, fetchImpl: typeof fetch = fetch, timeoutMs = 5000): Promise<ProbeResult> {
  if (service === 'docker') return dockerPing(timeoutMs);
  if (service === 'adguard') return probeAdguard(conn, fetchImpl, timeoutMs);
  if (service === 'pihole') return probePihole(conn, fetchImpl, timeoutMs);
  if (service === 'wg_easy') return probeWgEasy(conn, fetchImpl, timeoutMs);
  if (service === 'tailscale') return probeTailscale(conn, fetchImpl, timeoutMs);
  if (service === 'mqtt') return probeMqtt(conn.url, conn.apiKey, Math.min(timeoutMs, 4000));
  if (service === 'qbittorrent') {
    const base = conn.url.replace(/\/+$/, '');
    try {
      let cookie: string | null = null;
      if (parseQbittorrentCredentials(conn.apiKey)) {
        const login = await loginQbittorrent(conn, fetchImpl);
        if (!login.ok) {
          if (login.badCredentials) return { ok: false, detail: t('connections.probe.badCredentials') };
          return { ok: false, detail: login.status ? `HTTP ${login.status}` : t('connections.probe.badCredentials') };
        }
        cookie = login.cookie;
      }
      const headers: Record<string, string> = { Referer: base };
      if (cookie) headers.Cookie = cookie;
      const res = await fetchImpl(`${base}/api/v2/app/version`, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'manual',
      });
      if (res.status === 401 || res.status === 403) return { ok: false, detail: `HTTP ${res.status}` };
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      const version = (await res.text().catch(() => '')).trim();
      return { ok: true, detail: version || 'OK' };
    } catch (e) {
      const err = e as Error & { cause?: { code?: string } };
      if (err.name === 'TimeoutError' || err.name === 'AbortError') return { ok: false, detail: 'timeout' };
      return { ok: false, detail: err.cause?.code ?? err.message };
    }
  }
  const { path, headers } = target(service, conn);
  const url = service === 'transmission' ? transmissionRpcUrl(conn.url) : conn.url.replace(/\/+$/, '') + path;
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    if (service === 'transmission' && (res.status === 409 || res.status === 200)) {
      return { ok: true, detail: 'OK' };
    }
    if (service === 'sabnzbd') {
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      try {
        const body = (await res.json()) as { version?: string; status?: boolean; error?: string };
        if (body.status === false || body.error) {
          return { ok: false, detail: body.error || t('connections.probe.badApiKey', { status: 401 }) };
        }
        return { ok: true, detail: body.version ? `SABnzbd ${body.version}` : 'OK' };
      } catch {
        return { ok: true, detail: 'OK' };
      }
    }
    if (service === 'ollama') {
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      try {
        const body = (await res.json()) as { models?: Array<{ name: string }> };
        if (Array.isArray(body.models) && body.models.length > 0) {
          const names = body.models.map((m) => m.name.replace(/:latest$/, '')).slice(0, 3).join(', ');
          return { ok: true, detail: `Ollama (${names})` };
        }
        return { ok: true, detail: 'Ollama OK' };
      } catch {
        return { ok: true, detail: 'Ollama OK' };
      }
    }
    if (service === 'openai' || service === 'opencode') {
      if (res.status === 401 || res.status === 403) return { ok: false, detail: t('connections.probe.badApiKey', { status: 401 }) };
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      try {
        const body = (await res.json()) as { data?: Array<{ id: string }> };
        const count = Array.isArray(body.data) ? body.data.length : 0;
        return { ok: true, detail: count > 0 ? t('connections.probe.okModels', { name: 'API', count }) : 'API OK' };
      } catch {
        return { ok: true, detail: 'API OK' };
      }
    }
    if (service === 'claude') {
      if (res.status === 401) return { ok: false, detail: t('connections.probe.badApiKey', { status: 401 }) };
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      try {
        const body = (await res.json()) as { data?: Array<{ id: string }> };
        const count = Array.isArray(body.data) ? body.data.length : 0;
        return { ok: true, detail: count > 0 ? t('connections.probe.okModels', { name: 'Claude', count }) : 'Claude OK' };
      } catch {
        return { ok: true, detail: 'Claude OK' };
      }
    }
    if (service === 'gemini') {
      if (res.status === 400 || res.status === 403) return { ok: false, detail: t('connections.probe.badApiKeyOrPermissions') };
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      try {
        const body = (await res.json()) as { models?: Array<{ name: string }> };
        const count = Array.isArray(body.models) ? body.models.length : 0;
        return { ok: true, detail: count > 0 ? t('connections.probe.okModels', { name: 'Gemini', count }) : 'Gemini OK' };
      } catch {
        return { ok: true, detail: 'Gemini OK' };
      }
    }
    if (service === 'openrouter') {
      if (res.status === 401 || res.status === 403) return { ok: false, detail: t('connections.probe.badApiKey', { status: 401 }) };
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      return { ok: true, detail: 'OpenRouter OK' };
    }
    if (service === 'homeassistant') {
      if (res.status === 401) return { ok: false, detail: t('connections.probe.badToken', { status: 401 }) };
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      try {
        const cfg = await fetchImpl(conn.url.replace(/\/+$/, '') + '/api/config', { headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
        const v = ((await cfg.json()) as { version?: string }).version;
        return { ok: true, detail: v ? `HA ${v}` : 'OK' };
      } catch {
        return { ok: true, detail: 'OK' };
      }
    }
    if (service === 'glances' && res.status === 404) {
      const v5 = await fetchImpl(conn.url.replace(/\/+$/, '') + '/api/5/status', { headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
      if (v5.ok) {
        let detail = 'API v5';
        try {
          const body = (await v5.json()) as { version?: string };
          if (body.version) detail = body.version;
        } catch {
          /* non-JSON 2xx is fine */
        }
        return { ok: true, detail };
      }
      return { ok: false, detail: `HTTP ${v5.status}` };
    }
    if (service === 'cleanuparr' && (res.status === 401 || res.status === 403)) return { ok: false, detail: t('connections.probe.badApiKey', { status: res.status }) };
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
    let detail = 'OK';
    try {
      const body = (await res.json()) as { version?: string; Version?: string };
      detail = body.version ?? body.Version ?? 'OK';
    } catch {
      /* response without JSON: a 2xx is enough */
    }
    return { ok: true, detail };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return { ok: false, detail: 'timeout' };
    return { ok: false, detail: err.cause?.code ?? err.message };
  }
}
