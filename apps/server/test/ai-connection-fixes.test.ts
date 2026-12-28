import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeApp } from './helpers.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import { saveConnection, recordProbe, listConnections } from '../src/connections/store.js';
import { probe } from '../src/connections/probes.js';
import { fetchProviderModels, pickDefaultModel } from '../src/connections/models.js';
import { getAiStatus } from '../src/rules/ai.js';

type Call = { url: string; headers: Record<string, string> };
function spyFetch(handler: (url: string) => { status?: number; body?: unknown } = () => ({ body: {} })) {
  const calls: Call[] = [];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    const r = handler(String(url));
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  });
  return { calls, f: f as unknown as typeof fetch };
}

async function admin() {
  const { app, deps } = await makeApp();
  deps.alertsRealtime?.stop();
  await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
  return { app, deps, cookie: await adminCookie(app) };
}

afterEach(() => vi.unstubAllGlobals());

describe('AI connection: tests and models', () => {
  it('testing with another URL does not send the saved key to that URL', async () => {
    const { app, deps, cookie } = await admin();
    saveConnection(deps.db, deps.config.secretKey, 'openai', { url: 'https://api.openai.com', apiKey: 'sk-guardada' });
    const spy = spyFetch(() => ({ body: { data: [] } }));
    vi.stubGlobal('fetch', spy.f);
    for (const route of ['test', 'models']) {
      await app.inject({ method: 'POST', url: `/api/admin/connections/openai/${route}`, headers: { cookie }, payload: { url: 'https://otro-servidor.example' } });
    }
    const leaked = spy.calls.filter((c) => c.url.startsWith('https://otro-servidor.example') && JSON.stringify(c.headers).includes('sk-guardada'));
    expect(spy.calls.length).toBeGreaterThan(0);
    expect(leaked).toEqual([]);
  });

  it('a test URL that is not http(s) or carries credentials is rejected', async () => {
    const { app, cookie } = await admin();
    for (const url of ['file:///etc/passwd', 'http://user:pass@host']) {
      const r = await app.inject({ method: 'POST', url: '/api/admin/connections/openai/test', headers: { cookie }, payload: { url } });
      expect(r.statusCode).toBe(400);
    }
  });

  it('testing unsaved data does not change the state of the saved connection', async () => {
    const { app, deps, cookie } = await admin();
    saveConnection(deps.db, deps.config.secretKey, 'openai', { url: 'https://api.openai.com', apiKey: 'sk-mala' });
    recordProbe(deps.db, 'openai', { ok: false, detail: 'clave de API incorrecta (401)' }, 1);
    vi.stubGlobal('fetch', spyFetch(() => ({ body: { data: [{ id: 'gpt-x' }] } })).f);
    await app.inject({ method: 'POST', url: '/api/admin/connections/openai/test', headers: { cookie }, payload: { apiKey: 'sk-otra' } });
    expect(listConnections(deps.db, deps.config.secretKey).find((c) => c.service === 'openai')!.lastStatus).toBe('error');
  });

  it('OpenRouter with a bad key does not give OK (an endpoint that requires a key is tested)', async () => {
    const spy = spyFetch((url) => (url.endsWith('/models') ? { body: { data: [{ id: 'x' }] } } : { status: 401 }));
    const r = await probe('openrouter', { url: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-mala' }, spy.f);
    expect(r.ok).toBe(false);
  });

  it('the Gemini key goes in the header, never in the URL', async () => {
    const spy = spyFetch(() => ({ body: { models: [] } }));
    await probe('gemini', { url: 'https://generativelanguage.googleapis.com', apiKey: 'AIza-secreta' }, spy.f);
    await fetchProviderModels('gemini', { url: 'https://generativelanguage.googleapis.com', apiKey: 'AIza-secreta' }, spy.f);
    expect(spy.calls.every((c) => !c.url.includes('AIza-secreta'))).toBe(true);
    expect(spy.calls.every((c) => c.headers['x-goog-api-key'] === 'AIza-secreta')).toBe(true);
  });

  it('the OpenAI list only brings chat models', async () => {
    const ids = ['gpt-5-mini', 'text-embedding-3-small', 'whisper-1', 'tts-1', 'dall-e-3', 'omni-moderation-latest', 'gpt-5'];
    const r = await fetchProviderModels('openai', { url: 'https://api.openai.com', apiKey: 'k' }, spyFetch(() => ({ body: { data: ids.map((id) => ({ id })) } })).f);
    expect(r.models.sort()).toEqual(['gpt-5', 'gpt-5-mini']);
  });

  it('the default model comes from the provider list (the most recent of the light tier)', () => {
    expect(pickDefaultModel('claude', ['claude-opus-5-5', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5'])).toBe('claude-haiku-5-5');
    expect(pickDefaultModel('gemini', ['gemini-2.0-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-flash-preview-09'])).toBe('gemini-2.5-flash');
    expect(pickDefaultModel('openai', ['gpt-4o-mini', 'gpt-5', 'gpt-5-mini'])).toBe('gpt-5-mini');
    expect(pickDefaultModel('ollama', ['qwen2.5:7b', 'llama3.2'])).toBe('qwen2.5:7b');
    expect(pickDefaultModel('claude', [])).toBeUndefined();
  });
});

describe('AI connection: active provider', () => {
  it('"automatic" does not pick a provider whose last test failed', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'ollama', { url: 'http://ollama:11434' });
    recordProbe(deps.db, 'ollama', { ok: false, detail: 'timeout' }, 1);
    saveConnection(deps.db, deps.config.secretKey, 'claude', { url: 'https://api.anthropic.com', apiKey: 'sk-ant' });
    expect(getAiStatus(deps).activeProvider).toBe('claude');
  });

  it('a cloud provider without a key does not count as configured', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'claude', { url: 'https://api.anthropic.com' });
    expect(getAiStatus(deps).claudeConfigured).toBe(false);
    expect(getAiStatus(deps).activeProvider).toBe('offline');
  });

  it('the model chosen for one provider is not used with another', async () => {
    const { app, deps, cookie } = await admin();
    saveConnection(deps.db, deps.config.secretKey, 'claude', { url: 'https://api.anthropic.com', apiKey: 'sk-ant' });
    await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie }, payload: { aiProvider: 'ollama', aiModel: 'llama3.2' } });
    await app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { cookie }, payload: { aiProvider: 'claude' } });
    const st = getAiStatus(deps);
    expect(st.activeProvider).toBe('claude');
    expect(st.model).not.toBe('llama3.2');
    expect(st.customModel).toBe('');
  });
});

describe('Models: none until connected', () => {
  it('without a URL or if the provider fails, the model list is empty (nothing made up)', async () => {
    expect((await fetchProviderModels('claude', { url: '', apiKey: null })).models).toEqual([]);
    const failing = spyFetch(() => ({ status: 401 }));
    expect((await fetchProviderModels('claude', { url: 'https://api.anthropic.com', apiKey: 'k' }, failing.f)).models).toEqual([]);
  });

  it('the recommended one only exists after loading the real provider list', async () => {
    const { app, deps, cookie } = await admin();
    saveConnection(deps.db, deps.config.secretKey, 'claude', { url: 'https://api.anthropic.com', apiKey: 'sk-ant' });
    recordProbe(deps.db, 'claude', { ok: true, detail: 'ok' }, 1);
    const { saveSettings } = await import('../src/settings/store.js');
    saveSettings(deps.db, { aiProvider: 'claude' });
    expect(getAiStatus(deps).defaultModel).toBe('');
    vi.stubGlobal('fetch', spyFetch(() => ({ body: { data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-haiku-5-5' }] } })).f);
    const r = await app.inject({ method: 'GET', url: '/api/admin/connections/claude/models', headers: { cookie } });
    expect(r.json()).toMatchObject({ models: ['claude-sonnet-5-5', 'claude-haiku-5-5'], recommended: 'claude-haiku-5-5' });
    expect(getAiStatus(deps).defaultModel).toBe('claude-haiku-5-5');
  });
});
