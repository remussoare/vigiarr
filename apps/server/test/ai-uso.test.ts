import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeApp } from './helpers.js';
import { saveConnection, recordProbe } from '../src/connections/store.js';
import { saveSettings } from '../src/settings/store.js';
import { AiGenerationError, generateRuleWithAi } from '../src/rules/ai.js';
import { estimateAiContext, monthlyAiUsage, recordAiUsage } from '../src/rules/ai-usage.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';

type Svc = 'claude' | 'gemini' | 'openai' | 'openrouter' | 'opencode' | 'ollama';
const URLS: Record<Svc, string> = {
  claude: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com',
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  opencode: 'https://opencode.ai/zen/go/v1',
  ollama: 'http://ollama.local:11434',
};

async function setup(svc: Svc) {
  const { app, deps } = await makeApp();
  deps.alertsRealtime?.stop();
  saveConnection(deps.db, deps.config.secretKey, svc, { url: URLS[svc], apiKey: svc === 'ollama' ? null : 'k' });
  recordProbe(deps.db, svc, { ok: true, detail: 'ok' }, 1);
  saveSettings(deps.db, { aiProvider: svc, aiModel: 'm1', aiModelFor: svc } as never);
  return { app, deps };
}

const rule = (name: string, extra: object = {}) => ({
  name,
  category: 'casa',
  triggers: [{ domain: 'servidor', event: 'disk_threshold', threshold: 90 }],
  actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }],
  ...extra,
});
const OK = JSON.stringify({ rules: [rule('A')], explanation: 'una' });
const BAD = JSON.stringify({ rules: [rule('B', { triggers: [{ domain: 'casa', event: 'state_changed', entityId: 'light.no_existe' }] })], explanation: 'mala' });
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

/** Each provider returns usage in its own way. */
const bodies: Record<Svc, (content: string) => unknown> = {
  claude: (c) => ({ content: [{ type: 'text', text: c }], usage: { input_tokens: 9142, output_tokens: 1208 } }),
  gemini: (c) => ({ candidates: [{ content: { parts: [{ text: c }] } }], usageMetadata: { promptTokenCount: 9142, candidatesTokenCount: 1208, thoughtsTokenCount: 3410 } }),
  openai: (c) => ({ choices: [{ message: { content: c } }], usage: { prompt_tokens: 9142, completion_tokens: 4618, completion_tokens_details: { reasoning_tokens: 3410 } } }),
  openrouter: (c) => ({ choices: [{ message: { content: c } }], usage: { prompt_tokens: 9142, completion_tokens: 1208, cost: 0.0121 } }),
  opencode: (c) => ({ choices: [{ message: { content: c } }], usage: { prompt_tokens: 9142, completion_tokens: 4618, completion_tokens_details: { reasoning_tokens: 3410 } } }),
  ollama: (c) => ({ message: { content: c }, prompt_eval_count: 9142, eval_count: 1208 }),
};

function fake(svc: Svc, contents: string[], sentBodies: unknown[] = []) {
  let n = 0;
  return vi.fn(async (_u: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return json({ data: [{ id: 'm1' }] });
    sentBodies.push(JSON.parse(String(init.body)));
    return json(bodies[svc](contents[Math.min(n++, contents.length - 1)]));
  }) as unknown as typeof fetch;
}

afterEach(() => vi.useRealTimers());

describe('AI: real tokens per provider', () => {
  it.each([
    ['claude', { contextTokens: 9142, outputTokens: 1208, reasoningTokens: 0, totalTokens: 10350 }],
    ['gemini', { contextTokens: 9142, outputTokens: 1208, reasoningTokens: 3410, totalTokens: 13760 }],
    ['openai', { contextTokens: 9142, outputTokens: 1208, reasoningTokens: 3410, totalTokens: 13760 }],
    ['opencode', { contextTokens: 9142, outputTokens: 1208, reasoningTokens: 3410, totalTokens: 13760 }],
    ['ollama', { contextTokens: 9142, outputTokens: 1208, reasoningTokens: 0, totalTokens: 10350 }],
  ] as const)('%s: captures the usage and does not flag it as estimated', async (svc, expected) => {
    const { deps } = await setup(svc);
    const res = await generateRuleWithAi('algo', deps, fake(svc, [OK]));
    expect(res.usage).toMatchObject({ ...expected, calls: 1 });
    expect(res.usage?.estimated).toBeUndefined();
    expect(res.usage?.costUsd).toBeUndefined();
  });

  it('cost: only OpenRouter gives it (asking for usage.include); OpenCode Go and Ollama carry their note; the rest, nothing', async () => {
    const sent: any[] = [];
    const { deps } = await setup('openrouter');
    const r = await generateRuleWithAi('algo', deps, fake('openrouter', [OK], sent));
    expect(sent[0].usage).toEqual({ include: true });
    expect(r.usage?.costUsd).toBeCloseTo(0.0121);
    expect(r.usage?.costNote).toBeUndefined();
    const oc = await generateRuleWithAi('algo', (await setup('opencode')).deps, fake('opencode', [OK]));
    expect(oc.usage?.costNote).toBe('included in your OpenCode Go plan');
    const ol = await generateRuleWithAi('algo', (await setup('ollama')).deps, fake('ollama', [OK]));
    expect(ol.usage?.costNote).toBe('local');
    const cl = await generateRuleWithAi('algo', (await setup('claude')).deps, fake('claude', [OK]));
    expect(cl.usage?.costNote).toBeUndefined();
    expect(cl.usage?.costUsd).toBeUndefined();
  });

  it('adds up the correction call and the calls', async () => {
    const { deps } = await setup('openrouter');
    const res = await generateRuleWithAi('algo', deps, fake('openrouter', [BAD, OK]));
    expect(res.usage).toMatchObject({ calls: 2, contextTokens: 18284, outputTokens: 2416, totalTokens: 20700 });
    expect(res.usage?.costUsd).toBeCloseTo(0.0242);
  });

  it('without provider figures it estimates (characters / 4) and flags it', async () => {
    const { deps } = await setup('opencode');
    const f = vi.fn(async (_u: string, init?: RequestInit) => (init?.method !== 'POST' ? json({ data: [{ id: 'm1' }] }) : json({ choices: [{ message: { content: OK } }] }))) as unknown as typeof fetch;
    const res = await generateRuleWithAi('algo', deps, f);
    expect(res.usage?.estimated).toBe(true);
    expect(res.usage?.contextTokens).toBeGreaterThan(100);
    expect(res.usage?.outputTokens).toBe(Math.ceil(OK.length / 4));
  });

  it('a broken JSON fails with the usage of that call; an HTTP error, with the estimated context', async () => {
    const { deps } = await setup('claude');
    const err1 = await generateRuleWithAi('algo', deps, fake('claude', ['no es json'])).catch((e) => e);
    expect(err1).toBeInstanceOf(AiGenerationError);
    expect(err1.usage).toMatchObject({ contextTokens: 9142, outputTokens: 1208, calls: 1 });
    const f = vi.fn(async (_u: string, init?: RequestInit) => (init?.method !== 'POST' ? json({ data: [{ id: 'm1' }] }) : new Response('{}', { status: 500 }))) as unknown as typeof fetch;
    const err2 = await generateRuleWithAi('algo', deps, f).catch((e) => e);
    expect(err2.usage.contextTokens).toBeGreaterThan(100);
    expect(err2.usage.estimated).toBe(true);
    expect(err2.message).toMatch(/could not process/);
  });
});

describe('AI: monthly total and estimate', () => {
  it('adds up per provider and month; another month starts from zero', async () => {
    const { deps } = await setup('openrouter');
    const u = { contextTokens: 100, outputTokens: 50, reasoningTokens: 0, totalTokens: 150, calls: 1, seconds: 2, costUsd: 0.01 };
    const oct = Date.UTC(2026, 9, 19);
    recordAiUsage(deps, 'openrouter', u, oct);
    recordAiUsage(deps, 'openrouter', u, oct);
    recordAiUsage(deps, 'claude', { ...u, costUsd: undefined }, oct);
    expect(monthlyAiUsage(deps, oct)).toEqual({ month: '2026-10', providers: { openrouter: { tokens: 300, generations: 2, costUsd: 0.02 }, claude: { tokens: 150, generations: 1 } } });
    expect(monthlyAiUsage(deps, Date.UTC(2026, 10, 2)).providers).toEqual({});
  });

  it('estimateAiContext: tokens = characters / 4 and 60 s cache', async () => {
    const { deps } = await setup('claude');
    const a = await estimateAiContext(deps, 1_000);
    expect(a.tokens).toBeGreaterThan(100);
    // containers depend on the machine's Docker (on CI there is a real one): only a number is required
    expect(a).toMatchObject({ devices: 0, rules: 0 });
    expect(typeof a.containers).toBe('number');
    // within 60 s it is not recalculated
    expect(await estimateAiContext(deps, 30_000)).toBe(a);
    expect(await estimateAiContext(deps, 61_001)).not.toBe(a);
  });

  it('routes: estimate (no AI, available=false), total and generation error with usage', async () => {
    const { app, deps } = await makeApp();
    deps.alertsRealtime?.stop();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);
    expect((await app.inject({ method: 'GET', url: '/api/admin/rules/ai-context-estimate', headers: { cookie } })).json()).toEqual({ available: false });

    saveConnection(deps.db, deps.config.secretKey, 'claude', { url: URLS.claude, apiKey: 'k' });
    recordProbe(deps.db, 'claude', { ok: true, detail: 'ok' }, 1);
    saveSettings(deps.db, { aiProvider: 'claude', aiModel: 'm1', aiModelFor: 'claude' } as never);
    const est = (await app.inject({ method: 'GET', url: '/api/admin/rules/ai-context-estimate', headers: { cookie } })).json();
    expect(est).toMatchObject({ available: true, devices: 0, rules: 0 });
    expect(typeof est.containers).toBe('number');
    expect(est.tokens).toBeGreaterThan(100);

    vi.stubGlobal('fetch', fake('claude', ['no es json']));
    const bad = await app.inject({ method: 'POST', url: '/api/admin/rules/ai-generate', headers: { cookie }, payload: { prompt: 'x' } });
    expect(bad.statusCode).toBe(500);
    expect(bad.json().usage).toMatchObject({ contextTokens: 9142, calls: 1 });
    vi.stubGlobal('fetch', fake('claude', [OK]));
    const ok = await app.inject({ method: 'POST', url: '/api/admin/rules/ai-generate', headers: { cookie }, payload: { prompt: 'x' } });
    expect(ok.json().usage).toMatchObject({ totalTokens: 10350, calls: 1 });
    vi.unstubAllGlobals();

    const month = (await app.inject({ method: 'GET', url: '/api/admin/rules/ai-usage', headers: { cookie } })).json();
    expect(month.providers.claude).toEqual({ tokens: 10350 + 10350, generations: 2 });
  });
});
