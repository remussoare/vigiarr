import type { Hub } from '../realtime/hub.js';
import type { IMediaService } from './types.js';

export interface MediaWatcher {
  broadcastNow(): Promise<void>;
  start(intervalMs?: number): void;
  stop(): void;
}

export function createMediaWatcher(hub: Hub, mediaService: IMediaService): MediaWatcher {
  let timer: NodeJS.Timeout | null = null;
  let inFlight = false;
  let activeIntervalMs = 4000;
  let idleIntervalMs = 20_000;
  let running = false;

  const scheduleNext = (delayMs: number) => {
    if (!running) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void tick();
    }, delayMs);
    timer.unref?.();
  };

  async function broadcastNow(): Promise<void> {
    if (!hub.hasSubscribers('media.queue') || inFlight) return;
    inFlight = true;
    let hasActive = false;
    try {
      const downloads =
        typeof mediaService.getDownloads === 'function'
          ? await mediaService.getDownloads()
          : (await mediaService.getOverview()).downloads;
      hasActive = downloads.length > 0;
      const totalSpeedBytes = downloads
        .filter((d) => d.status === 'downloading')
        .reduce((sum, d) => sum + d.speedBytesPerSec, 0);

      hub.publish('media.queue', {
        downloads,
        totalSpeedBytes,
      });
    } catch {
      // silently ignore transient errors in background polling
    } finally {
      inFlight = false;
    }
    if (running) scheduleNext(hasActive ? activeIntervalMs : idleIntervalMs);
  }

  async function tick() {
    if (!hub.hasSubscribers('media.queue')) {
      scheduleNext(idleIntervalMs);
      return;
    }
    await broadcastNow();
  }

  function start(intervalMs = 4000) {
    if (running) return;
    running = true;
    activeIntervalMs = intervalMs;
    idleIntervalMs = Math.max(20_000, intervalMs * 5);
    scheduleNext(activeIntervalMs);
  }

  function stop() {
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return {
    broadcastNow,
    start,
    stop,
  };
}
