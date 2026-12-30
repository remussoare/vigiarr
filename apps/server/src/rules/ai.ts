import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { AutomationRule, AiProvider, AiUsage, Language } from '@vigiarr/shared';
import { ruleToYaml, yamlToRule } from '@vigiarr/shared';
import type { AppDeps } from '../app.js';
import { getConnection } from '../connections/store.js';
import { getSettings } from '../settings/store.js';
import { connections } from '../db/schema.js';
import { fetchProviderModels, knownModels, pickDefaultModel } from '../connections/models.js';
import { buildAiContext, hasPhysicalActions, referenceProblems, type AiContext } from './ai-context.js';
import { CLEANUPARR_EVENTS, MIN_INTERVAL_SECONDS, RULE_CONDITIONS, RULE_EVENTS, ruleProblems, yamlErrorText } from './support.js';
import { getLanguage, t } from '../i18n/index.js';

/** English name of each panel language, used in the instructions to the model ("answer in …"). */
const LANGUAGE_NAME: Record<Language, string> = { en: 'English', es: 'Spanish' };
const languageName = (lang: Language): string => LANGUAGE_NAME[lang] ?? LANGUAGE_NAME.en;

export type AiActiveProvider = 'ollama' | 'openai' | 'claude' | 'gemini' | 'openrouter' | 'opencode' | 'offline';

/** One of the rules the assistant proposes: ready to save, with what it lacks if it is not. */
export interface AiGeneratedRule {
  rule: AutomationRule;
  yaml: string;
  /** What prevents enabling it as is (empty = valid). */
  problems: string[];
  /** Warning added to the explanation: disabled because of problems or because it moves devices. */
  note: string;
}

export interface AiGenerationResult {
  /** The first rule (compatibility with callers that expect only one). */
  rule: AutomationRule;
  yaml: string;
  /** All the rules of the request (1 to 5). */
  rules: AiGeneratedRule[];
  explanation: string;
  source?: AiActiveProvider;
  model?: string;
  /** What the generation spent (all calls, the correction one included). */
  usage?: AiUsage;
}

export interface AiProviderInfo {
  service: 'ollama' | 'openai' | 'claude' | 'gemini' | 'openrouter' | 'opencode';
  name: string;
  configured: boolean;
  url: string | null;
  status: 'ok' | 'error' | 'unset';
  error: string | null;
  defaultModel: string;
}

export interface AiStatusResult {
  provider: AiProvider;
  activeProvider: AiActiveProvider;
  model: string;
  /** Model chosen by hand for the active provider (empty = automatic). */
  customModel: string;
  /** Recommended for the active provider (or the preferred one even if not yet configured). */
  defaultModel: string;
  configured: boolean;
  url: string | null;
  status: 'ok' | 'error' | 'unset';
  error: string | null;
  ollamaConfigured: boolean;
  openaiConfigured: boolean;
  claudeConfigured: boolean;
  geminiConfigured: boolean;
  openrouterConfigured: boolean;
  providers: Record<'ollama' | 'openai' | 'claude' | 'gemini' | 'openrouter' | 'opencode', AiProviderInfo>;
}

type AiService = 'ollama' | 'openai' | 'claude' | 'gemini' | 'openrouter' | 'opencode';
const AI_SERVICES: AiService[] = ['ollama', 'openai', 'claude', 'gemini', 'openrouter', 'opencode'];
/** Automatic mode order: local and private first. */
const AUTO_ORDER: AiService[] = ['ollama', 'claude', 'gemini', 'openrouter', 'opencode', 'openai'];
const NAMES: Record<AiService, string> = {
  ollama: 'Ollama (Local / Privado)',
  openai: 'OpenAI / Compatible',
  claude: 'Anthropic Claude',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter (Multi-Proveedor)',
  opencode: 'OpenCode Go',
};

/** A model from another family (e.g. gpt-… with Gemini) is no good: it is ignored and the recommended one is used. */
function isMismatchedModel(provider: string, model: string): boolean {
  if (!model) return false;
  const m = model.toLowerCase();
  if (provider === 'gemini') return m.startsWith('gpt-') || m.startsWith('o1') || m.startsWith('claude-') || m.startsWith('llama');
  if (provider === 'claude') return m.startsWith('gpt-') || m.startsWith('o1') || m.startsWith('gemini-') || m.startsWith('llama');
  if (provider === 'openai') return m.startsWith('claude-') || m.startsWith('gemini-') || m.startsWith('llama');
  if (provider === 'ollama') return m.startsWith('gpt-') || m.startsWith('o1') || m.startsWith('claude-') || m.startsWith('gemini-');
  return false;
}

export function getAiStatus(deps: AppDeps): AiStatusResult {
  const settings = getSettings(deps.db);
  const preferred = settings.aiProvider ?? 'auto';
  const rows = Object.fromEntries(AI_SERVICES.map((svc) => [svc, deps.db.select().from(connections).where(eq(connections.service, svc)).get()])) as Record<AiService, typeof connections.$inferSelect | undefined>;
  // Ollama only needs the URL; cloud ones also need their key.
  const isConfigured = (svc: AiService) => Boolean(rows[svc]?.url) && (svc === 'ollama' || Boolean(rows[svc]?.apiKeyEnc));

  const providers = Object.fromEntries(
    AI_SERVICES.map((svc) => [
      svc,
      {
        service: svc,
        name: NAMES[svc],
        configured: isConfigured(svc),
        url: rows[svc]?.url ?? null,
        status: rows[svc]?.lastStatus ?? 'unset',
        error: rows[svc]?.lastError ?? null,
        // Only from the provider's real, already-loaded list; without it there is no recommended model.
        defaultModel: pickDefaultModel(svc, knownModels(svc)) ?? '',
      },
    ]),
  ) as Record<AiService, AiProviderInfo>;

  let activeProvider: AiActiveProvider = 'offline';
  if (preferred !== 'offline' && preferred !== 'auto' && isConfigured(preferred)) activeProvider = preferred;
  else if (preferred === 'auto') {
    // In automatic mode the one that failed its last test is skipped.
    activeProvider = AUTO_ORDER.find((svc) => isConfigured(svc) && rows[svc]?.lastStatus !== 'error') ?? 'offline';
  }
  const activeRow = activeProvider === 'offline' ? undefined : rows[activeProvider];

  // The chosen model is only valid for the provider it was chosen with.
  const modelFor = settings.aiModelFor ?? preferred;
  const chosen = settings.aiModel?.trim() && modelFor === (preferred === 'auto' ? 'auto' : activeProvider) ? settings.aiModel.trim() : '';
  const customModel = isMismatchedModel(activeProvider, chosen) ? '' : chosen;
  const forDefault: AiService | undefined = activeProvider !== 'offline' ? activeProvider : preferred !== 'auto' && preferred !== 'offline' ? preferred : undefined;
  const defaultModel = forDefault ? providers[forDefault].defaultModel : '';

  return {
    provider: preferred,
    activeProvider,
    model: customModel || (activeProvider === 'offline' ? '' : defaultModel),
    customModel,
    defaultModel,
    configured: activeProvider !== 'offline',
    url: activeRow?.url ?? null,
    status: activeRow?.lastStatus ?? 'unset',
    error: activeRow?.lastError ?? null,
    ollamaConfigured: providers.ollama.configured,
    openaiConfigured: providers.openai.configured,
    claudeConfigured: providers.claude.configured,
    geminiConfigured: providers.gemini.configured,
    openrouterConfigured: providers.openrouter.configured,
    providers,
  };
}

/** Actual model to generate with: the chosen one or, if none, the one due from the provider's current list (1 h cache). */
const modelCache = new Map<string, { at: number; model: string | undefined }>();
async function resolveModel(svc: AiService, conn: { url: string; apiKey: string | null }, custom: string, fetchImpl: typeof fetch): Promise<string> {
  if (custom) return custom;
  const k = `${svc}|${conn.url}`;
  const hit = modelCache.get(k);
  if (hit && Date.now() - hit.at < 3_600_000 && hit.model) return hit.model;
  const list = await fetchProviderModels(svc, conn, fetchImpl).catch(() => null);
  const model = list?.recommended ?? '';
  // Without a real list there is no model: the provider's reason (key, network…) is given if there is one.
  if (!model) throw new Error(list?.error && list.error !== 'url_missing' ? list.error : t('ai.error.modelList'));
  if (list?.source === 'api') modelCache.set(k, { at: Date.now(), model });
  return model;
}

/** Triggers of what the model returns: "triggers" (several) or "trigger" (one, the old form). */
function rawTriggers(raw: LlmRule): AutomationRule['triggers'] {
  if (Array.isArray(raw.triggers)) return raw.triggers;
  return raw.trigger ? [raw.trigger] : [];
}

export function buildSystemPrompt(appContext: string, opts: { cleanuparr?: boolean; language?: Language } = {}): string {
  const lang = opts.language ?? getLanguage();
  // Cleanuparr triggers are only offered if it is connected.
  const offered = (ev: string[]) => (opts.cleanuparr ? ev : ev.filter((e) => !(CLEANUPARR_EVENTS as readonly string[]).includes(e)));
  const events = Object.entries(RULE_EVENTS).map(([d, ev]) => `  - ${d}: ${offered(ev).join(', ')}`).join('\n');
  const cleanuparrHelp = opts.cleanuparr
    ? ' With Cleanuparr: cleanuparr_removed = it removes downloads ({{cantidad}}, {{motivo}}), cleanuparr_cleaned = it cleans already-seeded downloads ({{cantidad}}, {{motivo}}), cleanuparr_strikes = it gives strikes ({{cantidad}}, {{tipo}}), cleanuparr_unhealthy = a download client or an Arr stops responding ({{device}} = name, {{tipo}}, {{error}}), cleanuparr_job_failed = one of its jobs fails ({{trabajo}}, {{cantidad}}). Cleanuparr only gives counters, no download titles.'
    : '';
  return `You are the AI engine of Vigiarr, a platform to control the home, the server and media.
Your goal is to turn the user's request into one or more valid reactive automation rules in strict JSON.
Use ONLY the options listed: anything else makes the rule impossible to save.
Language: the user's request may be in any language, but you MUST write everything meant for people (rule "name", "description", alert titles and details, Telegram/ntfy messages, button labels and the "explanation") in ${languageName(lang)}. Keep every id, enum value, JSON key and {{variable}} exactly as specified below (never translate them).

Required structure of EACH rule:
{
  "name": "Short descriptive name",
  "description": "Short explanation of the automation",
  "category": "casa" | "seguridad" | "servidor" | "docker" | "media" | "hibrido",
  "cooldownMinutes": 5,
  "triggers": [
    {
      "domain": "casa" | "docker" | "servidor" | "media" | "schedule",
      "event": "one of the triggers of its domain (list below)",
      "entityId": "required in state_changed: exact entity_id from the device list",
      "from": "in state_changed: origin state, \"*\" = any",
      "to": "in state_changed: target state, \"*\" = any (e.g. \"every time it turns on or off\" = from \"*\", to \"*\")",
      "forMinutes": "optional in state_changed: the new state must hold for this many minutes (\"for at least\")",
      "at": "required in the time trigger: time \"HH:MM\" (24 h), for example \"23:00\"",
      "weekdays": "optional in time: days of the week, 1 = Monday … 7 = Sunday; without it, every day",
      "containerName": "optional in container_down: exact container name",
      "threshold": 90,
      "mount": "optional in disk_threshold",
      "intervalSeconds": 60,
      "mediaSource": "jellyfin" | "plex" | "radarr" | "sonarr" | "any",
      "mediaType": "movie" | "tv" | "all"
    }
  ],
  "conditions": [
    { "type": "presence", "target": "everyone_away", "operator": "is_true" | "is_false" },
    { "type": "disk_percent", "operator": ">=" | "<", "value": 90 },
    { "type": "device_state", "target": "exact entity_id from the list", "operator": "==" | "!=", "value": "Home Assistant state: on, off, open, closed, home, not_home, cool, heat…" },
    { "type": "time_range", "after": "22:00", "before": "06:00", "weekdays": [1, 2, 3, 4, 5] }
  ],
  "actions": [
    {
      "type": "alert" | "telegram" | "ntfy" | "casa_action" | "camera_motion" | "docker_restart" | "docker_stop" | "docker_start" | "media_pause_torrents" | "media_resume_torrents" | "delay" | "webhook",
      "seconds": "only for delay: number of seconds to wait (1-3600)",
      "url": "only for webhook: http(s) URL (accepts {{variables}})",
      "method": "only for webhook: GET | POST | PUT (default POST)",
      "body": "only for webhook: optional request body (accepts {{variables}})",
      "alert": { "level": "info" | "aviso" | "grave" | "critico", "title": "…", "detail": "…", "icon": "Material Symbols icon name", "camera": "optional: exact entity_id of a camera from the list; its snapshot at that moment is sent with the message", "poster": "optional: true = the poster of the movie or series of the trigger is sent (only with Media triggers; cannot be combined with camera)", "buttons": [{ "label": "button text", "do": { "kind": "casa", "entityId": "exact entity_id", "action": "…the same list as casa" } | { "kind": "dismiss" } | { "kind": "link", "url": "link (accepts variables); empty = the public address of Vigiarr" }, "then": { "label": "text of the new button", "do": { … } } }], "buttonTtlMinutes": "optional: 1-1440, default 10" },
      "telegram": { "message": "Text of the message to send directly through Telegram", "target": "avisos" | "casa", "silent": "optional, true = arrives without sound", "camera": "as in alert", "buttons": "as in alert", "buttonTtlMinutes": "as in alert" },
      "ntfy": { "title": "optional", "message": "Text of the ntfy notification", "target": "avisos" | "casa", "priority": "min" | "low" | "default" | "high" | "urgent", "tags": ["optional, up to 5: ntfy emojis by name (warning, tada, house…)"], "click": "optional: URL opened on tap (accepts variables)", "icon": "optional: URL of an icon", "markdown": "optional: true = the message uses markdown", "camera": "as in alert", "buttons": "as in alert", "buttonTtlMinutes": "as in alert" },
      "casa": { "entityId": "exact entity_id from the list", "action": "turn_on" | "turn_off" | "toggle" | "open" | "close" | "stop" | "lights_off" | "brightness" | "position" | "mode" | "temperature" | "preset" | "fan" | "swing" | "activate", "value": "number or text depending on the action (below)" },
      "cameraMotion": { "scope": "indoor" | "outdoor" | "all" | "camera", "cameraId": "optional: exact onvif:... id when scope is camera", "enabled": true | false },
      "docker": { "containerName": "exact name, or {{container}} for the one that went down", "action": "restart" | "start" | "stop" }
    }
  ],
  "explanation": "Short explanation, in ${languageName(lang)}, of the logic adopted and the decisions taken (only in the single rule, or once at the root if there are several)"
}

Response format: if ONE rule is enough, return that rule. If several are needed, return { "rules": [ {rule}, {rule} ], "explanation": "…" } with 1 to 5 rules.
When to split into several rules: a rule runs ALL its actions whatever trigger fires and has no "if… then…" inside. So use several rules when the request asks for different actions depending on the trigger ("at sunrise turn off and at sunset turn on"), opposite actions (turn on and off), or adds "and also when…" with a different trigger. Each rule gets its own clear name; those of the same request share a prefix (e.g. "Fence: off at dawn", "Fence: on at dusk") so they read together.
Example: "at sunrise turn off the garden light, at sunset turn it on, and if I turn it on by hand during the day turn it off after 5 minutes" = 3 rules: (1) sun sunrise → turn off; (2) sun sunset → turn on; (3) state_changed of the light to "on" with forMinutes 5 and sun condition "day" → turn off.

The rule fires with ANY of its "triggers" (there can be several); ALL its "conditions" must hold.
Triggers by domain:
${events}
Meaning: state_changed = a device changes state (from → to, as in Home Assistant; with forMinutes it only fires if the new state holds for that time); everyone_away = activity on sensors (motion, doors, windows) with the house empty; everyone_left = the last person leaves home; someone_home = someone arrives (with entityId of a person person.x: that person arrives); someone_left = someone leaves (with entityId: that person leaves); disk_threshold = a disk exceeds the threshold; container_down = a container stops because of an error; the media ones = a new movie or series arrives (jellyfin_item_added, media_imported, radarr_imported, sonarr_imported); download_failed = Radarr or Sonarr discard a download, also when Cleanuparr removes it ({{title}}, {{motivo}}, {{origen}} = Radarr or Sonarr, {{por}} = "Cleanuparr" if it removed it); interval = every X seconds (minimum ${MIN_INTERVAL_SECONDS}); time = at a specific time (optionally only certain days), in the server's time; sun = sunrise ("sunrise") or sunset ("sunset") with "sunEvent" and "offsetMinutes" (negative = before); numeric_state = a numeric sensor (entityId sensor.x) goes above "above" and/or below "below" (accepts forMinutes). ${cleanuparrHelp} Extra conditions: "sun" with value "day" or "night"; "numeric_state" with target (sensor) and above/below.
Available conditions: ${RULE_CONDITIONS.join(', ')}. device_state compares the current state of a device; time_range is a window between two times that can cross midnight.
Device actions (casa_action) by type: light: turn_on (with action "brightness" and value 0-100 to turn on at that brightness), turn_off, toggle; blind: open, close, stop, position (value 0-100); climate: turn_off, mode (value = one of its modes, e.g. cool, heat, auto, dry, fan_only; an optional "temperature" also sets the degrees), temperature (value within its minimum and maximum), preset (value = one of its presets, e.g. eco, sleep), fan (value = one of its fan speeds) and swing (value = one of its swing modes); each climate device lists its modes, fan, swing and presets: use only those exact values; scene: activate; garage: open or close. Use only what the device type supports.
Actions run once when the trigger starts to hold, not while it stays the same.
Variables for texts (names are fixed, do not translate them): in every rule {{regla}} (rule name), {{hora}}, {{fecha}} (dd/mm/yyyy) and {{dia}} (weekday name); depending on the trigger {{device}}, {{estado}} (state in the panel language), {{estado_anterior}} (in state_changed), {{habitación}} (room), {{zone}}, {{state}}, {{entity_id}}, {{valor}} and {{unidad}} (numeric_state), {{container}}, {{mount}}, {{percent}}, {{title}}, {{year}}, {{type}}, {{sinopsis}} (trimmed synopsis), {{nota}} (one decimal; empty if none) and {{enlace}} (its page in Jellyfin or Plex; empty if none) in the new movie or series triggers, {{motivo}}, {{origen}}, {{cantidad}}, {{tipo}}, {{error}}, {{trabajo}}, {{por}}.
Telegram: "target" "casa" sends it to the Home chat and "avisos" (default) to the normal chat; "silent" true sends it without sound. ntfy: use "tags", "click", "icon" and "markdown" only if the user asks for them or clearly provides them (e.g. "with a link to …").
Photo and buttons (in alert, telegram and ntfy): "camera" sends that camera's snapshot with the message ("with a photo of the entrance camera"); "poster": true sends the poster of the new movie or series ("notify me on Telegram with the poster"), only with Media triggers, and is not used together with "camera"; to open its page, a button { "kind": "link", "url": "{{enlace}}" } (omit it if there is no link); "buttons" (maximum 3) are single-use buttons under the message, each with its "label" and what it does when pressed in "do": a device action ({ "kind": "casa", "entityId", "action", "value" } with the same actions as casa_action), { "kind": "link", "url": "…" } to open a link (does not accept "then") or { "kind": "dismiss" } if it should only remove the buttons. "then" (optional) is the button that replaces the pressed one ("Open" → "Close"). Use them only if the user asks to be able to do something from the message ("with a button to open the door"); a "Cancel" or "Nothing" button is { "kind": "dismiss" }.

Current state of this installation:
${appContext}

Guidelines:
1. If the user asks for movie or series alerts, prefer Jellyfin with event "jellyfin_item_added" and the variables {{title}} and {{year}} in the title and detail.
2. Use only the real IDs listed above. If the device they ask for is not there, leave entityId empty and say so in "explanation".
3. If the user asks to be notified when a device changes state, the trigger MUST be state_changed with its "entityId".
4. If the user mentions a periodic notification (every X time), use domain "schedule", event "interval", "intervalSeconds": X and action type "telegram" with "telegram": { "message": "..." }. If they ask for a specific time ("at 23:00", "Mondays at 8"), use event "time" with "at" and, if needed, "weekdays".
5. If the user mentions notifying via Telegram or mobile, give the alert the level "grave" to ensure immediate delivery through the notification channels.
6. To restart "the container that goes down" use docker_restart with containerName "{{container}}"; never another fixed container.
7. "If the light has been on for X minutes" = state_changed with "to": "on" and "forMinutes": X. "Only at night" or "between 22 and 6" = time_range condition. "Only if someone is home" = presence is_false; "if the AC is on cool" = device_state.
8. Keep each rule simple and do not exceed 5. Answer ONLY with the strict JSON, without \`\`\`json blocks or surrounding text.`;
}

/**
 * Extracts the FIRST complete JSON object from the model's response. Ignores <think> reasoning,
 * text before or after and ```json blocks; respects braces inside strings. If it is a list, the first rule.
 */
export function extractJson(content: string): unknown {
  const text = content.replace(/<think>[\s\S]*?<\/think>/gi, '');
  for (let start = text.search(/[[{]/); start !== -1; ) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) {
          try {
            const v = JSON.parse(text.slice(start, i + 1));
            const obj = Array.isArray(v) ? v.find((x) => x && typeof x === 'object') : v;
            if (obj && typeof obj === 'object') return obj;
          } catch {
            /* not valid JSON: keep searching */
          }
          break;
        }
      }
    }
    const next = text.slice(start + 1).search(/[[{]/);
    start = next === -1 ? -1 : start + 1 + next;
  }
  throw new Error(t('ai.error.noJson'));
}

/** Time budget for the whole generation: a reverse proxy in front usually cuts at 60-100 s. */
const TOTAL_BUDGET_MS = 100_000;
/** The most that is given to the first call. */
const FIRST_CALL_MS = 75_000;
/** The correction round is only done if at least this many ms remain. */
const MIN_RETRY_MS = 25_000;
const MAX_OUTPUT_TOKENS = 4096;
const MAX_RULES = 5;

type LlmRule = Partial<AutomationRule> & { trigger?: AutomationRule['triggers'][number] };
interface LlmAnswer {
  rules: LlmRule[];
  explanation: string;
}

/** What a call spent. `reported` = the provider said so; otherwise it is an estimate (characters / 4). */
interface LlmUsage {
  inputTokens: number;
  /** Only the answer, without the reasoning. */
  outputTokens: number;
  reasoningTokens: number;
  costUsd?: number;
  reported: boolean;
}

/** Token estimate from the text: ~4 characters per token. */
export const estimateTokens = (chars: number) => Math.ceil(chars / 4);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** An error from the model call that already knows what it cost (the response arrived but was unusable). */
class LlmError extends Error {
  constructor(message: string, public usage: LlmUsage) {
    super(message);
  }
}

/** Signal that aborts after `ms` (with a normal timer, not AbortSignal's internal one, so it can be tested). */
function timeoutSignal(ms: number): AbortSignal {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(new DOMException(`The operation was aborted due to timeout (${ms} ms)`, 'TimeoutError')), ms);
  (t as { unref?: () => void }).unref?.();
  return c.signal;
}

/** The model's response: a single rule (old format) or { rules: [...] }; 1 to 5 rules. */
function parseAnswer(content: string, reasoning = ''): LlmAnswer {
  let parsed: Record<string, any>;
  try {
    parsed = extractJson(content) as Record<string, any>;
  } catch (err) {
    if (!reasoning) throw err;
    parsed = extractJson(reasoning) as Record<string, any>;
  }
  const explanation = typeof parsed.explanation === 'string' && parsed.explanation.trim()
    ? parsed.explanation.trim()
    : t('ai.defaultExplanation');
  const list = Array.isArray(parsed.rules) ? parsed.rules.filter((r: unknown) => r && typeof r === 'object') : [];
  const rules: LlmRule[] = (list.length ? list : [parsed]).slice(0, MAX_RULES);
  for (const r of rules) delete (r as { explanation?: unknown }).explanation;
  return { rules, explanation };
}

async function queryLlm(
  provider: 'ollama' | 'openai' | 'claude' | 'gemini' | 'openrouter' | 'opencode',
  url: string,
  apiKey: string | null,
  model: string,
  prompt: string,
  systemPrompt: string,
  fetchImpl: typeof fetch,
  // Models that "think" (Gemini 2.5, DeepSeek…) are slow; generateRuleWithAi splits a total budget.
  timeoutMs = FIRST_CALL_MS,
  /** Conversation id (OpenCode Go requires it in `x-opencode-session`; the correction round uses the same one). */
  session?: string,
): Promise<LlmAnswer & { usage: LlmUsage }> {
  let content = '';
  let reasoning = '';
  let usage: LlmUsage | undefined;

  if (provider === 'ollama') {
    const ep = url.replace(/\/+$/, '') + '/api/chat';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const res = await fetchImpl(ep, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: model || 'llama3.2',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ],
        stream: false,
        format: 'json',
      }),
      signal: timeoutSignal(timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Ollama HTTP ${res.status}${errText ? `: ${errText.slice(0, 150)}` : ''}`);
    }
    const data = (await res.json()) as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
    content = data.message?.content ?? '';
    if (data.prompt_eval_count !== undefined || data.eval_count !== undefined) {
      usage = { inputTokens: num(data.prompt_eval_count), outputTokens: num(data.eval_count), reasoningTokens: 0, reported: true };
    }
  } else if (provider === 'claude') {
    const cleanUrl = url.replace(/\/+$/, '');
    const ep = cleanUrl.endsWith('/v1') ? `${cleanUrl}/messages` : `${cleanUrl}/v1/messages`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (apiKey) headers['x-api-key'] = apiKey;

    const res = await fetchImpl(ep, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: model || 'claude-3-5-haiku-20241022',
        max_tokens: MAX_OUTPUT_TOKENS,
        system: systemPrompt,
        messages: [
          { role: 'user', content: prompt },
        ],
        temperature: 0.2,
      }),
      signal: timeoutSignal(timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let errMsg = `Claude HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(errText);
        if (parsed.error?.message) errMsg = `Claude: ${parsed.error.message}`;
      } catch {}
      throw new Error(errMsg);
    }
    const data = (await res.json()) as { content?: Array<{ type: string; text?: string }>; usage?: { input_tokens?: number; output_tokens?: number } };
    content = data.content?.[0]?.text ?? '';
    if (data.usage) usage = { inputTokens: num(data.usage.input_tokens), outputTokens: num(data.usage.output_tokens), reasoningTokens: 0, reported: true };
  } else if (provider === 'gemini') {
    const cleanUrl = url.replace(/\/+$/, '');
    const m = model || 'gemini-1.5-flash';
    const targetModel = m.startsWith('models/') ? m.slice(7) : m;
    const baseEp = cleanUrl.endsWith('/v1beta')
      ? `${cleanUrl}/models/${encodeURIComponent(targetModel)}:generateContent`
      : `${cleanUrl}/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
    const ep = baseEp; // the key goes only in the x-goog-api-key header
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) headers['x-goog-api-key'] = apiKey;

    const res = await fetchImpl(ep, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      }),
      signal: timeoutSignal(timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let errMsg = `Gemini HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(errText);
        if (parsed.error?.message) errMsg = `Gemini: ${parsed.error.message}`;
      } catch {}
      throw new Error(errMsg);
    }
    const data = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string }>;
        };
      }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
    };
    const um = data.usageMetadata;
    // In Gemini the reasoning is separate from the response tokens.
    if (um) usage = { inputTokens: num(um.promptTokenCount), outputTokens: num(um.candidatesTokenCount), reasoningTokens: num(um.thoughtsTokenCount), reported: true };
    // Models that "think" return several parts (reasoning ones carry `thought`): the rest is joined.
    content = (data.candidates?.[0]?.content?.parts ?? []).filter((p) => !(p as { thought?: boolean }).thought).map((p) => p.text ?? '').join('');
  } else {
    // OpenAI / Compatible / OpenRouter / OpenCode Go: /chat/completions
    const cleanUrl = url.replace(/\/+$/, '');
    const ep = cleanUrl.endsWith('/v1') ? `${cleanUrl}/chat/completions` : `${cleanUrl}/v1/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://vigiarr.local';
      headers['X-Title'] = 'Vigiarr';
    }
    if (provider === 'opencode') {
      headers['x-opencode-session'] = session ?? randomUUID();
      headers['User-Agent'] = 'Vigiarr';
    }
    const label = provider === 'openrouter' ? 'OpenRouter' : 'OpenAI';
    const signal = timeoutSignal(timeoutMs);
    // Standard parameters some model does not support: if it returns 400 for one of them, it is retried without it (or with its new name).
    let jsonMode = true;
    let tokensParam: 'max_tokens' | 'max_completion_tokens' | null = 'max_tokens';
    let res!: Response;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetchImpl(ep, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: model || (provider === 'openrouter' ? 'anthropic/claude-3.5-haiku' : 'gpt-4o-mini'),
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
          // Output cap: keeps a "thinking" model from reasoning endlessly.
          ...(tokensParam ? { [tokensParam]: MAX_OUTPUT_TOKENS } : {}),
          temperature: 0.2,
          ...(provider === 'openrouter' ? { usage: { include: true } } : {}),
        }),
        signal,
      });
      if (res.ok || res.status !== 400) break;
      const errText = await res.clone().text().catch(() => '');
      if (tokensParam === 'max_tokens' && /max_completion_tokens/.test(errText)) tokensParam = 'max_completion_tokens';
      else if (tokensParam && /max_tokens|max_completion_tokens/.test(errText)) tokensParam = null;
      else if (jsonMode && /response_format|schema|json_object/.test(errText)) jsonMode = false;
      else break;
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let errMsg = `${label} HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(errText);
        if (parsed.error?.message) errMsg = `${label}: ${parsed.error.message}`;
      } catch {}
      throw new Error(errMsg);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string; reasoning?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number }; cost?: number };
    };
    if (data.usage) {
      // completion_tokens already includes the reasoning: it is separated to show them on their own.
      const reasoningTokens = num(data.usage.completion_tokens_details?.reasoning_tokens);
      usage = {
        inputTokens: num(data.usage.prompt_tokens),
        outputTokens: Math.max(0, num(data.usage.completion_tokens) - reasoningTokens),
        reasoningTokens,
        reported: true,
        // El coste solo es fiable en OpenRouter, que lo devuelve con `usage: { include: true }`.
        ...(provider === 'openrouter' && typeof data.usage.cost === 'number' ? { costUsd: data.usage.cost } : {}),
      };
    }
    const msg = data.choices?.[0]?.message;
    content = msg?.content ?? '';
    // Models that "think" sometimes leave the answer in the reasoning and `content` empty.
    reasoning = msg?.reasoning_content || msg?.reasoning || '';
  }

  // Without provider figures they are estimated from what was sent and received.
  const used: LlmUsage = usage ?? { inputTokens: estimateTokens(systemPrompt.length + prompt.length), outputTokens: estimateTokens(content.length), reasoningTokens: estimateTokens(reasoning.length), reported: false };
  try {
    return { ...parseAnswer(content, reasoning), usage: used };
  } catch (err: any) {
    // The response arrived but was unusable (broken JSON…): it cost tokens anyway.
    throw new LlmError(err?.message ?? t('ai.error.invalidResponse'), used);
  }
}

/** Fills in whatever the rule returned by the model lacks and validates it. */
function finishLlmRule(rawRule: LlmRule, prompt: string, ctx: AiContext, index = 0): { rule: AutomationRule; problems: string[] } {
  const complete: Partial<AutomationRule> = {
    // Always a fresh id: if the model repeats another rule's id, saving would overwrite it.
    id: `rule-${Date.now()}${index ? `-${index}` : ''}`,
    name: rawRule.name || prompt.slice(0, 40) || t('ai.defaultRuleName'),
    description: rawRule.description || prompt,
    category: rawRule.category || 'hibrido',
    enabled: true,
    aiGenerated: true,
    cooldownMinutes: Number.isFinite(rawRule.cooldownMinutes) ? rawRule.cooldownMinutes : 5,
    triggers: rawTriggers(rawRule).length ? rawTriggers(rawRule) : [{ domain: 'casa', event: 'state_changed' }],
    conditions: Array.isArray(rawRule.conditions) ? rawRule.conditions : [],
    actions: Array.isArray(rawRule.actions) ? rawRule.actions : [],
    triggerCount: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  const v = yamlToRule(ruleToYaml(complete, { fallbackName: t('ai.defaultRuleName') }), { fallbackName: t('ai.defaultRuleName') });
  if (!v.rule) return { rule: complete as AutomationRule, problems: [v.error ? yamlErrorText(v.error) : t('ai.error.invalidRule')] };
  // The YAML does not keep the "created with AI" mark: it is set again.
  v.rule.aiGenerated = true;
  return { rule: v.rule, problems: [...ruleProblems(v.rule, undefined, { cleanuparr: ctx.cleanuparr }), ...referenceProblems(v.rule, ctx)] };
}

/** Leaves the rule disabled if it has problems or moves things; `note` explains why. */
function finalize(rule: AutomationRule, problems: string[]): AiGeneratedRule {
  let note = '';
  if (problems.length) {
    rule.enabled = false;
    note = t('ai.note.disabledProblems', { problems: problems.join(' ') });
  } else if (hasPhysicalActions(rule) && rule.enabled) {
    rule.enabled = false;
    note = t('ai.note.disabledPhysical');
  }
  const yaml = ruleToYaml(rule);
  return { rule: { ...rule, yaml }, yaml, problems, note };
}

/** Without a timed-out trigger it is explained with provider, model and seconds. */
function isTimeout(err: any): boolean {
  return err?.name === 'TimeoutError' || /aborted due to timeout/i.test(String(err?.message));
}

/** Generation error that carries what was spent up to that point (at least the estimated context). */
export class AiGenerationError extends Error {
  constructor(message: string, public usage: AiUsage) {
    super(message);
  }
}

const costNoteOf = (svc: AiService): string | undefined => (svc === 'opencode' ? t('ai.costNote.opencode') : svc === 'ollama' ? t('ai.costNote.local') : undefined);

/** Adds up what each call spends to return a single `AiUsage`. */
function usageMeter(provider: AiService, started: number) {
  let context = 0, output = 0, reasoning = 0, calls = 0, cost: number | undefined, estimated = false;
  return {
    add(u: LlmUsage) {
      calls++;
      context += u.inputTokens;
      output += u.outputTokens;
      reasoning += u.reasoningTokens;
      if (u.costUsd !== undefined) cost = (cost ?? 0) + u.costUsd;
      if (!u.reported) estimated = true;
    },
    /** A call with no response (timeout, HTTP error): only what was sent is known, estimated. */
    addSent(chars: number) {
      this.add({ inputTokens: estimateTokens(chars), outputTokens: 0, reasoningTokens: 0, reported: false });
    },
    snapshot(): AiUsage {
      return {
        contextTokens: context,
        outputTokens: output,
        reasoningTokens: reasoning,
        totalTokens: context + output + reasoning,
        calls,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        ...(cost !== undefined ? { costUsd: cost } : {}),
        ...(costNoteOf(provider) ? { costNote: costNoteOf(provider) } : {}),
        ...(estimated ? { estimated: true } : {}),
      };
    },
  };
}

export async function generateRuleWithAi(
  prompt: string,
  deps: AppDeps,
  fetchImpl: typeof fetch = fetch,
): Promise<AiGenerationResult> {
  // The budget counts from here: context, model list and model calls share the same 100 s.
  const started = Date.now();
  const remaining = () => TOTAL_BUDGET_MS - (Date.now() - started);

  // 1. Real app context (home, people, disks, containers, media, channels and rules)
  const ctx = await buildAiContext(deps, prompt);

  // 2. Check the active AI configuration
  const status = getAiStatus(deps);

  if (status.activeProvider === 'offline' || !status.configured) {
    throw new Error(
      t('ai.error.noProvider')
    );
  }

  const conn = getConnection(deps.db, deps.config.secretKey, status.activeProvider);
  if (!conn?.url) {
    throw new Error(
      t('ai.error.noUrl', { provider: status.activeProvider.toUpperCase() })
    );
  }

  let model = status.model;
  let limitMs = FIRST_CALL_MS;
  const meter = usageMeter(status.activeProvider, started);
  const sysPrompt = buildSystemPrompt(ctx.text, { cleanuparr: ctx.cleanuparr });
  try {
    model = await resolveModel(status.activeProvider, conn, status.customModel, fetchImpl);
    const session = randomUUID();
    const ask = async (text: string, ms: number) => {
      limitMs = ms;
      try {
        const a = await queryLlm(status.activeProvider as AiService, conn.url, conn.apiKey, model, text, sysPrompt, fetchImpl, ms, session);
        meter.add(a.usage);
        return a;
      } catch (e: any) {
        // Even if it fails, the call may have spent tokens: those of the broken response or, at least, the context sent.
        if (e instanceof LlmError) meter.add(e.usage);
        else meter.addSent(sysPrompt.length + text.length);
        throw e;
      }
    };
    const check = (rules: LlmRule[]) => rules.map((r, i) => finishLlmRule(r, prompt, ctx, i));

    let answer = await ask(prompt, Math.max(1_000, Math.min(FIRST_CALL_MS, remaining())));
    let checked = check(answer.rules);
    // One correction round, with the problems of all rules at once and only if time remains.
    if (checked.some((c) => c.problems.length) && remaining() >= MIN_RETRY_MS) {
      const lista = checked.map((c, i) => `Rule ${i + 1} ("${c.rule.name}"): ${c.problems.length ? c.problems.join(' ') : 'no problems'}`).join('\n- ');
      const retry = `${prompt}\n\nYour previous answer:\n${JSON.stringify({ rules: answer.rules })}\n\nIt cannot be used because of this:\n- ${lista}\nFix them using only the ids and options from the list and return all the rules again in { "rules": [...] }. Keep writing the texts meant for people in ${languageName(getLanguage())}.`;
      try {
        const fixed = await ask(retry, remaining());
        answer = fixed;
        checked = check(answer.rules);
      } catch {
        // The correction failed or time ran out: the first rules are returned with their problems (disabled).
      }
    }
    const rules = checked.map((c) => finalize(c.rule, c.problems));
    const single = rules.length === 1;
    return {
      rule: rules[0].rule,
      yaml: rules[0].yaml,
      rules,
      // With a single rule the notice goes in the explanation, as always; with several it goes on each card.
      explanation: single ? answer.explanation + rules[0].note : answer.explanation,
      source: status.activeProvider,
      model,
      usage: meter.snapshot(),
    };
  } catch (err: any) {
    // Do not silence the failure: show the provider's real error to avoid confusion
    const why = isTimeout(err) ? t('ai.error.timeout', { model: model ? `${model} ` : '', seconds: Math.round(limitMs / 1000) }) : err.message || t('ai.error.unknown');
    // A failure before calling (model list) spent nothing, but the context was about to be sent: it is estimated.
    if (!meter.snapshot().calls) meter.addSent(sysPrompt.length + prompt.length);
    throw new AiGenerationError(
      t('ai.error.providerFailed', { provider: status.activeProvider.toUpperCase(), why }),
      meter.snapshot(),
    );
  }
}

export interface DockerDiagnosisResult {
  cause: string;
  fix: string;
  provider: AiActiveProvider;
  model: string;
}

/**
 * Uses the configured LLM provider to diagnose a failed Docker container or Git deploy
 * from sanitized logs & masked metadata, returning `{ cause, fix }` in the active panel language.
 */
export async function diagnoseDockerWithAi(
  deps: AppDeps,
  input: { kind: 'container' | 'deploy'; target: string; logTail: string; metadata?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<DockerDiagnosisResult> {
  const status = getAiStatus(deps);
  if (status.activeProvider === 'offline' || !status.configured) {
    throw new Error(t('ai.error.noProvider'));
  }
  const conn = getConnection(deps.db, deps.config.secretKey, status.activeProvider);
  if (!conn?.url) {
    throw new Error(t('ai.error.noUrl', { provider: status.activeProvider.toUpperCase() }));
  }

  const lang = getLanguage();
  const model = await resolveModel(status.activeProvider, conn, status.customModel, fetchImpl);
  const sysPrompt = `You are a senior Docker / Linux DevOps troubleshooter inside Vigiarr.
Analyze the sanitized log tail and metadata for a ${input.kind === 'deploy' ? 'failed Git/Compose deployment' : 'Docker container'} and reply ONLY with strict JSON:
{
  "cause": "Concise root-cause diagnosis (1-3 sentences)",
  "fix": "Concrete actionable fix steps (1-4 short sentences or commands)"
}
Write both "cause" and "fix" in ${languageName(lang)}. Do not wrap in markdown code fences.`;

  const userPrompt = [
    `Target (${input.kind}): ${input.target}`,
    input.metadata ? `Metadata:\n${input.metadata}` : '',
    `Last sanitized log lines:\n${input.logTail || '(no log output available)'}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const raw = await queryLlmRawJson(
    status.activeProvider,
    conn.url,
    conn.apiKey,
    model,
    userPrompt,
    sysPrompt,
    fetchImpl,
    45_000,
  );
  const cause = typeof raw.cause === 'string' && raw.cause.trim() ? raw.cause.trim() : t('ai.error.invalidResponse');
  const fix = typeof raw.fix === 'string' && raw.fix.trim() ? raw.fix.trim() : '';
  return { cause, fix, provider: status.activeProvider, model };
}

async function queryLlmRawJson(
  provider: AiService,
  url: string,
  apiKey: string | null,
  model: string,
  prompt: string,
  systemPrompt: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  let content = '';
  let reasoning = '';

  if (provider === 'ollama') {
    const ep = url.replace(/\/+$/, '') + '/api/chat';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetchImpl(ep, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: model || 'llama3.2',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ],
        stream: false,
        format: 'json',
      }),
      signal: timeoutSignal(timeoutMs),
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
    const data = (await res.json()) as { message?: { content?: string } };
    content = data.message?.content ?? '';
  } else if (provider === 'claude') {
    const cleanUrl = url.replace(/\/+$/, '');
    const ep = cleanUrl.endsWith('/v1') ? `${cleanUrl}/messages` : `${cleanUrl}/v1/messages`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' };
    if (apiKey) headers['x-api-key'] = apiKey;
    const res = await fetchImpl(ep, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: model || 'claude-3-5-haiku-20241022',
        max_tokens: 1024,
        system: systemPrompt,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2,
      }),
      signal: timeoutSignal(timeoutMs),
    });
    if (!res.ok) throw new Error(`Claude HTTP ${res.status}`);
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    content = data.content?.[0]?.text ?? '';
  } else if (provider === 'gemini') {
    const cleanUrl = url.replace(/\/+$/, '');
    const m = model || 'gemini-1.5-flash';
    const targetModel = m.startsWith('models/') ? m.slice(7) : m;
    const ep = cleanUrl.endsWith('/v1beta')
      ? `${cleanUrl}/models/${encodeURIComponent(targetModel)}:generateContent`
      : `${cleanUrl}/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers['x-goog-api-key'] = apiKey;
    const res = await fetchImpl(ep, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
      }),
      signal: timeoutSignal(timeoutMs),
    });
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const data = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> };
    content = (data.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
  } else {
    const cleanUrl = url.replace(/\/+$/, '');
    const ep = cleanUrl.endsWith('/v1') ? `${cleanUrl}/chat/completions` : `${cleanUrl}/v1/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://vigiarr.local';
      headers['X-Title'] = 'Vigiarr';
    }
    if (provider === 'opencode') {
      headers['x-opencode-session'] = randomUUID();
      headers['User-Agent'] = 'Vigiarr';
    }
    const res = await fetchImpl(ep, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: model || (provider === 'openrouter' ? 'anthropic/claude-3.5-haiku' : 'gpt-4o-mini'),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ],
        max_tokens: 1024,
        temperature: 0.2,
      }),
      signal: timeoutSignal(timeoutMs),
    });
    if (!res.ok) throw new Error(`${provider} HTTP ${res.status}`);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string; reasoning_content?: string; reasoning?: string } }> };
    const msg = data.choices?.[0]?.message;
    content = msg?.content ?? '';
    reasoning = msg?.reasoning_content || msg?.reasoning || '';
  }

  try {
    return extractJson(content) as Record<string, unknown>;
  } catch (err) {
    if (!reasoning) throw err;
    return extractJson(reasoning) as Record<string, unknown>;
  }
}
