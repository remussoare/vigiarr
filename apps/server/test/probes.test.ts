import { describe, it, expect } from 'vitest';
import { probe } from '../src/connections/probes.js';

function fakeFetch(status = 200, body: unknown = {}) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('test connection', () => {
  it.each([
    ['seerr', 'http://s:5055/api/v1/status', 'X-Api-Key', 'k'],
    ['radarr', 'http://s:5055/api/v3/system/status', 'X-Api-Key', 'k'],
    ['sonarr', 'http://s:5055/api/v3/system/status', 'X-Api-Key', 'k'],
    ['jellyfin', 'http://s:5055/System/Info', 'Authorization', 'MediaBrowser Token="k"'],
    ['plex', 'http://s:5055/identity', 'X-Plex-Token', 'k'],
  ] as const)('%s calls the right URL and header', async (svc, url, header, value) => {
    const { f, calls } = fakeFetch(200, { version: '5.1' });
    const r = await probe(svc, { url: 'http://s:5055/', apiKey: 'k' }, f);
    expect(r.ok).toBe(true);
    expect(calls[0].url).toBe(url);
    expect(calls[0].headers[header]).toBe(value);
  });

  it('glances without a key', async () => {
    const { f, calls } = fakeFetch();
    expect((await probe('glances', { url: 'http://g:61208', apiKey: null }, f)).ok).toBe(true);
    expect(calls[0].url).toBe('http://g:61208/api/4/status');
  });

  it('glances falls back to /api/5/status when /api/4/status returns 404', async () => {
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(String(url));
      if (String(url).endsWith('/api/4/status')) return new Response('Not Found', { status: 404 });
      return new Response(JSON.stringify({ version: '5.0.0.1' }), { status: 200 });
    }) as unknown as typeof fetch;
    const res = await probe('glances', { url: 'http://g5:61208', apiKey: null }, f);
    expect(res).toEqual({ ok: true, detail: '5.0.0.1' });
    expect(urls).toEqual(['http://g5:61208/api/4/status', 'http://g5:61208/api/5/status']);
  });

  it('radarr returns the version in detail', async () => {
    const { f } = fakeFetch(200, { version: '5.14.0' });
    expect(await probe('radarr', { url: 'http://r', apiKey: 'k' }, f)).toEqual({ ok: true, detail: '5.14.0' });
  });

  it('HTTP 401 → error', async () => {
    const { f } = fakeFetch(401);
    expect(await probe('radarr', { url: 'http://r', apiKey: 'k' }, f)).toEqual({ ok: false, detail: 'HTTP 401' });
  });

  it('timeout → error', async () => {
    const slow = ((_: string, init?: RequestInit) =>
      new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))))) as unknown as typeof fetch;
    expect(await probe('radarr', { url: 'http://r', apiKey: 'k' }, slow, 50)).toEqual({ ok: false, detail: 'timeout' });
  });
});

describe('test Home Assistant', () => {
  it('GET /api/ with Bearer and detail with the version from /api/config', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(JSON.stringify(String(url).endsWith('/api/config') ? { version: '2026.9.4' } : { message: 'API running.' }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await probe('homeassistant', { url: 'http://ha:8123/', apiKey: 'tok' }, f);
    expect(r).toEqual({ ok: true, detail: 'HA 2026.9.4' });
    expect(calls[0].url).toBe('http://ha:8123/api/');
    expect(calls[0].headers.Authorization).toBe('Bearer tok');
    expect(calls[1].url).toBe('http://ha:8123/api/config');
  });

  it('401 → wrong token', async () => {
    const { f } = fakeFetch(401);
    expect(await probe('homeassistant', { url: 'http://ha:8123', apiKey: 'mal' }, f)).toEqual({ ok: false, detail: 'wrong token (401)' });
  });

  it('timeout → error', async () => {
    const slow = ((_: string, init?: RequestInit) =>
      new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))))) as unknown as typeof fetch;
    expect(await probe('homeassistant', { url: 'http://ha:8123', apiKey: 'tok' }, slow, 50)).toEqual({ ok: false, detail: 'timeout' });
  });
});

describe('test Ollama (Local AI)', () => {
  it('GET /api/tags returns available models', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(JSON.stringify({ models: [{ name: 'llama3.2:latest' }, { name: 'mistral:latest' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await probe('ollama', { url: 'http://localhost:11434', apiKey: null }, f);
    expect(r).toEqual({ ok: true, detail: 'Ollama (llama3.2, mistral)' });
    expect(calls[0].url).toBe('http://localhost:11434/api/tags');
  });

  it('HTTP error → detail with status', async () => {
    const { f } = fakeFetch(502);
    expect(await probe('ollama', { url: 'http://localhost:11434', apiKey: null }, f)).toEqual({ ok: false, detail: 'HTTP 502' });
  });
});

describe('test OpenAI / Compatible', () => {
  it('GET /models or /v1/models with Bearer', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4o' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await probe('openai', { url: 'https://api.openai.com/v1', apiKey: 'sk-test' }, f);
    expect(r).toEqual({ ok: true, detail: 'API OK (2 models)' });
    expect(calls[0].url).toBe('https://api.openai.com/v1/models');
    expect(calls[0].headers.Authorization).toBe('Bearer sk-test');
  });

  it('401 → wrong API key', async () => {
    const { f } = fakeFetch(401);
    expect(await probe('openai', { url: 'https://api.openai.com/v1', apiKey: 'sk-bad' }, f)).toEqual({
      ok: false,
      detail: 'wrong API key (401)',
    });
  });
});

describe('test Anthropic Claude', () => {
  it('GET /v1/models with x-api-key and anthropic-version', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(JSON.stringify({ data: [{ id: 'claude-3-5-sonnet-20241022' }, { id: 'claude-3-5-haiku-20241022' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await probe('claude', { url: 'https://api.anthropic.com/v1', apiKey: 'sk-ant-test' }, f);
    expect(r).toEqual({ ok: true, detail: 'Claude OK (2 models)' });
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/models');
    expect(calls[0].headers['x-api-key']).toBe('sk-ant-test');
    expect(calls[0].headers['anthropic-version']).toBe('2023-06-01');
  });

  it('401 → wrong API key', async () => {
    const { f } = fakeFetch(401);
    expect(await probe('claude', { url: 'https://api.anthropic.com/v1', apiKey: 'bad' }, f)).toEqual({
      ok: false,
      detail: 'wrong API key (401)',
    });
  });
});

describe('test Google Gemini', () => {
  it('GET /v1beta/models with x-goog-api-key', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(JSON.stringify({ models: [{ name: 'models/gemini-1.5-flash' }, { name: 'models/gemini-1.5-pro' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await probe('gemini', { url: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'AIza-test' }, f);
    expect(r).toEqual({ ok: true, detail: 'Gemini OK (2 models)' });
    expect(calls[0].url).not.toContain('AIza-test'); // the key only in the header
    expect(calls[0].headers['x-goog-api-key']).toBe('AIza-test');
  });

  it('400 or 403 → wrong key or no permissions', async () => {
    const { f } = fakeFetch(403);
    expect(await probe('gemini', { url: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'bad' }, f)).toEqual({
      ok: false,
      detail: 'wrong API key or missing permissions',
    });
  });
});

describe('test OpenRouter', () => {
  it('GET /key (requires a valid key) with Bearer and attribution headers', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(JSON.stringify({ data: [{ id: 'anthropic/claude-3.5-haiku' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await probe('openrouter', { url: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-test' }, f);
    expect(r).toEqual({ ok: true, detail: 'OpenRouter OK' });
    expect(calls[0].url).toBe('https://openrouter.ai/api/v1/key');
    expect(calls[0].headers.Authorization).toBe('Bearer sk-or-test');
    expect(calls[0].headers['HTTP-Referer']).toBe('https://vigiarr.local');
  });

  it('401 → wrong API key', async () => {
    const { f } = fakeFetch(401);
    expect(await probe('openrouter', { url: 'https://openrouter.ai/api/v1', apiKey: 'bad' }, f)).toEqual({
      ok: false,
      detail: 'wrong API key (401)',
    });
  });
});
