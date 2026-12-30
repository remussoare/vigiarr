import type { FastifyInstance } from 'fastify';
import { AutomationRuleSchema, yamlToRule, type AutomationRule } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { listRules, getRule, saveRule, toggleRule, deleteRule, listRuleRuns } from '../rules/store.js';
import { getTemplatesWithYaml } from '../rules/templates.js';
import { AiGenerationError, generateRuleWithAi, getAiStatus } from '../rules/ai.js';
import { estimateAiContext, monthlyAiUsage, recordAiUsage } from '../rules/ai-usage.js';
import { logAudit } from '../audit/log.js';
import { ruleProblems, yamlErrorText } from '../rules/support.js';
import { t } from '../i18n/index.js';
import { ruleCapabilities } from '../rules/capabilities.js';
import { testRule } from '../rules/test-run.js';
import { buildCatalog } from '../casa/catalog.js';
import { loadOverrides } from '../casa/overrides.js';

export async function adminRulesRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db } = deps;
  const clock = deps.clock ?? Date.now;
  /** Home catalog to check each device's ranges and modes on save (null if there is no Home Assistant). */
  const casaCatalog = () => {
    if (!deps.ha || deps.ha.status() === 'unset') return null;
    try {
      return buildCatalog(deps.ha.snapshot(), loadOverrides(deps.db), deps.ha.status());
    } catch {
      return null;
    }
  };

  // GET /api/admin/rules - List all rules
  app.get('/rules', async () => {
    return listRules(db);
  });

  // GET /api/admin/rules/capabilities - What is connected (the editor only offers Cleanuparr triggers if it is)
  app.get('/rules/capabilities', async () => ruleCapabilities(deps));

  // GET /api/admin/rules/templates - Predefined templates
  app.get('/rules/templates', async () => {
    return getTemplatesWithYaml();
  });

  // GET /api/admin/rules/ai-status - AI engine status
  app.get('/rules/ai-status', async () => {
    return getAiStatus(deps);
  });

  // GET /api/admin/rules/ai-context-estimate - Approximate size of what will be sent to the AI (no AI connected: available=false)
  app.get('/rules/ai-context-estimate', async () => {
    if (!getAiStatus(deps).configured) return { available: false };
    return { available: true, ...(await estimateAiContext(deps, clock())) };
  });

  // GET /api/admin/rules/ai-usage - AI spend for the current month, per provider
  app.get('/rules/ai-usage', async () => monthlyAiUsage(deps, clock()));

  // POST /api/admin/rules/ai-generate - AI assistant
  app.post('/rules/ai-generate', async (req, reply) => {
    const body = req.body as { prompt?: string };
    if (!body || !body.prompt || typeof body.prompt !== 'string') {
      return reply.code(400).send({ error: t('rules.route.missingPrompt') });
    }

    try {
      const generated = await generateRuleWithAi(body.prompt, deps);
      if (generated.usage && generated.source && generated.source !== 'offline') recordAiUsage(deps, generated.source, generated.usage, clock());
      return generated;
    } catch (err: any) {
      // The error carries what was spent up to that point: a timeout also costs context.
      const usage = err instanceof AiGenerationError ? err.usage : undefined;
      if (usage) recordAiUsage(deps, getAiStatus(deps).activeProvider, usage, clock());
      return reply.code(500).send({ error: t('rules.route.aiError', { message: err.message }), ...(usage ? { usage } : {}) });
    }
  });

  // POST /api/admin/rules - Create or save a rule (accepts { yaml: string } or { rule: AutomationRule })
  app.post('/rules', async (req, reply) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as any;

    let targetRule: AutomationRule | undefined;

    if (body.yaml && typeof body.yaml === 'string') {
      const parsed = yamlToRule(body.yaml, { fallbackName: t('rules.defaultName') });
      if (!parsed.valid || !parsed.rule) {
        return reply.code(400).send({ error: parsed.error ? yamlErrorText(parsed.error) : t('rules.yaml.invalid') });
      }
      targetRule = parsed.rule;
    } else if (body.rule) {
      const parsed = AutomationRuleSchema.safeParse(body.rule);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_rule', details: parsed.error.format() });
      }
      targetRule = parsed.data;
    } else {
      const parsed = AutomationRuleSchema.safeParse(body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_rule_or_yaml', details: parsed.error.format() });
      }
      targetRule = parsed.data;
    }

    // An active rule must be executable (disabled ones can be saved half-finished).
    const problems = targetRule.enabled ? ruleProblems(targetRule, casaCatalog(), ruleCapabilities(deps)) : [];
    if (problems.length) return reply.code(400).send({ error: problems.join(' ') });

    const saved = saveRule(db, targetRule);
    logAudit(db, {
      userId: req.user?.id ?? null,
      action: 'admin.rules.save',
      target: saved.id,
      details: { name: saved.name, enabled: saved.enabled },
    }, clock);

    // Trigger an immediate real-time re-evaluation of alerts
    deps.alertsRealtime?.trigger(true);

    return saved;
  });

  // PUT /api/admin/rules/:id - Update a rule
  app.put('/rules/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as any;

    let targetRule: AutomationRule | undefined;

    if (body.yaml && typeof body.yaml === 'string') {
      const parsed = yamlToRule(body.yaml, { fallbackName: t('rules.defaultName') });
      if (!parsed.valid || !parsed.rule) {
        return reply.code(400).send({ error: parsed.error ? yamlErrorText(parsed.error) : t('rules.yaml.invalid') });
      }
      targetRule = { ...parsed.rule, id };
    } else {
      const parsed = AutomationRuleSchema.safeParse({ ...body, id });
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_rule', details: parsed.error.format() });
      }
      targetRule = parsed.data;
    }

    const problems = targetRule.enabled ? ruleProblems(targetRule, casaCatalog(), ruleCapabilities(deps)) : [];
    if (problems.length) return reply.code(400).send({ error: problems.join(' ') });
    const updated = saveRule(db, targetRule);

    logAudit(db, {
      userId: req.user?.id ?? null,
      action: 'admin.rules.update',
      target: id,
      details: { name: updated.name, enabled: updated.enabled },
    }, clock);

    deps.alertsRealtime?.trigger(true);
    return updated;
  });

  // POST /api/admin/rules/test - Test: runs the actions right now with sample data (saves nothing)
  app.post('/rules/test', async (req, reply) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { rule?: unknown };
    const parsed = AutomationRuleSchema.safeParse(body.rule);
    if (!parsed.success) return reply.code(400).send({ error: t('rules.route.invalidRule') });
    const results = await testRule(deps, parsed.data);
    logAudit(db, { userId: req.user?.id ?? null, action: 'admin.rules.test', target: parsed.data.id, details: { results } }, clock);
    return { results };
  });

  // GET /api/admin/rules/:id/runs - Recent execution history (up to 50 runs)
  app.get('/rules/:id/runs', async (req) => {
    const { id } = req.params as { id: string };
    return { runs: listRuleRuns(db, id, 50) };
  });

  // PATCH /api/admin/rules/:id/toggle - Enable or disable a rule
  app.patch('/rules/:id/toggle', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { enabled?: boolean };

    const current = getRule(db, id);
    if (current && (body.enabled ?? !current.enabled)) {
      const problems = ruleProblems({ ...current, enabled: true }, casaCatalog(), ruleCapabilities(deps));
      if (problems.length) return reply.code(400).send({ error: problems.join(' ') });
    }
    const toggled = toggleRule(db, id, body.enabled);
    if (!toggled) {
      return reply.code(404).send({ error: t('rules.route.notFound') });
    }

    logAudit(db, {
      userId: req.user?.id ?? null,
      action: 'admin.rules.toggle',
      target: id,
      details: { enabled: toggled.enabled },
    }, clock);

    deps.alertsRealtime?.trigger(true);
    return toggled;
  });

  // DELETE /api/admin/rules/:id - Delete a rule
  app.delete('/rules/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const success = deleteRule(db, id);
    if (!success) {
      return reply.code(404).send({ error: t('rules.route.notFound') });
    }

    logAudit(db, {
      userId: req.user?.id ?? null,
      action: 'admin.rules.delete',
      target: id,
    }, clock);

    deps.alertsRealtime?.trigger(true);
    return { ok: true, deleted: id };
  });
}
