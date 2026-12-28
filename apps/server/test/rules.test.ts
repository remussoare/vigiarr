import { describe, it, expect, vi } from 'vitest';
import { makeApp } from './helpers.js';
import { ruleToYaml, yamlToRule } from '@vigiarr/shared';
import { listRules, saveRule, toggleRule, deleteRule, getRule } from '../src/rules/store.js';
import { generateRuleWithAi, getAiStatus } from '../src/rules/ai.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { evaluateAlerts } from '../src/alerts/engine.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';

/** Fake provider: answers generation (POST) with `body` and the model list (GET) with "modelo-x". */
function llmFetch(body: string) {
  return vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === 'POST'
      ? new Response(body, { status: 200 })
      : new Response('{"data":[{"id":"modelo-x"}],"models":[{"name":"modelo-x"}]}', { status: 200 }),
  );
}
/** Generation calls (the POSTs), without the model list query. */
const posts = (f: ReturnType<typeof llmFetch>) => f.mock.calls.filter((c) => c[1]?.method === 'POST');

describe('Automations module (AI + YAML)', () => {
  it('serialises and deserialises rules in YAML respecting types and validation', () => {
    const yamlSample = `
id: rule-test-1
name: Alarma prueba
category: seguridad
enabled: true
cooldownMinutes: 10
trigger:
  domain: casa
  event: everyone_away
conditions:
  - type: presence
    target: everyone_away
    operator: is_true
actions:
  - type: alert
    alert:
      level: critico
      title: "🚨 Intrusión"
      detail: "Alerta de prueba"
`.trim();

    const result = yamlToRule(yamlSample);
    expect(result.valid).toBe(true);
    expect(result.rule?.id).toBe('rule-test-1');
    expect(result.rule?.name).toBe('Alarma prueba');
    expect(result.rule?.actions[0].alert?.level).toBe('critico');

    // Roundtrip back to YAML
    const generatedYaml = ruleToYaml(result.rule!);
    const secondParse = yamlToRule(generatedYaml);
    expect(secondParse.valid).toBe(true);
    expect(secondParse.rule?.id).toBe('rule-test-1');
  });

  it('detects syntax errors in invalid YAML', () => {
    const brokenYaml = `
id: [broken yaml
  something: invalid
    - 123
`;
    const res = yamlToRule(brokenYaml);
    expect(res.valid).toBe(false);
    expect(res.error).toBeDefined();
  });

  it('rules CRUD in the SQLite database', async () => {
    const { deps } = await makeApp();
    const db = deps.db;

    // A new installation has no rules (templates are separate)
    expect(listRules(db)).toEqual([]);

    // Create a new rule
    const custom = saveRule(db, {
      id: 'rule-custom-1',
      name: 'Mi Regla Custom',
      description: 'Regla de prueba',
      category: 'servidor',
      enabled: true,
      cooldownMinutes: 5,
      trigger: { domain: 'servidor', event: 'disk_threshold', threshold: 88 },
      conditions: [],
      actions: [
        {
          type: 'alert',
          alert: { level: 'grave', title: 'Disco aviso', detail: 'Espacio bajo' },
        },
      ],
      triggerCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    expect(custom.id).toBe('rule-custom-1');
    expect(custom.yaml).toBeDefined();

    // Query
    const found = getRule(db, 'rule-custom-1');
    expect(found?.name).toBe('Mi Regla Custom');

    // Toggle
    const toggled = toggleRule(db, 'rule-custom-1', false);
    expect(toggled?.enabled).toBe(false);
    expect(getRule(db, 'rule-custom-1')?.enabled).toBe(false);

    // Delete
    const deleted = deleteRule(db, 'rule-custom-1');
    expect(deleted).toBe(true);
    expect(getRule(db, 'rule-custom-1')).toBeUndefined();
  });

  it('evaluator runs rules and feeds the Alerts pipeline without duplicating logic', async () => {
    const { deps } = await makeApp();
    const db = deps.db;

    // Save an active intrusion rule
    saveRule(db, {
      id: 'test-auto-eval',
      name: 'Supervisión Intrusión Test',
      description: 'Test rule',
      category: 'seguridad',
      enabled: true,
      cooldownMinutes: 0,
      trigger: {
        domain: 'casa',
        event: 'everyone_away',
      },
      conditions: [
        {
          type: 'presence',
          target: 'everyone_away',
          operator: 'is_true',
        },
      ],
      actions: [
        {
          type: 'alert',
          alert: {
            level: 'critico',
            title: '🚨 Intrusión detectada en test',
            detail: 'Movimiento detectado con casa vacía.',
            icon: 'notifications_active',
          },
        },
      ],
      triggerCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    // In the default Home Assistant mock there are people away and active motion sensors
    const ruleAlerts = await evaluateRules(deps);
    expect(Array.isArray(ruleAlerts)).toBe(true);

    // Full integration with evaluateAlerts
    const summary = await evaluateAlerts(deps);
    expect(summary.total).toBeGreaterThan(0);
  });

  it('admin REST endpoints manage the rule lifecycle', async () => {
    const { app, deps } = await makeApp();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    // 1. GET /api/admin/rules
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/admin/rules',
      headers: { cookie },
    });
    expect(listRes.statusCode).toBe(200);
    const rules = listRes.json();
    expect(Array.isArray(rules)).toBe(true);

    // 2. GET /api/admin/rules/templates
    const tplRes = await app.inject({
      method: 'GET',
      url: '/api/admin/rules/templates',
      headers: { cookie },
    });
    expect(tplRes.statusCode).toBe(200);
    expect(tplRes.json().length).toBeGreaterThan(0);

    // 3. POST /api/admin/rules/ai-generate rejects if no AI is configured
    const aiRes = await app.inject({
      method: 'POST',
      url: '/api/admin/rules/ai-generate',
      headers: { cookie },
      payload: { prompt: 'Si salgo de casa y la puerta queda abierta avísame' },
    });
    expect(aiRes.statusCode).toBe(500);
    expect(aiRes.json().error).toContain('No AI provider is configured');

    // 4. POST /api/admin/rules saving a template YAML
    const sampleYaml = tplRes.json()[0].yaml;
    const saveRes = await app.inject({
      method: 'POST',
      url: '/api/admin/rules',
      headers: { cookie },
      payload: { yaml: sampleYaml },
    });
    expect(saveRes.statusCode).toBe(200);
    const savedRule = saveRes.json();
    expect(savedRule.id).toBeDefined();

    // 5. PATCH /api/admin/rules/:id/toggle
    const toggleRes = await app.inject({
      method: 'PATCH',
      url: `/api/admin/rules/${savedRule.id}/toggle`,
      headers: { cookie },
      payload: { enabled: false },
    });
    expect(toggleRes.statusCode).toBe(200);
    expect(toggleRes.json().enabled).toBe(false);

    // 6. DELETE /api/admin/rules/:id
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/admin/rules/${savedRule.id}`,
      headers: { cookie },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().ok).toBe(true);

    // 7. GET /api/admin/rules/ai-status
    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/admin/rules/ai-status',
      headers: { cookie },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json()).toMatchObject({
      provider: 'auto',
      activeProvider: 'offline',
      configured: false,
    });
  });

  it('AI assistant queries the Ollama endpoint if configured and answers JSON', async () => {
    const { deps } = await makeApp();
    const { saveConnection } = await import('../src/connections/store.js');
    saveConnection(deps.db, deps.config.secretKey, 'ollama', { url: 'http://localhost:11434' });

    const fakeOllama = llmFetch(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              name: 'Regla LLM Ollama',
              description: 'Generada por modelo local',
              category: 'casa',
              trigger: { domain: 'casa', event: 'someone_home' },
              conditions: [],
              actions: [
                {
                  type: 'alert',
                  alert: { level: 'info', title: 'Bienvenido', detail: 'Alguien ha llegado a casa' },
                },
              ],
              explanation: 'He creado una regla para detectar llegadas a casa.',
            }),
          },
        }),
    );

    const res = await generateRuleWithAi('Detecta cuando alguien llegue a casa', deps, fakeOllama as any);
    expect(fakeOllama).toHaveBeenCalled();
    expect(res.source).toBe('ollama');
    expect(res.rule.name).toBe('Regla LLM Ollama');
    expect(res.explanation).toContain('llegadas');
  });

  it('AI assistant throws an explicit error when the provider fails', async () => {
    const { deps } = await makeApp();
    const { saveConnection } = await import('../src/connections/store.js');
    saveConnection(deps.db, deps.config.secretKey, 'ollama', { url: 'http://localhost:11434' });

    const failingFetch = vi.fn().mockRejectedValue(new Error('Connection refused'));
    await expect(
      generateRuleWithAi('Si el disco supera el 90% pausa descargas', deps, failingFetch as any),
    ).rejects.toThrow('The OLLAMA provider could not process the request: Connection refused');
  });

  it('AI assistant rejects generation if no provider is configured', async () => {
    const { deps } = await makeApp();
    const { saveSettings } = await import('../src/settings/store.js');
    saveSettings(deps.db, { aiProvider: 'offline' });

    await expect(
      generateRuleWithAi('Si el disco supera el 90% pausa descargas', deps),
    ).rejects.toThrow('No AI provider is configured');
  });

  it('getAiStatus assigns the recommended Gemini model by default and ignores a previous OpenAI model', async () => {
    const { deps } = await makeApp();
    const { saveConnection } = await import('../src/connections/store.js');
    const { saveSettings } = await import('../src/settings/store.js');
    saveConnection(deps.db, deps.config.secretKey, 'gemini', { url: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'AIza-test' });
    // We simulate that an OpenAI model had been left saved in settings ('gpt-4o-mini')
    saveSettings(deps.db, { aiProvider: 'gemini', aiModel: 'gpt-4o-mini' });

    const status = getAiStatus(deps);
    expect(status.provider).toBe('gemini');
    expect(status.activeProvider).toBe('gemini');
    // gpt-4o-mini does not belong to Gemini: it is ignored (the recommended one comes from the real list, once it is loaded).
    expect(status.customModel).toBe('');
    expect(status.model).not.toBe('gpt-4o-mini');
  });

  it('AI assistant generates a rule with Anthropic\'s Claude if configured', async () => {
    const { deps } = await makeApp();
    const { saveConnection } = await import('../src/connections/store.js');
    const { saveSettings } = await import('../src/settings/store.js');
    saveConnection(deps.db, deps.config.secretKey, 'claude', { url: 'https://api.anthropic.com/v1', apiKey: 'sk-ant-test' });
    saveSettings(deps.db, { aiProvider: 'claude' });

    const fakeClaude = llmFetch(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                name: 'Regla Claude Sonnet',
                description: 'Generada por Anthropic Claude',
                category: 'media',
                trigger: { domain: 'media', event: 'jellyfin_item_added', mediaSource: 'jellyfin', mediaType: 'movie' },
                conditions: [],
                actions: [
                  {
                    type: 'alert',
                    alert: { level: 'info', title: '🎬 Nueva película: {{title}} ({{year}})', detail: 'Lista en Jellyfin' },
                  },
                ],
                explanation: 'Aviso de estreno sintetizado con Claude.',
              }),
            },
          ],
        }),
    );

    const res = await generateRuleWithAi('Avisame de nuevas peliculas en Jellyfin', deps, fakeClaude as any);
    expect(fakeClaude).toHaveBeenCalled();
    const calls = posts(fakeClaude);
    expect(calls[0][0]).toContain('https://api.anthropic.com/v1/messages');
    expect(calls[0][1].headers['x-api-key']).toBe('sk-ant-test');
    expect(res.source).toBe('claude');
    expect(res.rule.name).toBe('Regla Claude Sonnet');
    expect(res.explanation).toBe('Aviso de estreno sintetizado con Claude.');
  });

  it('AI assistant generates a rule with Google Gemini if configured', async () => {
    const { deps } = await makeApp();
    const { saveConnection } = await import('../src/connections/store.js');
    const { saveSettings } = await import('../src/settings/store.js');
    saveConnection(deps.db, deps.config.secretKey, 'gemini', { url: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'AIza-test' });
    saveSettings(deps.db, { aiProvider: 'gemini' });

    const fakeGemini = llmFetch(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      name: 'Regla Gemini Flash',
                      description: 'Generada por Google Gemini',
                      category: 'seguridad',
                      trigger: { domain: 'casa', event: 'everyone_away' },
                      conditions: [],
                      actions: [
                        {
                          type: 'alert',
                          alert: { level: 'aviso', title: 'Casa sola', detail: 'Nadie en casa' },
                        },
                      ],
                      explanation: 'Automatización sintetizada con Gemini 1.5 Flash.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
    );

    const res = await generateRuleWithAi('Si no queda nadie en casa activa el modo vigilancia', deps, fakeGemini as any);
    expect(fakeGemini).toHaveBeenCalled();
    const calls = posts(fakeGemini);
    expect(calls[0][0]).toContain('generativelanguage.googleapis.com');
    expect(calls[0][1].headers['x-goog-api-key']).toBe('AIza-test');
    expect(res.source).toBe('gemini');
    expect(res.rule.name).toBe('Regla Gemini Flash');
  });

  it('AI assistant generates a rule with OpenRouter if configured', async () => {
    const { deps } = await makeApp();
    const { saveConnection } = await import('../src/connections/store.js');
    const { saveSettings } = await import('../src/settings/store.js');
    saveConnection(deps.db, deps.config.secretKey, 'openrouter', { url: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-test' });
    saveSettings(deps.db, { aiProvider: 'openrouter' });

    const fakeOpenRouter = llmFetch(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  name: 'Regla OpenRouter DeepSeek',
                  description: 'Generada a través de OpenRouter',
                  category: 'docker',
                  trigger: { domain: 'docker', event: 'container_down' },
                  conditions: [],
                  actions: [
                    {
                      type: 'alert',
                      alert: { level: 'grave', title: 'Contenedor caído', detail: 'Se requiere reinicio' },
                    },
                  ],
                  explanation: 'Generada vía OpenRouter API.',
                }),
              },
            },
          ],
        }),
    );

    const res = await generateRuleWithAi('Si cae un contenedor avísame', deps, fakeOpenRouter as any);
    expect(fakeOpenRouter).toHaveBeenCalled();
    const calls = posts(fakeOpenRouter);
    expect(calls[0][0]).toContain('openrouter.ai/api/v1/chat/completions');
    expect(calls[0][1].headers.Authorization).toBe('Bearer sk-or-test');
    expect(calls[0][1].headers['HTTP-Referer']).toBe('https://vigiarr.local');
    expect(res.source).toBe('openrouter');
    expect(res.rule.name).toBe('Regla OpenRouter DeepSeek');
  });

  it('evaluator runs a periodic rule every 20s and dispatches directly to Telegram without anti-spam blocking', async () => {
    let mockTime = 1_000_000;
    const { deps } = await makeApp({ clock: () => mockTime });
    const { saveNotificationSettings } = await import('../src/notifications/store.js');

    // Configure Telegram token and chat
    saveNotificationSettings(deps.db, {
      telegram: {
        botToken: '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11',
        chatId: '-1001234567890',
      },
    });

    const fakeTelegramFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    deps.notificationsFetch = fakeTelegramFetch as any;

    // Save a 20-second rule
    saveRule(deps.db, {
      id: 'rule-schedule-20s',
      name: 'Ping cada 20 segundos',
      description: 'Prueba de intervalo',
      category: 'hibrido',
      enabled: true,
      cooldownMinutes: 0,
      trigger: {
        domain: 'schedule',
        event: 'interval',
        intervalSeconds: 20,
      },
      conditions: [],
      actions: [
        {
          type: 'telegram',
          telegram: {
            message: 'Hola desde Vigiarr cada 20s',
          },
        },
      ],
      triggerCount: 0,
      createdAt: mockTime,
      updatedAt: mockTime,
    });

    // 1. First evaluation: must run and call Telegram
    const alertsFirst = await evaluateRules(deps);
    expect(fakeTelegramFetch).toHaveBeenCalledTimes(1);
    expect(alertsFirst.length).toBeGreaterThan(0);
    expect(alertsFirst[0].title).toContain('Ping cada 20 segundos');

    // 2. Second evaluation at 10 seconds (still in the 20s cooldown)
    mockTime += 10_000;
    fakeTelegramFetch.mockClear();
    await evaluateRules(deps);
    expect(fakeTelegramFetch).not.toHaveBeenCalled();

    // 3. Third evaluation at 25 seconds (more than 20s have passed)
    mockTime += 15_000;
    await evaluateRules(deps);
    expect(fakeTelegramFetch).toHaveBeenCalledTimes(1);
  });

  it('GET and POST endpoint /api/admin/connections/:service/models returns available models', async () => {
    const { app, deps } = await makeApp();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    // No real network in the test: the provider "rejects" the key
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    // Without a saved connection there are no models: nothing made up
    const getRes = await app.inject({
      method: 'GET',
      url: '/api/admin/connections/claude/models',
      headers: { cookie },
    });
    expect(getRes.statusCode).toBe(200);
    const getData = getRes.json();
    expect(Array.isArray(getData.models)).toBe(true);
    expect(getData.models).toEqual([]);

    // POST with url/api override
    const postRes = await app.inject({
      method: 'POST',
      url: '/api/admin/connections/gemini/models',
      headers: { cookie },
      payload: { url: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'fake-key' },
    });
    expect(postRes.statusCode).toBe(200);
    const postData = postRes.json();
    expect(Array.isArray(postData.models)).toBe(true);
    // If the provider does not respond properly: empty list, never a fallback one
    expect(postData.models).toEqual([]);
    vi.unstubAllGlobals();
  });

  it('distinguishes a manual Docker stop from a failure with an error in evaluateAlerts and evaluateRules', async () => {
    const { deps } = await makeApp();
    const nowTime = 1_000_000;
    deps.clock = () => nowTime;

    // Active rule for container_down on redis
    saveRule(deps.db, {
      id: 'rule-watch-redis',
      name: 'Vigilar Redis',
      description: 'Avisar si cae redis',
      category: 'docker',
      enabled: true,
      cooldownMinutes: 0,
      trigger: {
        domain: 'docker',
        event: 'container_down',
        containerName: 'redis',
      },
      conditions: [],
      actions: [
        {
          type: 'alert',
          alert: { level: 'grave', title: 'Redis ha caído', detail: 'Fallo de contenedor' },
        },
      ],
      triggerCount: 0,
      createdAt: nowTime,
      updatedAt: nowTime,
    });

    const { FakeDocker } = await import('../src/server/docker/fake.js');

    // Case 1: Manual stop (exitCode 0, no OOM, or in manualStoppedContainers)
    deps.manualStoppedContainers = new Set(['redis']);
    deps.docker = new FakeDocker([
      { id: 'c123', name: 'redis', image: 'redis:latest', state: 'exited', exitCode: 0 },
    ]);

    const summaryManual = await evaluateAlerts(deps);
    const rulesManual = await evaluateRules(deps);

    // Must not alert for a manual stop
    expect(summaryManual.alerts.some((a) => a.id.includes('redis'))).toBe(false);
    expect(rulesManual.some((a) => a.id.includes('rule-watch-redis'))).toBe(false);

    // Case 2: Crash with an error (exitCode 137, crash)
    deps.manualStoppedContainers.clear();
    deps.docker = new FakeDocker([
      { id: 'c123', name: 'redis', image: 'redis:latest', state: 'exited', exitCode: 137 },
    ]);

    const summaryCrash = await evaluateAlerts(deps);
    const rulesCrash = await evaluateRules(deps);

    // It must generate a stopped-container-with-error alert and fire the rule
    expect(summaryCrash.alerts.some((a) => a.id === 'docker:container:exited:redis')).toBe(true);
    expect(rulesCrash.some((a) => a.id.includes('rule-watch-redis'))).toBe(true);
  });
});
