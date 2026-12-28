import { describe, it, expect, beforeEach } from 'vitest';
import { makeApp } from './helpers.js';
import { dispatchAlerts, resetSentHistory } from '../src/notifications/dispatcher.js';
import { saveNotificationSettings } from '../src/notifications/store.js';
import type { AlertItem } from '@vigiarr/shared';

/** Fake fetch that records each message sent (Telegram text or ntfy title). */
function recorder(delayMs = 0) {
  const sent: { channel: 'telegram' | 'ntfy'; text: string }[] = [];
  const f = (async (url: string, init: { body: string }) => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const b = JSON.parse(init.body);
    sent.push(url.includes('telegram') ? { channel: 'telegram', text: b.text } : { channel: 'ntfy', text: b.title });
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, f };
}
const a = (id: string, level: AlertItem['level'] = 'grave', source: AlertItem['source'] = 'servidor'): AlertItem => ({ id, level, source, title: id, detail: 'd', timestamp: 0, icon: 'x' });

async function setup(delayMs = 0, telegramMin: AlertItem['level'] = 'grave', ntfy = false) {
  let now = 1_000_000;
  const rec = recorder(delayMs);
  const { deps } = await makeApp({ clock: () => now, notificationsFetch: rec.f });
  saveNotificationSettings(deps.db, {
    telegram: { enabled: true, botToken: 't', chatId: '1', minLevel: telegramMin },
    categories: { multimedia: true },
    ...(ntfy ? { ntfy: { enabled: true, url: 'http://ntfy.local', topic: 'v', minLevel: 'aviso' } } : {}),
  } as never);
  return { deps, sent: rec.sent, tick: (ms: number) => (now += ms) };
}

describe('Alert dispatch: serious bugs fixed', () => {
  beforeEach(() => resetSentHistory());

  it('an intermittent alert (restart loop) is notified when the grace period expires', async () => {
    const { deps, sent, tick } = await setup();
    for (let i = 0; i < 60; i++) {
      await dispatchAlerts(deps, i % 2 ? [] : [a('docker:container:restart:x', 'grave', 'docker')]);
      tick(5_000);
    }
    expect(sent.filter((s) => !s.text.includes('RESOLVED'))).toHaveLength(1);
    expect(sent.some((s) => s.text.includes('RESOLVED'))).toBe(false);
  });

  it('"resolved" only arrives when the alert has been gone for a while', async () => {
    const { deps, sent, tick } = await setup();
    await dispatchAlerts(deps, [a('servidor:raid:degradado:md0', 'critico')]);
    tick(5_000);
    await dispatchAlerts(deps, []);
    expect(sent.some((s) => s.text.includes('RESOLVED'))).toBe(false);
    tick(61_000);
    await dispatchAlerts(deps, []);
    expect(sent.filter((s) => s.text.includes('RESOLVED'))).toHaveLength(1);
  });

  it('two simultaneous dispatches do not duplicate the message', async () => {
    const { deps, sent } = await setup(30);
    await Promise.all([dispatchAlerts(deps, [a('servidor:raid:degradado:md0', 'critico')]), dispatchAlerts(deps, [a('servidor:raid:degradado:md0', 'critico')])]);
    expect(sent).toHaveLength(1);
  });

  it('muting an alert sends neither "resolved" nor reminders', async () => {
    const { deps, sent, tick } = await setup();
    const al = a('servidor:raid:degradado:md0', 'critico');
    await dispatchAlerts(deps, [al]);
    for (let i = 0; i < 3; i++) {
      tick(2 * 60 * 60_000);
      await dispatchAlerts(deps, [al], { silenced: new Set([al.id]) });
    }
    expect(sent).toHaveLength(1);
  });

  it('event alerts from a rule are sent once: no reminders and no "resolved"', async () => {
    const { deps, sent, tick } = await setup(0, 'info');
    const ev = a('rule:event:r1:jellyfin-1', 'info', 'media');
    await dispatchAlerts(deps, [ev]);
    tick(2 * 60 * 60_000);
    await dispatchAlerts(deps, [ev]);
    tick(25 * 60 * 60_000);
    await dispatchAlerts(deps, []);
    tick(2 * 60_000);
    await dispatchAlerts(deps, []);
    expect(sent).toHaveLength(1);
  });

  it('"resolved" goes only through the channel that received the alert', async () => {
    const { deps, sent, tick } = await setup(0, 'critico', true);
    await dispatchAlerts(deps, [a('servidor:smart:sda', 'aviso')]);
    expect(sent.map((s) => s.channel)).toEqual(['ntfy']);
    tick(5_000);
    await dispatchAlerts(deps, []);
    tick(61_000);
    await dispatchAlerts(deps, []);
    expect(sent.map((s) => s.channel)).toEqual(['ntfy', 'ntfy']);
  });
});

import { startAlertsRealtime } from '../src/alerts/realtime.js';
import { saveDismissedAlert } from '../src/alerts/store.js';

describe('Real-time evaluation', () => {
  beforeEach(() => resetSentHistory());

  const raidMonitor = () => ({ latest: () => ({ raid: [{ state: 'degradado', device: 'md0', pattern: '[_U]' }], disks: [] }), tick: async () => undefined }) as never;

  it('dismissing an alert that is still active does not send "resolved"', async () => {
    let now = 1_000_000;
    const rec = recorder();
    const { deps } = await makeApp({ clock: () => now, notificationsFetch: rec.f, monitor: raidMonitor() });
    deps.alertsRealtime?.stop();
    saveNotificationSettings(deps.db, { telegram: { enabled: true, botToken: 't', chatId: '1', minLevel: 'grave' } } as never);
    const rt = startAlertsRealtime(deps, { intervalMs: 3_600_000 });
    const md0 = () => rec.sent.filter((x) => x.text.includes('md0'));
    await rt.evaluateNow();
    expect(md0()).toHaveLength(1);
    saveDismissedAlert(deps.db, 'servidor:raid:degradado:md0');
    now += 5 * 60_000;
    const summary = await rt.evaluateNow();
    rt.stop();
    expect(summary.alerts.find((x) => x.id === 'servidor:raid:degradado:md0')).toBeUndefined();
    expect(md0()).toHaveLength(1);
  });

  it('evaluations requested at the same time run one at a time', async () => {
    let running = 0;
    let maxRunning = 0;
    const monitor = {
      latest: () => undefined,
      tick: async () => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        await new Promise((r) => setTimeout(r, 20));
        running--;
        return undefined;
      },
    } as never;
    const { deps } = await makeApp({ monitor });
    deps.alertsRealtime?.stop();
    const rt = startAlertsRealtime(deps, { intervalMs: 3_600_000 });
    await Promise.all([rt.evaluateNow(), rt.evaluateNow(), rt.evaluateNow()]);
    rt.stop();
    expect(maxRunning).toBe(1);
  });
});

import { getDismissedAlerts } from '../src/alerts/store.js';

describe('Dismissed alerts', () => {
  beforeEach(() => resetSentHistory());

  it('a dismissed alert that gets resolved shows again if the problem reappears', async () => {
    let now = 1_000_000;
    let degraded = true;
    const monitor = { latest: () => ({ raid: degraded ? [{ state: 'degradado', device: 'md0', pattern: '[_U]' }] : [], disks: [] }), tick: async () => undefined } as never;
    const { deps } = await makeApp({ clock: () => now, monitor });
    deps.alertsRealtime?.stop();
    const rt = startAlertsRealtime(deps, { intervalMs: 3_600_000 });
    const has = (s: { alerts: { id: string }[] }) => s.alerts.some((a) => a.id === 'servidor:raid:degradado:md0');
    expect(has(await rt.evaluateNow())).toBe(true);
    saveDismissedAlert(deps.db, 'servidor:raid:degradado:md0');
    expect(has(await rt.evaluateNow())).toBe(false);
    degraded = false;
    now += 10_000;
    await rt.evaluateNow();
    expect(getDismissedAlerts(deps.db).has('servidor:raid:degradado:md0')).toBe(true); // a short gap does not count
    now += 2 * 60_000;
    await rt.evaluateNow();
    degraded = true;
    now += 60_000;
    const back = await rt.evaluateNow();
    rt.stop();
    expect(has(back)).toBe(true);
  });
});

describe('Reminders', () => {
  beforeEach(() => resetSentHistory());

  it('after the last reminder, the daily alert does not say "Last reminder" again', async () => {
    const { deps, sent, tick } = await setup();
    const al = a('servidor:raid:degradado:md0', 'critico');
    for (const h of [0, 1, 4, 24, 24]) {
      tick(h * 60 * 60_000 + 1);
      await dispatchAlerts(deps, [al]);
    }
    expect(sent.map((s) => s.text.includes('Last reminder'))).toEqual([false, false, true, false, false]);
    expect(sent.at(-1)!.text).toContain('Still unresolved');
  });
});
