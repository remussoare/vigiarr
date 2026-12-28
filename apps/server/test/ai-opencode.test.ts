import { describe, it, expect, vi } from 'vitest';
import { makeApp } from './helpers.js';
import { saveConnection, recordProbe } from '../src/connections/store.js';
import { saveSettings } from '../src/settings/store.js';
import { probe } from '../src/connections/probes.js';
import { fetchProviderModels } from '../src/connections/models.js';
import { generateRuleWithAi, getAiStatus } from '../src/rules/ai.js';

const URL = 'https://opencode.ai/zen/go/v1';

describe('OpenCode Go provider', () => {
  it('is tested and lists models like an OpenAI-compatible API, with the Bearer key', async () => {
    const calls: { url: string; auth?: string }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), auth: (init?.headers as Record<string, string>)?.Authorization });
      return new Response(JSON.stringify({ data: [{ id: 'kimi-k2.7' }, { id: 'glm-5.2' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect((await probe('opencode', { url: URL, apiKey: 'oc-key' }, f)).ok).toBe(true);
    const m = await fetchProviderModels('opencode', { url: URL, apiKey: 'oc-key' }, f);
    expect(m.models.sort()).toEqual(['glm-5.2', 'kimi-k2.7']);
    expect(m.recommended).toBeTruthy();
    expect(calls.every((c) => c.url === `${URL}/models` && c.auth === 'Bearer oc-key')).toBe(true);
  });

  it('a bad key does not give OK', async () => {
    const f = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;
    expect((await probe('opencode', { url: URL, apiKey: 'mala' }, f)).ok).toBe(false);
  });

  it('can be chosen and generates rules via /chat/completions', async () => {
    const { deps } = await makeApp();
    deps.alertsRealtime?.stop();
    saveConnection(deps.db, deps.config.secretKey, 'opencode', { url: URL, apiKey: 'oc-key' });
    recordProbe(deps.db, 'opencode', { ok: true, detail: 'ok' }, 1);
    saveSettings(deps.db, { aiProvider: 'opencode' as never });
    expect(getAiStatus(deps).activeProvider).toBe('opencode');
    const posts: string[] = [];
    const sessions: string[] = [];
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return new Response(JSON.stringify({ data: [{ id: 'glm-5.2' }] }), { status: 200 });
      posts.push(String(url));
      sessions.push((init.headers as Record<string, string>)['x-opencode-session']);
      const rule = { name: 'Aviso', trigger: { domain: 'servidor', event: 'disk_threshold', threshold: 90 }, actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }], explanation: 'ok' };
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(rule) } }] }), { status: 200 });
    });
    const res = await generateRuleWithAi('avísame si un disco pasa del 90 %', deps, f as unknown as typeof fetch);
    expect(res.source).toBe('opencode');
    expect(posts).toEqual([`${URL}/chat/completions`]);
    // OpenCode Go requires a stable session id per conversation.
    expect(sessions[0]).toMatch(/^[0-9a-f-]{36}$/);
  });
});
