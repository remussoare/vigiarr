import { desc, eq, inArray } from 'drizzle-orm';
import { ruleRuns, settings } from '../db/schema.js';
import type { Db } from '../db/index.js';
import { AutomationRuleSchema, type AutomationRule, ruleToYaml } from '@vigiarr/shared';
import { getTemplatesWithYaml } from './templates.js';

const RULES_KEY = 'automation.rules';
const SEED_CLEANUP_KEY = 'automation.seedCleanupDone';

export function listRules(db: Db): AutomationRule[] {
  try {
    const row = db.select().from(settings).where(eq(settings.key, RULES_KEY)).get();
    // Without saved rules there are none: templates are offered under "Templates", not as rules.
    if (!row || !row.value) {
      // New installation: there are no seeded templates to clean up.
      db.insert(settings).values({ key: SEED_CLEANUP_KEY, value: true }).onConflictDoNothing().run();
      return [];
    }

    const rawList = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    if (Array.isArray(rawList)) {
      const validRules: AutomationRule[] = [];
      let dropped = false;
      let migrated = false;
      const cleanup = !db.select().from(settings).where(eq(settings.key, SEED_CLEANUP_KEY)).get();
      if (cleanup) db.insert(settings).values({ key: SEED_CLEANUP_KEY, value: true }).onConflictDoNothing().run();
      for (const item of rawList) {
        // Templates used to be seeded as rules; those never touched are removed once (they remain under "Templates").
        if (cleanup && isUntouchedSeed(item)) {
          dropped = true;
          continue;
        }
        const parsed = AutomationRuleSchema.safeParse(item);
        if (parsed.success) {
          const rule = fixLegacyTemplate(parsed.data);
          // Rule saved with a single `trigger`: it becomes `triggers` and its YAML is rebuilt in the new form.
          const legacy = !!item && typeof item === 'object' && 'trigger' in item && !('triggers' in item);
          if (legacy) {
            rule.yaml = ruleToYaml(rule);
            migrated = true;
          }
          if (!rule.yaml) {
            rule.yaml = ruleToYaml(rule);
          }
          validRules.push(rule);
        }
      }
      if (dropped || migrated) saveAllRules(db, validRules);
      return validRules;
    }
    return [];
  } catch (err) {
    console.error('Error reading automation rules:', (err as Error).message);
    return [];
  }
}

const TEMPLATE_IDS = new Set(getTemplatesWithYaml().map((t) => t.id));
function isUntouchedSeed(item: unknown): boolean {
  const r = item as Partial<AutomationRule> | null;
  return !!r && TEMPLATE_IDS.has(String(r.id)) && !r.enabled && !r.triggerCount && r.createdAt === r.updatedAt;
}

/** The first templates came with a fixed garage and container: they are left like today's. */
function fixLegacyTemplate(rule: AutomationRule): AutomationRule {
  let changed = false;
  for (const a of rule.actions) {
    if (rule.id === 'tpl-docker-autorecover' && a.docker?.containerName === 'homeassistant') {
      a.docker.containerName = '{{container}}';
      changed = true;
    }
    if (rule.id === 'tpl-garage-auto-close' && a.casa?.entityId === 'cover.garaje') {
      a.casa.entityId = '';
      rule.triggers = [{ domain: 'casa', event: 'everyone_left' }];
      rule.conditions = [];
      rule.enabled = false;
      changed = true;
    }
  }
  if (changed) rule.yaml = ruleToYaml(rule);
  return rule;
}

export function saveAllRules(db: Db, rules: AutomationRule[]): void {
  const serialized = rules.map((r) => ({
    ...r,
    yaml: r.yaml || ruleToYaml(r),
  }));

  const existing = db.select().from(settings).where(eq(settings.key, RULES_KEY)).get();
  if (existing) {
    db.update(settings).set({ value: serialized as any }).where(eq(settings.key, RULES_KEY)).run();
  } else {
    db.insert(settings).values({ key: RULES_KEY, value: serialized as any }).run();
  }
}

export function getRule(db: Db, id: string): AutomationRule | undefined {
  const all = listRules(db);
  return all.find((r) => r.id === id);
}

export function saveRule(db: Db, input: AutomationRule): AutomationRule {
  // Goes through the schema: a rule with the old `trigger` is saved already as `triggers`.
  const rule = AutomationRuleSchema.parse(input);
  const all = listRules(db);
  const now = Date.now();
  // The YAML is always rebuilt from the fields: so an old one never remains that, when edited, would undo changes.
  const ruleWithYaml = {
    ...rule,
    yaml: ruleToYaml(rule),
    updatedAt: now,
  };

  const idx = all.findIndex((r) => r.id === rule.id);
  if (idx >= 0) {
    all[idx] = {
      ...all[idx],
      ...ruleWithYaml,
      triggerCount: all[idx].triggerCount,
      lastTriggeredAt: all[idx].lastTriggeredAt,
      createdAt: all[idx].createdAt || now,
    };
  } else {
    ruleWithYaml.createdAt = now;
    all.unshift(ruleWithYaml);
  }

  saveAllRules(db, all);
  return ruleWithYaml;
}

export function toggleRule(db: Db, id: string, enabled?: boolean): AutomationRule | undefined {
  const all = listRules(db);
  const rule = all.find((r) => r.id === id);
  if (!rule) return undefined;

  rule.enabled = enabled !== undefined ? enabled : !rule.enabled;
  rule.updatedAt = Date.now();
  rule.yaml = ruleToYaml(rule);
  saveAllRules(db, all);
  return rule;
}

export function deleteRule(db: Db, id: string): boolean {
  const all = listRules(db);
  const next = all.filter((r) => r.id !== id);
  if (next.length === all.length) return false;
  saveAllRules(db, next);
  return true;
}

export function recordRuleTrigger(db: Db, id: string, triggeredAt = Date.now()): void {
  const all = listRules(db);
  const rule = all.find((r) => r.id === id);
  if (!rule) return;

  rule.lastTriggeredAt = triggeredAt;
  rule.triggerCount = (rule.triggerCount || 0) + 1;
  saveAllRules(db, all);
}

// Minute in which each "at a time" trigger last fired. Saved so that a server restart
// within the same minute does not repeat it.
const TIME_FIRED_KEY = 'automation.timeFired';
export function getTimeFired(db: Db): Record<string, number> {
  const row = db.select().from(settings).where(eq(settings.key, TIME_FIRED_KEY)).get();
  const v = typeof row?.value === 'string' ? JSON.parse(row.value) : row?.value;
  return v && typeof v === 'object' ? (v as Record<string, number>) : {};
}
export function markTimeFired(db: Db, key: string, minute: number): void {
  const all = getTimeFired(db);
  all[key] = minute;
  // What is more than two days old no longer helps to prevent repeats.
  for (const [k, m] of Object.entries(all)) if (m < minute - 2 * 24 * 60) delete all[k];
  db.insert(settings).values({ key: TIME_FIRED_KEY, value: all as never }).onConflictDoUpdate({ target: settings.key, set: { value: all as never } }).run();
}

export interface RuleRunEntry {
  id: number;
  ruleId: string;
  ruleName: string;
  triggerInfo: string;
  status: 'ok' | 'error';
  durationMs: number;
  detail: string | null;
  at: number;
}

const MAX_RUNS_PER_RULE = 50;

export function recordRuleRun(
  db: Db,
  entry: {
    ruleId: string;
    ruleName: string;
    triggerInfo: string;
    status: 'ok' | 'error';
    durationMs: number;
    detail?: string | null;
    at: number;
  },
): void {
  try {
    db.insert(ruleRuns)
      .values({
        ruleId: entry.ruleId,
        ruleName: entry.ruleName,
        triggerInfo: entry.triggerInfo.slice(0, 300),
        status: entry.status,
        durationMs: Math.max(0, Math.round(entry.durationMs)),
        detail: entry.detail ? entry.detail.slice(0, 500) : null,
        at: entry.at,
      })
      .run();
    const rows = db
      .select({ id: ruleRuns.id })
      .from(ruleRuns)
      .where(eq(ruleRuns.ruleId, entry.ruleId))
      .orderBy(desc(ruleRuns.at), desc(ruleRuns.id))
      .all();
    if (rows.length > MAX_RUNS_PER_RULE) {
      const excess = rows.slice(MAX_RUNS_PER_RULE).map((r) => r.id);
      db.delete(ruleRuns).where(inArray(ruleRuns.id, excess)).run();
    }
  } catch {
    /* ignore */
  }
}

export function listRuleRuns(db: Db, ruleId: string, limit = MAX_RUNS_PER_RULE): RuleRunEntry[] {
  const safeLimit = Math.max(1, Math.min(limit, MAX_RUNS_PER_RULE));
  return db
    .select()
    .from(ruleRuns)
    .where(eq(ruleRuns.ruleId, ruleId))
    .orderBy(desc(ruleRuns.at), desc(ruleRuns.id))
    .limit(safeLimit)
    .all()
    .map((r) => ({
      id: r.id,
      ruleId: r.ruleId,
      ruleName: r.ruleName,
      triggerInfo: r.triggerInfo,
      status: r.status,
      durationMs: r.durationMs,
      detail: r.detail ?? null,
      at: r.at,
    }));
}
