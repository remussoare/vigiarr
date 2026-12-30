import type { AppDeps } from '../app.js';
import { getOnvifCamera, listOnvifCamerasWithSecrets, type OnvifCameraSecret } from './onvif-store.js';
import { onvifCreatePullPoint, onvifPullMessages, onvifUnsubscribe, type OnvifMotionKind } from './onvif-client.js';
import { recordOnvifEvent, stopAllOnvifRecordings } from './onvif-events.js';
import { casaState } from './service.js';

export interface OnvifMotionStatus {
  state: 'connecting' | 'listening' | 'error' | 'disabled';
  active: boolean;
  kind: OnvifMotionKind | null;
  lastEventAt: number | null;
  lastEventKind: OnvifMotionKind | null;
  lastTopic: string | null;
  rawEventsCount: number;
  lastRawTopic: string | null;
  lastError: string | null;
}

export interface OnvifMotionPort {
  isMotionActive(camId: string): boolean;
  motionKind(camId: string): OnvifMotionKind | null;
  lastMotionAt(camId: string): number | null;
  getStatus(camId: string): OnvifMotionStatus;
  sync(): void;
  stop(): void;
  /** Used in tests to simulate an ONVIF motion event without a real camera. */
  setMotion(camId: string, active: boolean, kind?: OnvifMotionKind, topic?: string | null): void;
}

const AUTO_CLEAR_MS = 25_000;
const ERROR_BACKOFF_MIN_MS = 15_000;
const ERROR_BACKOFF_MAX_MS = 60_000;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    t.unref?.();
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Maintains lightweight ONVIF PullPoint event subscriptions for enabled cameras
 * so motion is reflected in real time on Home/Security and routed to Avisos / Telegram / ntfy.
 */
export function createOnvifMotionWatcher(
  deps: Pick<AppDeps, 'db' | 'config' | 'ha' | 'hub' | 'alertsRealtime' | 'onvifFetch' | 'go2rtc' | 'clock'> & { onvifMotion?: OnvifMotionPort },
  opts: { background?: boolean } = {},
): OnvifMotionPort {
  const clock = deps.clock ?? Date.now;
  const activeMap = new Map<string, boolean>();
  const kindMap = new Map<string, OnvifMotionKind>();
  const lastMotionMap = new Map<string, number>();
  const lastKindMap = new Map<string, OnvifMotionKind>();
  const lastTopicMap = new Map<string, string>();
  const rawCountMap = new Map<string, number>();
  const lastRawTopicMap = new Map<string, string>();
  const connStateMap = new Map<string, 'connecting' | 'listening' | 'error'>();
  const lastErrorMap = new Map<string, string>();
  const clearTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const loops = new Map<string, { key: string; ac: AbortController }>();
  let stopped = false;

  const notifyChange = () => {
    if (deps.hub?.hasSubscribers('casa.state')) {
      deps.hub.publish('casa.state', casaState(deps));
    }
    deps.alertsRealtime?.trigger(true);
  };

  const setMotion = (camId: string, active: boolean, kind: OnvifMotionKind = 'motion', topic?: string | null) => {
    const prev = activeMap.get(camId) === true;
    const prevKind = kindMap.get(camId);
    const oldTimer = clearTimers.get(camId);
    if (oldTimer) {
      clearTimeout(oldTimer);
      clearTimers.delete(camId);
    }
    if (active) {
      lastMotionMap.set(camId, clock());
      kindMap.set(camId, kind);
      lastKindMap.set(camId, kind);
      if (topic) lastTopicMap.set(camId, topic);
      // Auto-clear safety timer in case the camera only sends State=true without State=false
      const t = setTimeout(() => {
        clearTimers.delete(camId);
        if (activeMap.get(camId)) {
          activeMap.set(camId, false);
          kindMap.delete(camId);
          notifyChange();
        }
      }, AUTO_CLEAR_MS);
      t.unref?.();
      clearTimers.set(camId, t);
    } else {
      kindMap.delete(camId);
    }
    if (prev !== active || (active && prevKind !== kind)) {
      activeMap.set(camId, active);
      notifyChange();
      if (active && !prev) {
        const cam = getOnvifCamera(deps.db, deps.config.secretKey, camId);
        if (cam && cam.enabled) {
          void recordOnvifEvent(deps, cam, kind, topic, {
            isMotionActive: () => activeMap.get(camId) === true,
          }).catch(() => undefined);
        }
      }
    }
  };

  const runCameraLoop = async (cam: OnvifCameraSecret, signal: AbortSignal) => {
    let backoffMs = ERROR_BACKOFF_MIN_MS;
    const fetchImpl = deps.onvifFetch ?? fetch;

    while (!signal.aborted && !stopped) {
      let subUri: string | null = null;
      let hadValidSub = false;
      connStateMap.set(cam.id, 'connecting');
      try {
        subUri = await onvifCreatePullPoint(cam, fetchImpl);
        const subCreatedAt = Date.now();
        hadValidSub = true;
        backoffMs = ERROR_BACKOFF_MIN_MS;
        connStateMap.set(cam.id, 'listening');
        lastErrorMap.delete(cam.id);
        while (!signal.aborted && !stopped) {
          // Proactively rotate subscription every 4 min before PT10M expires so there is no blind window
          if (Date.now() - subCreatedAt > 4 * 60_000) {
            void onvifUnsubscribe(subUri, cam.username, cam.password, fetchImpl);
            subUri = null;
            break;
          }
          const { motion, kind, topic, rawCount, rawTopic } = await onvifPullMessages(subUri, cam.username, cam.password, fetchImpl, 5);
          if (rawCount > 0) {
            rawCountMap.set(cam.id, (rawCountMap.get(cam.id) ?? 0) + rawCount);
          }
          if (rawTopic) {
            lastRawTopicMap.set(cam.id, rawTopic);
          }
          if (motion !== null) {
            setMotion(cam.id, motion, kind ?? 'motion', topic);
          }
        }
      } catch (err) {
        if (subUri) {
          void onvifUnsubscribe(subUri, cam.username, cam.password, fetchImpl);
          subUri = null;
        }
        if (signal.aborted || stopped) break;
        if (hadValidSub) {
          // Subscription expired or camera dropped connection: reconnect quickly (1 s) without a 15 s blind gap
          await sleep(1000, signal);
        } else {
          connStateMap.set(cam.id, 'error');
          lastErrorMap.set(cam.id, (err as Error).message || 'ONVIF events unavailable');
          await sleep(backoffMs, signal);
          backoffMs = Math.min(backoffMs * 2, ERROR_BACKOFF_MAX_MS);
        }
      } finally {
        if (subUri && (signal.aborted || stopped)) {
          void onvifUnsubscribe(subUri, cam.username, cam.password, fetchImpl);
        }
      }
    }
  };

  const sync = () => {
    if (stopped || opts.background === false) return;
    let cams: OnvifCameraSecret[] = [];
    try {
      cams = listOnvifCamerasWithSecrets(deps.db, deps.config.secretKey).filter((c) => c.enabled);
    } catch {
      return;
    }

    const wanted = new Set<string>();
    for (const cam of cams) {
      wanted.add(cam.id);
      const key = `${cam.host}:${cam.port}:${cam.username}:${cam.eventsUri ?? ''}`;
      const cur = loops.get(cam.id);
      if (cur && cur.key === key) continue;
      if (cur) cur.ac.abort();
      const ac = new AbortController();
      loops.set(cam.id, { key, ac });
      void runCameraLoop(cam, ac.signal);
    }

    for (const [id, entry] of loops) {
      if (!wanted.has(id)) {
        entry.ac.abort();
        loops.delete(id);
        activeMap.delete(id);
        const t = clearTimers.get(id);
        if (t) clearTimeout(t);
        clearTimers.delete(id);
      }
    }
  };

  const stop = () => {
    stopped = true;
    for (const entry of loops.values()) entry.ac.abort();
    loops.clear();
    for (const t of clearTimers.values()) clearTimeout(t);
    clearTimers.clear();
    stopAllOnvifRecordings();
  };

  return {
    isMotionActive: (camId) => activeMap.get(camId) === true,
    motionKind: (camId) => (activeMap.get(camId) === true ? (kindMap.get(camId) ?? 'motion') : null),
    lastMotionAt: (camId) => lastMotionMap.get(camId) ?? null,
    getStatus: (camId) => ({
      state: connStateMap.get(camId) ?? (opts.background === false ? 'disabled' : 'connecting'),
      active: activeMap.get(camId) === true,
      kind: activeMap.get(camId) === true ? (kindMap.get(camId) ?? 'motion') : null,
      lastEventAt: lastMotionMap.get(camId) ?? null,
      lastEventKind: lastKindMap.get(camId) ?? null,
      lastTopic: lastTopicMap.get(camId) ?? null,
      rawEventsCount: rawCountMap.get(camId) ?? 0,
      lastRawTopic: lastRawTopicMap.get(camId) ?? null,
      lastError: lastErrorMap.get(camId) ?? null,
    }),
    sync,
    stop,
    setMotion,
  };
}
