import { createHmac } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeApp } from './helpers.js';
import { ADMIN_PASS, adminCookie } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';
import { randomBytes } from 'node:crypto';
import {
  pollProjectDeploysOnce,
  verifyWebhookRequest,
  type GitPort,
} from '../src/server/projects/git-deploy.js';
import type { ComposeRunner } from '../src/server/projects/compose.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('Universal Git / Webhook / Polling Auto-Deploy', () => {
  it('verifies Forgejo, GitHub, GitLab and Bearer signatures and filters branches', () => {
    const secret = 'super-secret-token-12345';
    const bodyMain = JSON.stringify({
      ref: 'refs/heads/main',
      after: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      head_commit: { message: 'feat: release 1.0\nmore details' },
    });
    const sig = createHmac('sha256', secret).update(bodyMain, 'utf8').digest('hex');

    // Forgejo
    const f = verifyWebhookRequest({ 'x-forgejo-signature': sig }, bodyMain, secret, 'main');
    expect(f).toMatchObject({ ok: true, provider: 'forgejo', ignored: false, commitSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', commitMessage: 'feat: release 1.0' });
    expect(verifyWebhookRequest({ 'x-forgejo-signature': 'deadbeef' }, bodyMain, secret, 'main').ok).toBe(false);

    // GitHub
    const gh = verifyWebhookRequest({ 'x-hub-signature-256': `sha256=${sig}` }, bodyMain, secret, 'main');
    expect(gh).toMatchObject({ ok: true, provider: 'github', ignored: false });
    expect(verifyWebhookRequest({ 'x-hub-signature-256': 'sha256=bad' }, bodyMain, secret, 'main').ok).toBe(false);

    // GitLab
    const gl = verifyWebhookRequest({ 'x-gitlab-token': secret }, bodyMain, secret, 'main');
    expect(gl).toMatchObject({ ok: true, provider: 'gitlab', ignored: false });
    expect(verifyWebhookRequest({ 'x-gitlab-token': 'wrong' }, bodyMain, secret, 'main').ok).toBe(false);

    // Generic CI Bearer
    const ci = verifyWebhookRequest({ authorization: `Bearer ${secret}` }, '', secret, 'main');
    expect(ci).toMatchObject({ ok: true, provider: 'bearer', ignored: false });
    expect(verifyWebhookRequest({ authorization: 'Bearer wrong' }, '', secret, 'main').ok).toBe(false);

    // Missing signature
    expect(verifyWebhookRequest({}, bodyMain, secret, 'main')).toEqual({ ok: false, reason: 'missing_signature' });

    // Branch mismatch ignored
    const bodyDev = JSON.stringify({ ref: 'refs/heads/dev' });
    const sigDev = createHmac('sha256', secret).update(bodyDev, 'utf8').digest('hex');
    expect(verifyWebhookRequest({ 'x-forgejo-signature': sigDev }, bodyDev, secret, 'main')).toMatchObject({
      ok: true,
      provider: 'forgejo',
      ignored: true,
    });
  });

  it('configures git-deploy, deploys via signed Forgejo webhook, preserves .env, and polls watch/scheduled modes', async () => {
    const stacksDir = mkdtempSync(join(tmpdir(), 'vigiarr-git-deploy-'));
    temps.push(stacksDir);
    const appDir = join(stacksDir, 'myapp');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, 'compose.yaml'), 'services:\n  web:\n    image: nginx:alpine\n');
    writeFileSync(join(appDir, '.env'), 'SECRET_KEY=keep-me\n');

    let remoteSha = '1111111222222233333334444444555555566666';
    const gitCalls: string[] = [];
    const composeCalls: string[][] = [];
    let nowMs = 1_700_000_000_000;

    const fakeGit: GitPort = {
      async lsRemoteHead(_repoUrl, branch) {
        gitCalls.push(`ls-remote:${branch}`);
        return remoteSha;
      },
      async syncRepo(dir, _repoUrl, branch) {
        gitCalls.push(`sync:${branch}`);
        writeFileSync(join(dir, 'compose.yaml'), 'services:\n  web:\n    image: nginx:1.27-alpine\n');
        return { commitSha: remoteSha, commitMessage: 'chore: bump nginx', log: 'synced ok' };
      },
    };

    const fakeCompose: ComposeRunner = async (args) => {
      composeCalls.push(args);
      return { code: 0, stdout: 'ok', stderr: '' };
    };

    const { app, deps } = await makeApp({
      config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], stacksDir },
      git: fakeGit,
      compose: fakeCompose,
      clock: () => nowMs,
      deployPolling: false,
    });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    // 1. Save Git deploy config
    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/projects/myapp/git-deploy',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        repoUrl: 'https://git.example.com/user/myapp.git',
        branch: 'main',
        strategy: 'git_compose',
        webhookEnabled: true,
        pollMode: 'watch',
        pollMinutes: 2,
        buildOnDeploy: true,
      }),
    });
    expect(putRes.statusCode).toBe(200);
    const { projectId, config } = putRes.json();
    expect(config.webhookSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(config.pollMode).toBe('watch');
    expect(config.pollMinutes).toBe(2);

    // 2. Reject invalid webhook signature
    const badHook = await app.inject({
      method: 'POST',
      url: `/api/deploy/webhook/${projectId}?sync=1`,
      headers: { 'content-type': 'application/json', 'x-forgejo-signature': 'invalid' },
      body: JSON.stringify({ ref: 'refs/heads/main' }),
    });
    expect(badHook.statusCode).toBe(401);

    // 3. Valid Forgejo webhook deploys synchronously
    const payload = JSON.stringify({ ref: 'refs/heads/main', after: remoteSha });
    const sig = createHmac('sha256', config.webhookSecret).update(payload, 'utf8').digest('hex');
    const okHook = await app.inject({
      method: 'POST',
      url: `/api/deploy/webhook/${projectId}?sync=1`,
      headers: { 'content-type': 'application/json', 'x-forgejo-signature': sig },
      body: payload,
    });
    expect(okHook.statusCode).toBe(200);
    expect(okHook.json()).toMatchObject({ ok: true, status: 'passed', commitSha: remoteSha });
    expect(readFileSync(join(appDir, '.env'), 'utf8')).toBe('SECRET_KEY=keep-me\n');
    expect(composeCalls.some((c) => c.includes('up') && c.includes('--build'))).toBe(true);

    // 4. Watch polling: skips before 2 minutes, checks after 2 minutes, deploys only when SHA changes
    const pollDeps = { ...deps, config: { ...deps.config, stacksDir }, git: fakeGit, compose: fakeCompose, clock: () => nowMs };
    expect(await pollProjectDeploysOnce(pollDeps)).toBe(0); // just deployed at nowMs

    nowMs += 3 * 60_000; // +3 min > 2 min watch interval
    expect(await pollProjectDeploysOnce(pollDeps)).toBe(0); // same SHA -> no deploy

    remoteSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    nowMs += 3 * 60_000; // +3 min again with new SHA
    expect(await pollProjectDeploysOnce(pollDeps)).toBe(1); // new SHA -> auto-deployed!

    // 5. History records both runs
    const getRes = await app.inject({
      method: 'GET',
      url: '/api/admin/projects/myapp/git-deploy',
      headers: { cookie },
    });
    expect(getRes.statusCode).toBe(200);
    const { runs } = getRes.json();
    expect(runs).toHaveLength(2);
    expect(runs.map((r: any) => r.trigger)).toEqual(['watch', 'webhook']);

    await app.close();
  });
});
