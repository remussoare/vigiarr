import type { ServiceId } from '@vigiarr/shared';

export interface ProviderModelsResult {
  ok: boolean;
  models: string[];
  /** The one Vigiarr uses if you choose none (the most recent of the lightweight tier). */
  recommended?: string;
  error?: string;
  source: 'api' | 'fallback';
}

/**
 * Latest real lists from each provider (per provider and URL). There are no made-up lists:
 * until the provider responds, there are no models and no recommended one.
 */
const known = new Map<string, string[]>();
export function knownModels(service: string): string[] {
  for (const [k, v] of known) if (k.startsWith(`${service}|`)) return v;
  return [];
}

/** OpenAI models that are not suitable for chat. */
const NOT_CHAT = /embedding|whisper|tts|dall-e|moderation|image|audio|realtime|transcribe|search|babbage|davinci|computer-use/i;

/** Lightweight tier of each provider (cheap and fast, enough to generate rules). */
const LIGHT: Record<string, RegExp> = {
  claude: /haiku/i,
  gemini: /flash/i,
  openai: /mini/i,
  openrouter: /haiku|flash|mini/i,
};
const UNSTABLE = /lite|preview|exp|tts|image|live|thinking|nano/i;

/** Numeric version of a model name ("claude-haiku-5-5" → [5,5]) to pick the most recent one. */
function versionOf(id: string): number[] {
  return (id.match(/\d+(?:\.\d+)?/g) ?? []).flatMap((x) => x.split('.').map(Number)).filter((n) => n < 1000);
}
function newer(a: string, b: string): number {
  const va = versionOf(a);
  const vb = versionOf(b);
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (vb[i] ?? -1) - (va[i] ?? -1);
    if (d) return d;
  }
  return a.localeCompare(b);
}

/**
 * Default model chosen from the provider's real list: the most recent of its lightweight tier.
 * This way no hardcoded name is left in the code to go stale. Ollama: the first one installed.
 */
export function pickDefaultModel(service: string, models: string[]): string | undefined {
  if (!models.length) return undefined;
  const light = LIGHT[service];
  if (!light) return models[0];
  const candidates = models.filter((m) => light.test(m) && !UNSTABLE.test(m)).sort(newer);
  return candidates[0] ?? [...models].sort(newer)[0];
}

async function fetchWithSameOriginAuth(
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<Response> {
  const hasAuth = Object.entries(headers).some(
    ([k, v]) => Boolean(v) && ['authorization', 'x-api-key', 'x-plex-token', 'x-goog-api-key'].includes(k.toLowerCase()),
  );
  if (!hasAuth) {
    return fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  }
  const baseOrigin = new URL(url).origin;
  let currentUrl = url;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetchImpl(currentUrl, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return res;
      const nextUrl = new URL(loc, currentUrl);
      if (nextUrl.origin !== baseOrigin) return res;
      currentUrl = nextUrl.toString();
      continue;
    }
    return res;
  }
  throw new Error('too_many_redirects');
}

async function fetchModelsRaw(
  service: ServiceId,
  conn: { url: string; apiKey: string | null },
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 7000,
): Promise<ProviderModelsResult> {
  const fallbacks: string[] = [];
  if (!conn.url) {
    return { ok: false, models: fallbacks, error: 'url_missing', source: 'fallback' };
  }

  const cleanUrl = conn.url.replace(/\/+$/, '');
  const k = conn.apiKey || '';

  try {
    if (service === 'ollama') {
      const ep = `${cleanUrl}/api/tags`;
      const res = await fetchImpl(ep, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { models?: Array<{ name: string }> };
      const names = (body.models || []).map((m) => m.name.replace(/:latest$/, ''));
      return { ok: true, models: names.length > 0 ? names : fallbacks, source: names.length > 0 ? 'api' : 'fallback' };
    }

    // OpenCode Go speaks the OpenAI protocol.
    if (service === 'openai' || service === 'opencode') {
      const ep = cleanUrl.endsWith('/v1') ? `${cleanUrl}/models` : `${cleanUrl}/v1/models`;
      const headers: Record<string, string> = {};
      if (k) headers.Authorization = `Bearer ${k}`;
      const res = await fetchWithSameOriginAuth(ep, headers, fetchImpl, timeoutMs);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { data?: Array<{ id: string }> };
      const ids = (body.data || []).map((m) => m.id).filter((id) => !NOT_CHAT.test(id)).sort(newer);
      return { ok: true, models: ids.length > 0 ? ids : fallbacks, source: ids.length > 0 ? 'api' : 'fallback' };
    }

    if (service === 'claude') {
      const ep = cleanUrl.endsWith('/v1') ? `${cleanUrl}/models` : `${cleanUrl}/v1/models`;
      const headers: Record<string, string> = { 'anthropic-version': '2023-06-01' };
      if (k) headers['x-api-key'] = k;
      const res = await fetchWithSameOriginAuth(ep, headers, fetchImpl, timeoutMs);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { data?: Array<{ id: string }> };
      const ids = (body.data || []).map((m) => m.id);
      return { ok: true, models: ids.length > 0 ? ids : fallbacks, source: ids.length > 0 ? 'api' : 'fallback' };
    }

    if (service === 'gemini') {
      const ep = cleanUrl.endsWith('/v1beta') ? `${cleanUrl}/models` : `${cleanUrl}/v1beta/models`;
      const res = await fetchWithSameOriginAuth(ep, k ? { 'x-goog-api-key': k } : {}, fetchImpl, timeoutMs);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { models?: Array<{ name: string; supportedGenerationMethods?: string[] }> };
      const ids = (body.models || [])
        .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => m.name.replace(/^models\//, ''))
        .filter((name) => !name.includes('embedding') && !name.includes('aqa'));
      return { ok: true, models: ids.length > 0 ? ids : fallbacks, source: ids.length > 0 ? 'api' : 'fallback' };
    }

    if (service === 'openrouter') {
      const ep = cleanUrl.endsWith('/v1') ? `${cleanUrl}/models` : `${cleanUrl}/v1/models`;
      const headers: Record<string, string> = { 'HTTP-Referer': 'https://vigiarr.local', 'X-Title': 'Vigiarr' };
      if (k) headers.Authorization = `Bearer ${k}`;
      const res = await fetchWithSameOriginAuth(ep, headers, fetchImpl, timeoutMs);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { data?: Array<{ id: string }> };
      const ids = (body.data || []).map((m) => m.id);
      return { ok: true, models: ids.length > 0 ? ids : fallbacks, source: ids.length > 0 ? 'api' : 'fallback' };
    }

    return { ok: true, models: fallbacks, source: 'fallback' };
  } catch (err) {
    return {
      ok: false,
      models: fallbacks,
      error: (err as Error).message || 'fetch_failed',
      source: 'fallback',
    };
  }
}

/** Real list of the provider's models and its recommended one; empty if there is no connection or it fails. */
export async function fetchProviderModels(
  service: ServiceId,
  conn: { url: string; apiKey: string | null },
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 7000,
): Promise<ProviderModelsResult> {
  const r = await fetchModelsRaw(service, conn, fetchImpl, timeoutMs);
  if (r.source !== 'api' || !r.models.length) return { ...r, models: [], recommended: undefined };
  for (const k of known.keys()) if (k.startsWith(`${service}|`)) known.delete(k);
  known.set(`${service}|${conn.url}`, r.models);
  return { ...r, recommended: pickDefaultModel(service, r.models) };
}
