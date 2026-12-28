import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeApp } from './helpers.js';
import { saveConnection, recordProbe } from '../src/connections/store.js';
import { saveSettings } from '../src/settings/store.js';
import { generateRuleWithAi } from '../src/rules/ai.js';

const URL = 'https://opencode.ai/zen/go/v1';

async function setup(model: string | null = 'glm-5.3-flash') {
  const { deps } = await makeApp();
  deps.alertsRealtime?.stop();
  saveConnection(deps.db, deps.config.secretKey, 'opencode', { url: URL, apiKey: 'oc-key' });
  recordProbe(deps.db, 'opencode', { ok: true, detail: 'ok' }, 1);
  saveSettings(deps.db, { aiProvider: 'opencode', ...(model ? { aiModel: model, aiModelFor: 'opencode' } : {}) } as never);
  return deps;
}

const aviso = (name: string, extra: object = {}) => ({
  name,
  category: 'casa',
  triggers: [{ domain: 'servidor', event: 'disk_threshold', threshold: 90 }],
  actions: [{ type: 'alert', alert: { level: 'aviso', title: 't', detail: 'd' } }],
  ...extra,
});
const malaRegla = (name: string) => aviso(name, { triggers: [{ domain: 'casa', event: 'state_changed', entityId: 'light.no_existe' }] });
const reply = (content: unknown, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content), ...extra } }] }), { status: 200 });

/** Fake fetch: each POST consumes one response (function) and keeps what was sent; waits `delay` ms (with a fake clock) and honours abort. */
function fake(steps: Array<{ delay?: number; res?: () => Response }>, models: { delay?: number } = {}) {
  const sent: { user: string; timeout: boolean }[] = [];
  const wait = (ms: number, signal?: AbortSignal | null) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
      });
    });
  const f = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') {
      if (models.delay) await wait(models.delay, init?.signal);
      return new Response(JSON.stringify({ data: [{ id: 'glm-5.3-flash' }] }), { status: 200 });
    }
    const b = JSON.parse(String(init.body));
    const step = steps[Math.min(sent.length, steps.length - 1)];
    sent.push({ user: b.messages.at(-1).content, timeout: Boolean(init.signal) });
    if (step.delay) await wait(step.delay, init.signal);
    return step.res!();
  });
  return { sent, f: f as unknown as typeof fetch };
}

afterEach(() => vi.useRealTimers());

/** Waits (with the real clock) until the fake fetch has `n` calls: before advancing the fake clock, the request must exist (on CI, which is slower, the context takes longer to build). */
const calls = (f: typeof fetch, n: number) => vi.waitFor(() => expect((f as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBeGreaterThanOrEqual(n), { timeout: 5_000 });
/** Same, counting only the model calls (POST). */
const posts = (sent: unknown[], n: number) => vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(n), { timeout: 5_000 });

describe('AI: several rules', () => {
  it('a response with 3 "rules" gives 3 validated rules, with distinct ids', async () => {
    const deps = await setup();
    const c = fake([{ res: () => reply({ rules: [aviso('Valla: salida'), aviso('Valla: puesta'), aviso('Valla: manual')], explanation: 'tres reglas' }) }]);
    const res = await generateRuleWithAi('valla', deps, c.f);
    expect(c.sent).toHaveLength(1);
    expect(res.rules.map((r) => r.rule.name)).toEqual(['Valla: salida', 'Valla: puesta', 'Valla: manual']);
    expect(new Set(res.rules.map((r) => r.rule.id)).size).toBe(3);
    expect(res.rules.every((r) => r.problems.length === 0 && r.rule.aiGenerated)).toBe(true);
    expect(res.explanation).toBe('tres reglas');
    expect(res.model).toBe('glm-5.3-flash');
    // compatibility: rule/yaml are the first one
    expect(res.rule.name).toBe('Valla: salida');
    expect(res.yaml).toBe(res.rules[0].yaml);
  });

  it('the old single-rule format still works', async () => {
    const deps = await setup();
    const c = fake([{ res: () => reply({ ...aviso('Sola'), explanation: 'una' }) }]);
    const res = await generateRuleWithAi('algo', deps, c.f);
    expect(res.rules).toHaveLength(1);
    expect(res.rules[0].rule.name).toBe('Sola');
    expect(res.rule.name).toBe('Sola');
  });

  it('more than 5 rules: 5 are kept', async () => {
    const deps = await setup();
    const c = fake([{ res: () => reply({ rules: Array.from({ length: 8 }, (_, i) => aviso(`R${i}`)) }) }]);
    expect((await generateRuleWithAi('x', deps, c.f)).rules).toHaveLength(5);
  });

  it('the correction is ONE single call with the problems of all the rules', async () => {
    const deps = await setup();
    const c = fake([
      { res: () => reply({ rules: [malaRegla('A'), aviso('B'), malaRegla('C')] }) },
      { res: () => reply({ rules: [aviso('A'), aviso('B'), aviso('C')], explanation: 'corregidas' }) },
    ]);
    const res = await generateRuleWithAi('x', deps, c.f);
    expect(c.sent).toHaveLength(2);
    expect(c.sent[1].user).toContain('Rule 1');
    expect(c.sent[1].user).toContain('Rule 3');
    expect(c.sent[1].user).toContain('light.no_existe');
    expect(res.rules.map((r) => r.rule.name)).toEqual(['A', 'B', 'C']);
    expect(res.rules.every((r) => r.rule.enabled && !r.problems.length)).toBe(true);
  });

  it('with problems that cannot be fixed, each rule is left disabled with its warning', async () => {
    const deps = await setup();
    const c = fake([{ res: () => reply({ rules: [malaRegla('A'), aviso('B')] }) }]);
    const res = await generateRuleWithAi('x', deps, c.f);
    expect(res.rules[0].rule.enabled).toBe(false);
    expect(res.rules[0].problems.length).toBeGreaterThan(0);
    expect(res.rules[0].note).toMatch(/disabled/);
    expect(res.rules[1].problems).toEqual([]);
  });
});

describe('AI: time budget', () => {
  it('the first call is cut off at 75 s and the error names provider, model and seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const deps = await setup();
    const c = fake([{ delay: 500_000, res: () => reply(aviso('x')) }]);
    const p = generateRuleWithAi('x', deps, c.f);
    const out = p.then(() => null, (e: Error) => e);
    await posts(c.sent, 1);
    await vi.advanceTimersByTimeAsync(80_000);
    const err = await out;
    expect(err?.message).toMatch(/OPENCODE.*glm-5\.3-flash.*more than 75 s/);
    expect(c.sent).toHaveLength(1);
  });

  it('with no time left to correct there is no second call: the rules are returned disabled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    // The model list takes 30 s: the first call has 70 s available and uses almost all of it.
    const deps = await setup(null);
    const c = fake([{ delay: 69_000, res: () => reply({ rules: [malaRegla('A'), aviso('B')] }) }], { delay: 30_000 });
    const p = generateRuleWithAi('x', deps, c.f);
    await calls(c.f, 1);
    await vi.advanceTimersByTimeAsync(30_000);
    await calls(c.f, 2);
    await vi.advanceTimersByTimeAsync(70_000);
    const res = await p;
    expect(c.sent).toHaveLength(1);
    expect(res.rules).toHaveLength(2);
    expect(res.rules[0].rule.enabled).toBe(false);
    expect(res.rules[0].problems.length).toBeGreaterThan(0);
  });

  it('the correction uses only the time left and, if it fails, the rules are returned with their problems', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const deps = await setup();
    const c = fake([
      { delay: 60_000, res: () => reply({ rules: [malaRegla('A')] }) },
      { delay: 500_000, res: () => reply({ rules: [aviso('A')] }) },
    ]);
    const p = generateRuleWithAi('x', deps, c.f);
    await posts(c.sent, 1);
    await vi.advanceTimersByTimeAsync(60_001);
    await posts(c.sent, 2);
    expect(c.sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(40_000); // the total reaches 100 s
    const res = await p;
    expect(res.rules[0].rule.enabled).toBe(false);
    expect(res.rules[0].problems.length).toBeGreaterThan(0);
  });
});

describe('AI: reasoning models', () => {
  it('if content comes back empty, takes the JSON from reasoning_content', async () => {
    const deps = await setup();
    const json = JSON.stringify({ rules: [aviso('Razonada')], explanation: 'e' });
    const c = fake([{ res: () => reply('', { reasoning_content: `Pienso un poco... ${json} fin` }) }]);
    const res = await generateRuleWithAi('x', deps, c.f);
    expect(res.rules[0].rule.name).toBe('Razonada');
  });

  it('also with the "reasoning" field', async () => {
    const deps = await setup();
    const c = fake([{ res: () => reply('', { reasoning: JSON.stringify(aviso('Otra')) }) }]);
    expect((await generateRuleWithAi('x', deps, c.f)).rules[0].rule.name).toBe('Otra');
  });

  it('sends max_tokens and the prompt explains when to split into several rules', async () => {
    const deps = await setup();
    let body: any;
    const c = fake([{ res: () => reply(aviso('x')) }]);
    const f = vi.fn(async (u: string, init?: RequestInit) => {
      if (init?.method === 'POST') body = JSON.parse(String(init.body));
      return (c.f as any)(u, init);
    });
    await generateRuleWithAi('x', deps, f as unknown as typeof fetch);
    expect(body.max_tokens).toBe(4096);
    const sys: string = body.messages[0].content;
    expect(sys).toContain('"rules"');
    expect(sys).toMatch(/several rules/i);
  });
});
