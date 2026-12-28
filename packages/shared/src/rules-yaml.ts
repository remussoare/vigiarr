import { parse, stringify } from 'yaml';
import { AutomationRuleSchema, type AutomationRule } from './schemas.js';

/** Old in-memory rules that still carry a single `trigger`. */
const legacyTrigger = (rule: object) => (rule as { trigger?: unknown }).trigger;

/** Options for the YAML helpers: shared code holds no visible text, so the consumer supplies the fallback name. */
export interface RuleYamlOptions {
  fallbackName?: string;
}

/** Why a YAML could not become a rule. The consumer turns the code and params into text in its language. */
export type YamlRuleError =
  | { code: 'not_object' }
  | { code: 'invalid_field'; params: { path: string; message: string } }
  | { code: 'syntax'; params: { message: string } };

export function ruleToYaml(rule: Partial<AutomationRule>, options: RuleYamlOptions = {}): string {
  const clean: Record<string, any> = {
    id: rule.id || 'rule-nueva',
    name: rule.name || options.fallbackName || '',
    description: rule.description || '',
    category: rule.category || 'hibrido',
    enabled: rule.enabled ?? true,
    cooldownMinutes: rule.cooldownMinutes ?? 5,
    triggers: rule.triggers?.length ? rule.triggers : legacyTrigger(rule) ? [legacyTrigger(rule)] : [{ domain: 'casa', event: 'state_changed' }],
    conditions: rule.conditions || [],
    actions: rule.actions || [],
  };

  return stringify(clean, { indent: 2 });
}

export function yamlToRule(yamlText: string, options: RuleYamlOptions = {}): { valid: boolean; rule?: AutomationRule; error?: YamlRuleError } {
  try {
    const raw = parse(yamlText);
    if (!raw || typeof raw !== 'object') {
      return { valid: false, error: { code: 'not_object' } };
    }

    // Ensure minimal default values if they are missing from the YAML
    // Accepts both forms: `triggers` (several) and `trigger` (one, the old format).
    const { trigger: oldTrigger, ...rest } = raw as Record<string, unknown>;
    const triggers = Array.isArray(rest.triggers) ? rest.triggers : oldTrigger ? [oldTrigger] : undefined;
    const candidate = {
      ...rest,
      ...(triggers ? { triggers } : {}),
      id: rest.id || `rule-${Date.now()}`,
      name: rest.name || options.fallbackName || '',
      description: rest.description || '',
      category: rest.category || 'hibrido',
      enabled: rest.enabled ?? true,
      cooldownMinutes: rest.cooldownMinutes ?? 5,
      conditions: rest.conditions || [],
      actions: rest.actions || [],
      yaml: yamlText,
      triggerCount: rest.triggerCount || 0,
      createdAt: rest.createdAt || Date.now(),
      updatedAt: Date.now(),
    };

    const parsed = AutomationRuleSchema.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue.path.join('.');
      return {
        valid: false,
        error: { code: 'invalid_field', params: { path, message: issue.message } },
      };
    }

    return { valid: true, rule: parsed.data };
  } catch (err: any) {
    return {
      valid: false,
      error: { code: 'syntax', params: { message: String(err.message ?? '') } },
    };
  }
}
