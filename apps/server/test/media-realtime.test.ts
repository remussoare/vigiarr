import { describe, it, expect, vi } from 'vitest';
import { createHub } from '../src/realtime/hub.js';
import { createMediaWatcher } from '../src/media/realtime.js';
import { makeApp } from './helpers.js';
import { createMediaService } from '../src/media/service.js';

describe('Media realtime', () => {
  it('broadcasts queue updates to subscribed clients on media.queue topic', async () => {
    const hub = createHub();
    let receivedMessage: string | null = null;
    const fakeWs = {
      OPEN: 1,
      readyState: 1,
      send: (msg: string) => {
        receivedMessage = msg;
      },
    } as any;
    const client = hub.add(fakeWs, 'family');
    client.topics.add('media.queue');

    const { deps } = await makeApp({ hub });
    const mediaService = createMediaService(deps);
    const watcher = createMediaWatcher(hub, mediaService);

    await watcher.broadcastNow();

    expect(receivedMessage).not.toBeNull();
    const parsed = JSON.parse(receivedMessage!);
    expect(parsed.topic).toBe('media.queue');
    expect(parsed.payload.downloads).toBeDefined();
    expect(parsed.payload.totalSpeedBytes).toBeGreaterThan(0);

    watcher.stop();
  });

  it('uses lightweight getDownloads instead of full getOverview when broadcasting', async () => {
    const hub = createHub();
    const sent: string[] = [];
    const fakeWs = { OPEN: 1, readyState: 1, send: (msg: string) => sent.push(msg) } as any;
    const client = hub.add(fakeWs, 'family');
    client.topics.add('media.queue');

    const getOverview = vi.fn();
    const getDownloads = vi.fn().mockResolvedValue([
      {
        id: 'transmission:1',
        title: 'Live Movie',
        client: 'transmission',
        progress: 55,
        speedBytesPerSec: 10_000_000,
        etaSeconds: 45,
        status: 'downloading',
        priority: 'normal',
      },
    ]);

    const watcher = createMediaWatcher(hub, { getOverview, getDownloads } as any);
    await watcher.broadcastNow();

    expect(getDownloads).toHaveBeenCalledTimes(1);
    expect(getOverview).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    const parsed = JSON.parse(sent[0]);
    expect(parsed.payload.downloads).toHaveLength(1);
    expect(parsed.payload.totalSpeedBytes).toBe(10_000_000);
    watcher.stop();
  });
});
