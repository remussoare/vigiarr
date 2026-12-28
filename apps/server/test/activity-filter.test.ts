import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { activityRuns, maintenanceRuns } from '../src/db/schema.js';
import { activityFeed } from '../src/server/activity/store.js';

describe('Activity: "Show more" with a filter', () => {
  it('paginates within the filter: each page brings only failures and never skips any', async () => {
    const { deps } = await makeApp();
    deps.alertsRealtime?.stop();
    // 60 actions: one in five fails; plus successful maintenance tests.
    for (let i = 0; i < 60; i++) {
      deps.db.insert(activityRuns).values({ kind: 'casa', target: `casa:x${i}`, status: i % 5 === 0 ? 'failed' : 'passed', userId: null, by: 'admin', startedAt: 1_000_000 + i * 1000, finishedAt: 1_000_500 + i * 1000, steps: [], details: { title: `t${i}` } }).run();
    }
    for (let i = 0; i < 10; i++) deps.db.insert(maintenanceRuns).values({ task: 'smart_short', target: 'sda', status: i === 3 ? 'failed' : 'passed', startedAt: 1_000_200 + i * 5000, finishedAt: 1_000_300 + i * 5000 }).run();
    const fails: string[] = [];
    let page = activityFeed(deps as never, 'admin', { historyLimit: 5, filter: 'failed' });
    fails.push(...page.history.map((h) => h.id));
    while (page.more) {
      const last = page.history.at(-1)!;
      page = activityFeed(deps as never, 'admin', { historyLimit: 5, filter: 'failed', before: last.startedAt, beforeId: last.id });
      expect(page.history.length).toBeGreaterThan(0);
      fails.push(...page.history.map((h) => h.id));
    }
    expect(fails).toHaveLength(13); // 12 actions + 1 test
    expect(new Set(fails).size).toBe(13);
    const auto = activityFeed(deps as never, 'admin', { historyLimit: 50, filter: 'scheduled' });
    expect(auto.history.every((h) => h.source === 'scheduled')).toBe(true);
    expect(auto.history).toHaveLength(10);
  });
});
