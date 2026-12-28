import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { demoDocker } from './docker-fixtures.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import { activityFeed, flushActivity } from '../src/server/activity/store.js';

describe('Clean orphan volumes', () => {
  it('is recorded in Activity with what it freed and the response reports it', async () => {
    const docker = demoDocker();
    const { app, deps } = await makeApp({ docker });
    deps.alertsRealtime?.stop();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);
    const r = await app.inject({ method: 'POST', url: '/api/admin/docker/volumes/prune', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toHaveProperty('freedBytes');
    flushActivity?.(deps as never);
    const feed = activityFeed(deps as never, 'admin');
    const item = feed.history.find((i: { title: string }) => i.title === 'Orphan volumes cleanup');
    expect(item).toBeDefined();
    expect(item!.status).toBe('passed');
  });
});
