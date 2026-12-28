import { eq } from 'drizzle-orm';
import type { AiUsage } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { settings } from '../db/schema.js';
import { buildAiContext } from './ai-context.js';
import { buildSystemPrompt, estimateTokens } from './ai.js';
import { listRules } from './store.js';

/** Accumulated spend of a provider in a month. */
export interface AiMonthUsage {
  tokens: number;
  generations: number;
  costUsd?: number;
}
type Ledger = Record<string, Record<string, AiMonthUsage>>;

const KEY = 'aiUsageMonthly';
const KEEP_MONTHS = 12;
const monthOf = (ts: number) => new Date(ts).toISOString().slice(0, 7);

function load(deps: AppDeps): Ledger {
  const row = deps.db.select().from(settings).where(eq(settings.key, KEY)).get();
  return row && row.value && typeof row.value === 'object' ? (row.value as Ledger) : {};
}

/** Adds a generation to the provider's monthly total (also called when it fails: the context was already spent). */
export function recordAiUsage(deps: AppDeps, provider: string, usage: AiUsage, now = Date.now()): void {
  const ledger = load(deps);
  const month = monthOf(now);
  const cur = ledger[month]?.[provider] ?? { tokens: 0, generations: 0 };
  const next: AiMonthUsage = { tokens: cur.tokens + usage.totalTokens, generations: cur.generations + 1 };
  if (cur.costUsd !== undefined || usage.costUsd !== undefined) next.costUsd = (cur.costUsd ?? 0) + (usage.costUsd ?? 0);
  ledger[month] = { ...ledger[month], [provider]: next };
  // Only the latest months: the rest is not shown anywhere.
  for (const m of Object.keys(ledger).sort().slice(0, -KEEP_MONTHS)) delete ledger[m];
  deps.db.insert(settings).values({ key: KEY, value: ledger }).onConflictDoUpdate({ target: settings.key, set: { value: ledger } }).run();
}

/** The current month's total per provider. */
export function monthlyAiUsage(deps: AppDeps, now = Date.now()): { month: string; providers: Record<string, AiMonthUsage> } {
  const month = monthOf(now);
  return { month, providers: load(deps)[month] ?? {} };
}

export interface AiContextEstimate {
  tokens: number;
  devices: number;
  containers: number;
  rules: number;
}
const estimateCache = new WeakMap<object, { at: number; value: AiContextEstimate }>();
const ESTIMATE_TTL_MS = 60_000;

/** Approximate size of what will be sent to the AI (app context + instructions), cached for ~60 s. */
export async function estimateAiContext(deps: AppDeps, now = Date.now()): Promise<AiContextEstimate> {
  const hit = estimateCache.get(deps);
  if (hit && now - hit.at < ESTIMATE_TTL_MS) return hit.value;
  const ctx = await buildAiContext(deps, '');
  const value: AiContextEstimate = {
    tokens: estimateTokens(buildSystemPrompt(ctx.text, { cleanuparr: ctx.cleanuparr }).length),
    devices: ctx.devices.size,
    containers: ctx.containers.size,
    rules: listRules(deps.db).length,
  };
  estimateCache.set(deps, { at: now, value });
  return value;
}
