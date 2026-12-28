import type { AppDeps } from '../app.js';
import { logAudit } from '../audit/log.js';
import { getNotificationSettings } from '../notifications/store.js';
import { sweepPhotos } from './photo.js';
import { closeExpired, pollOnce } from './telegram.js';
import { t as tr } from '../i18n/index.js';
import { expireDue, hasLiveTelegram, markCleaned, pruneButtons } from './store.js';

/** If another program uses the bot (409), retry every so often. */
export const CONFLICT_RETRY_MS = 5 * 60_000;
const SWEEP_EVERY_MS = 30_000;
const ERROR_RETRY_MS = 15_000;
/** If Telegram answers instantly (without waiting), it is not asked again before this time. */
const MIN_GAP_MS = 1_000;

interface State {
  /** Production only: in tests nobody starts timers or polling on their own. */
  enabled: boolean;
  polling: boolean;
  conflictWarned: boolean;
  timers: Set<NodeJS.Timeout>;
  abort: AbortController;
  stopped: boolean;
}
const states = new WeakMap<AppDeps, State>();
const stateOf = (deps: AppDeps): State => {
  let s = states.get(deps);
  if (!s) states.set(deps, (s = { enabled: false, polling: false, conflictWarned: false, timers: new Set(), abort: new AbortController(), stopped: false }));
  return s;
};

const nowOf = (deps: AppDeps) => (deps.clock ?? Date.now)();
const sleep = (st: State, ms: number) => new Promise<void>((res) => { const t = setTimeout(() => { st.timers.delete(t); res(); }, ms); t.unref?.(); st.timers.add(t); });

function shouldPollTelegram(deps: AppDeps): boolean {
  if (hasLiveTelegram(deps.db, nowOf(deps))) return true;
  const tg = getNotificationSettings(deps.db, deps.config.secretKey).telegram;
  return Boolean(tg?.enabled && tg.botToken?.trim() && (tg.chatId?.trim() || tg.casaChatId?.trim()));
}

/**
 * Listens to the Telegram bot via getUpdates whenever Telegram is enabled with an authorized chat
 * (for interactive `/menu` commands and alert action buttons) or while automation buttons remain live.
 */
export function ensurePolling(deps: AppDeps): void {
  const st = stateOf(deps);
  if (!st.enabled || st.polling || st.stopped || !shouldPollTelegram(deps)) return;
  st.polling = true;
  void (async () => {
    try {
      while (!st.stopped && shouldPollTelegram(deps)) {
        const t0 = Date.now();
        const r = await pollOnce(deps, 30, st.abort.signal).catch(() => 'error' as const);
        if (r === 'conflict') {
          if (!st.conflictWarned) {
            st.conflictWarned = true;
            const msg = tr('buttons.telegramConflict');
            console.warn(`AVISO: ${msg}`);
            logAudit(deps.db, { userId: null, action: 'buttons.telegram_conflict', target: 'telegram', details: { msg } }, deps.clock);
          }
          // Polling stops and is retried later.
          const t = setTimeout(() => { st.timers.delete(t); ensurePolling(deps); }, CONFLICT_RETRY_MS);
          t.unref?.();
          st.timers.add(t);
          return;
        }
        st.conflictWarned = false;
        if (r === 'error' || r === 'unset') await sleep(st, ERROR_RETRY_MS);
        else if (Date.now() - t0 < MIN_GAP_MS) await sleep(st, MIN_GAP_MS);
      }
    } finally {
      st.polling = false;
    }
  })();
}

/** Marks expired buttons as expired and leaves the messages without buttons. Returns how many messages it closed. */
export async function sweepButtons(deps: AppDeps): Promise<number> {
  const now = nowOf(deps);
  const groups = expireDue(deps.db, now);
  const token = getNotificationSettings(deps.db, deps.config.secretKey).telegram?.botToken?.trim();
  for (const rows of groups) {
    const row = rows[0];
    if (row.channel === 'telegram' && token && row.messageId != null) await closeExpired(deps, token, row).catch(() => undefined);
    markCleaned(deps.db, row.groupId); // ntfy cannot be edited and the alert is already rendered as expired
  }
  if (groups.some((g) => g[0].channel === 'alert')) deps.alertsRealtime?.trigger(true);
  pruneButtons(deps.db, now);
  sweepPhotos(deps);
  return groups.length;
}

/** Starts the expiry sweep and the Telegram polling (if there were pending buttons when restarting). Returns how to stop it. */
export function startButtons(deps: AppDeps, opts: { enabled?: boolean } = {}): () => void {
  const st = stateOf(deps);
  st.enabled = opts.enabled ?? process.env.NODE_ENV !== 'test';
  if (!st.enabled) return () => undefined;
  const timer = setInterval(() => void sweepButtons(deps).catch((e) => console.error('Botones:', (e as Error).message)), SWEEP_EVERY_MS);
  timer.unref?.();
  ensurePolling(deps);
  return () => {
    st.stopped = true;
    clearInterval(timer);
    st.abort.abort();
    for (const t of st.timers) clearTimeout(t);
  };
}
