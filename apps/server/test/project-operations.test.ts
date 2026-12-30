import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';
import { deployProject, buildProject, deleteProject } from '../src/server/projects/operations.js';
import { upsertDeployConfig, startDeployRun, finishDeployRun, getDeployConfig } from '../src/server/projects/deploy-store.js';
import { activityFeed } from '../src/server/activity/store.js';
import type { ComposeRunner } from '../src/server/projects/compose.js';

function mkstacks(): string {
  const root = mkdtempSync(join(tmpdir(), 'vigiarr-ops-'));
  const dir = join(root, 'app');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'compose.yaml'), 'services:\n  web:\n    image: x:1\n');
  return root;
}

function mockCompose(scripts: Record<string, { stdout?: string; stderr?: string; code?: number }>): ComposeRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const fn = (async (args: string[]) => {
    calls.push(args);
    const key = args.slice(3).join(' ');
    const r = scripts[key] ?? {};
    return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', code: r.code ?? 0 };
  }) as ComposeRunner & { calls: string[][] };
  fn.calls = calls;
  return fn;
}

const CONFIG_JSON = JSON.stringify({ services: { web: { image: 'x:1' } } });
const CONFIG_BUILD = JSON.stringify({ services: { web: { image: 'x:1', build: { context: '.' } } } });

async function setup(scripts: Record<string, { stdout?: string; stderr?: string; code?: number }>) {
  const stacksDir = mkstacks();
  const compose = mockCompose(scripts);
  const ctx = await makeApp({ compose, config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], stacksDir } });
  return { ...ctx, compose, stacksDir };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

describe('deployment chain', () => {
  it('Save → Validate → Build → up -d in order (with build:)', async () => {
    const s = await setup({ 'config --format json': { stdout: CONFIG_BUILD } });
    const user = { id: 1, username: 'admin' };
    await deployProject({ ...s.deps, config: { stacksDir: s.stacksDir } }, user, 'app', {
      save: [{ path: 'compose.yaml', content: 'services:\n  web:\n    image: x:2\n' }],
    });
    await tick();
    const cmds = s.compose.calls.map((c) => c.slice(3).join(' '));
    expect(cmds).toEqual(['config --quiet', 'config --format json', 'build', 'up -d']);
  });

  it('without build: the build is skipped', async () => {
    const s = await setup({ 'config --format json': { stdout: CONFIG_JSON } });
    await deployProject({ ...s.deps, config: { stacksDir: s.stacksDir } }, { id: 1, username: 'admin' }, 'app');
    await tick();
    const cmds = s.compose.calls.map((c) => c.slice(3).join(' '));
    expect(cmds).toEqual(['config --quiet', 'config --format json', 'up -d']);
  });

  it('if validation fails there is no build or up (saving does not deploy either)', async () => {
    const s = await setup({ 'config --quiet': { code: 1, stderr: 'mal yaml' } });
    await deployProject({ ...s.deps, config: { stacksDir: s.stacksDir } }, { id: 1, username: 'admin' }, 'app');
    await tick();
    const cmds = s.compose.calls.map((c) => c.slice(3).join(' '));
    expect(cmds).toEqual(['config --quiet']);
    // The run ends up failed with a Spanish text; the technical message goes in `details` (administrator only).
    const feed = activityFeed(s.deps, 'admin', { historyLimit: 5 });
    const item = feed.history.find((h) => h.kind === 'project_deploy');
    expect(item?.status).toBe('failed');
    expect(item?.error).toBe('The project could not be deployed');
    expect(item?.details).toMatchObject({ error: expect.stringContaining('mal yaml') });
  });

  it('with pull and recreate: runs pull first and adds --force-recreate to up', async () => {
    const s = await setup({ 'config --format json': { stdout: CONFIG_JSON } });
    await deployProject({ ...s.deps, config: { stacksDir: s.stacksDir } }, { id: 1, username: 'admin' }, 'app', {
      pull: true,
      recreate: true,
    });
    await tick();
    const cmds = s.compose.calls.map((c) => c.slice(3).join(' '));
    expect(cmds).toEqual(['config --quiet', 'config --format json', 'pull web', 'up -d --force-recreate']);
  });

  it('concurrent operations on the same project are rejected (busy)', async () => {
    const s = await setup({ 'config --format json': { stdout: CONFIG_JSON } });
    s.deps.dockerLocks = new Set(['project:app']);
    await buildProject({ ...s.deps, config: { stacksDir: s.stacksDir } }, { id: 1, username: 'admin' }, 'app');
    await tick();
    expect(s.compose.calls).toEqual([]);
    const feed = activityFeed(s.deps, 'admin', { historyLimit: 5 });
    expect(feed.history.find((h) => h.kind === 'project_build')?.status).toBe('failed');
  });

  it('deleteProject without volumes: runs compose down --remove-orphans and deletes the directory', async () => {
    const s = await setup({ 'down --remove-orphans': { stdout: 'down ok' } });
    const projectDir = join(s.stacksDir, 'app');
    expect(existsSync(projectDir)).toBe(true);

    const res = await deleteProject({ ...s.deps, config: { stacksDir: s.stacksDir } }, { id: 1, username: 'admin' }, 'app');
    expect(res).toEqual({ ok: true, deleted: 'app', downOut: 'down ok' });
    expect(existsSync(projectDir)).toBe(false);
    const cmds = s.compose.calls.map((c) => c.slice(3).join(' '));
    expect(cmds).toEqual(['down --remove-orphans']);
  });

  it('deleteProject with volumes: runs compose down --remove-orphans --volumes and deletes the directory', async () => {
    const s = await setup({ 'down --remove-orphans --volumes': { stdout: 'down volumes ok' } });
    const projectDir = join(s.stacksDir, 'app');
    expect(existsSync(projectDir)).toBe(true);

    const res = await deleteProject({ ...s.deps, config: { stacksDir: s.stacksDir } }, { id: 1, username: 'admin' }, 'app', { volumes: true });
    expect(res).toEqual({ ok: true, deleted: 'app', downOut: 'down volumes ok' });
    expect(existsSync(projectDir)).toBe(false);
    const cmds = s.compose.calls.map((c) => c.slice(3).join(' '));
    expect(cmds).toEqual(['down --remove-orphans --volumes']);
  });

  it('deployProject clears a previous failed auto-deploy status in project_deploys', async () => {
    const s = await setup({ 'config --format json': { stdout: CONFIG_JSON } });
    upsertDeployConfig(s.deps.db, s.deps.config.secretKey, {
      projectId: 'proj-app',
      projectName: 'app',
      repoUrl: 'https://git.remuss.dev/remussoare/app.git',
      branch: 'main',
      webhookEnabled: true,
    });
    const failedId = startDeployRun(s.deps.db, { projectId: 'proj-app', projectName: 'app', trigger: 'manual', by: 'admin' });
    finishDeployRun(s.deps.db, failedId, 'proj-app', { status: 'failed', error: 'container api is unhealthy' });

    await deployProject({ ...s.deps, config: { stacksDir: s.stacksDir } }, { id: 1, username: 'admin' }, 'app');
    await tick();

    const cfg = getDeployConfig(s.deps.db, s.deps.config.secretKey, 'app');
    expect(cfg?.lastStatus).toBe('passed');
    expect(cfg?.lastError).toBeNull();
    expect(cfg?.lastDeployedAt).toBeTruthy();
  });
});


