import { mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { composeBuild, composeLogs, composeOp, effectiveConfig, sanitizeOutput, validateBuffer, validateCompose, type ComposeRunner } from '../src/server/projects/compose.js';

function mockRunner(impl: (args: string[]) => { stdout?: string; stderr?: string; code?: number }): ComposeRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const fn = (async (args: string[]) => {
    calls.push(args);
    const r = impl(args);
    return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', code: r.code ?? 0 };
  }) as ComposeRunner & { calls: string[][] };
  fn.calls = calls;
  return fn;
}

describe('compose via CLI (mock)', () => {
  it('validating uses config --quiet and does not touch containers (no up/stop)', async () => {
    const run = mockRunner(() => ({ stderr: 'advertencia: p1 sin usar\n' }));
    const v = await validateCompose(run, '/opt/stacks/a', 'compose.yaml');
    expect(v).toEqual({ ok: true, errors: [], warnings: ['advertencia: p1 sin usar'] });
    expect(run.calls).toEqual([['compose', '-f', 'compose.yaml', 'config', '--quiet']]);
  });

  it('a broken compose returns readable errors and no secrets', async () => {
    const run = mockRunner(() => ({ code: 1, stderr: 'services.web.image must be a string\nDB_URL=postgres://u:p@ss@h/db\n' }));
    const v = await validateCompose(run, '/d', 'compose.yaml');
    expect(v.ok).toBe(false);
    expect(v.errors.join('\n')).toContain('must be a string');
    expect(v.errors.join('\n')).not.toContain('p@ss@h');
    expect(v.errors.join('\n')).toContain('••••');
  });

  it('effectiveConfig extracts services and images', async () => {
    const run = mockRunner(() => ({
      stdout: JSON.stringify({ services: { web: { image: 'x:1', build: { context: '.' } }, db: { image: 'pg:16' } } }),
    }));
    const eff = await effectiveConfig(run, '/d', 'compose.yaml');
    expect(eff.services).toEqual([
      { name: 'web', image: 'x:1', build: true },
      { name: 'db', image: 'pg:16', build: false },
    ]);
  });

  it('up -d with exact arguments and sanitised service names', async () => {
    const run = mockRunner(() => ({}));
    await composeOp(run, '/d', 'compose.yaml', 'up', ['web', 'mal;rm -rf']);
    expect(run.calls).toEqual([['compose', '-f', 'compose.yaml', 'up', '-d', 'web']]);
    await composeBuild(run, '/d', 'compose.yaml');
    expect(run.calls[1]).toEqual(['compose', '-f', 'compose.yaml', 'build']);
    await composeLogs(run, '/d', 'compose.yaml', 'web', 50);
    expect(run.calls[2]).toEqual(['compose', '-f', 'compose.yaml', 'logs', '--no-color', '--tail', '50', 'web']);
  });

  it('sanitizeOutput truncates and masks credentials', () => {
    expect(sanitizeOutput('a'.repeat(70 * 1024)).length).toBeLessThan(70 * 1024);
    expect(sanitizeOutput('x postgres://u:pw@host/db y')).toBe('x postgres://u:••••@host/db y');
  });

  it('validateBuffer uses a hidden temp file in the project and cleans it up (including old leftovers)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vigiarr-buf-'));
    const stale = join(dir, '.vigiarr-validate-1-aaaa');
    writeFileSync(stale, 'x');
    utimesSync(stale, new Date(Date.now() - 10 * 60_000), new Date(Date.now() - 10 * 60_000));
    const run = mockRunner((args) => {
      expect(args.slice(0, 2)).toEqual(['compose', '-f']);
      expect(args[2].startsWith('.vigiarr-validate-')).toBe(true);
      expect(args).not.toContain('--project-directory');
      return {};
    });
    const v = await validateBuffer(run, dir, 'compose.yaml', 'services: {}');
    expect(v.ok).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('the runner is called, never a shell (args as a list)', async () => {
    const run = mockRunner(() => ({}));
    await composeOp(run, '/d', 'compose.yaml', 'stop');
    const args = run.calls[0];
    expect(Array.isArray(args)).toBe(true);
    expect(args.join(' ')).not.toContain(';');
    expect(vi.isMockFunction(run) || typeof run === 'function').toBe(true);
  });

  it('detects containers by composeProjectName and flags path discrepancies as unverified without altering them', async () => {
    const { linkage } = await import('../src/server/projects/linkage.js');
    const containerDiscrepante = {
      Id: 'c1234567890ab',
      Names: ['/mi-app-web-1'],
      State: 'running',
      Status: 'Up 10m',
      Labels: {
        'com.docker.compose.project': 'custom-compose-name',
        'com.docker.compose.project.working_dir': '/otro/directorio/antiguo',
        'com.docker.compose.service': 'web',
      },
    };
    const link = await linkage({ docker: { listContainers: async () => [containerDiscrepante] } as any }, '/stacks', 'mi-app', null, {
      composeProjectName: 'custom-compose-name',
    });
    expect(link.verified).toBe(0);
    expect(link.candidates.length).toBe(1);
    expect(link.candidates[0].name).toBe('mi-app-web-1');
    expect(link.candidates[0].workingDir).toBe('/otro/directorio/antiguo');
  });
});

