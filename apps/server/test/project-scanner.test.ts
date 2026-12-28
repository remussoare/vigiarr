import { mkdtempSync, mkdirSync, writeFileSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { detectComposeFile, discoverProjects, scanTree, summarizeProject } from '../src/server/projects/scanner.js';

function mkstacks(): string {
  return mkdtempSync(join(tmpdir(), 'vigiarr-stacks-'));
}

function proj(root: string, name: string, files: Record<string, string>): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  }
  return dir;
}

describe('discovery of projects (read-only)', () => {
  it('discovers compose.yaml, docker-compose.yml, Dockerfile and .env without treating them as errors', () => {
    const root = mkstacks();
    proj(root, 'sonarr', { 'compose.yaml': 'services: {}' });
    proj(root, 'radarr', { 'docker-compose.yml': 'services: {}' });
    proj(root, 'mi-app', { 'compose.yaml': 'services: {}', Dockerfile: 'FROM x', '.env': 'A=1', 'src/app.py': 'pass' });
    proj(root, 'vacio', {});
    const all = discoverProjects(root);
    expect(all.map((p) => p.name)).toEqual(['mi-app', 'radarr', 'sonarr', 'vacio']);
    expect(all.find((p) => p.name === 'sonarr')).toMatchObject({ composeFile: 'compose.yaml', hasEnv: false, hasDockerfile: false });
    expect(all.find((p) => p.name === 'radarr')).toMatchObject({ composeFile: 'docker-compose.yml' });
    expect(all.find((p) => p.name === 'mi-app')).toMatchObject({ composeFile: 'compose.yaml', hasEnv: true, hasDockerfile: true });
    // Without compose it is not an error: there is simply no base file.
    expect(all.find((p) => p.name === 'vacio')).toMatchObject({ composeFile: null, ambiguousCompose: [] });
  });

  it('recognises the four usual names and the priority order', () => {
    expect(detectComposeFile('x', ['docker-compose.yml', 'compose.yaml'])).toEqual({ file: 'compose.yaml', ambiguous: [] });
    expect(detectComposeFile('x', ['compose.yml'])).toEqual({ file: 'compose.yml', ambiguous: [] });
    expect(detectComposeFile('x', ['docker-compose.yaml'])).toEqual({ file: 'docker-compose.yaml', ambiguous: [] });
    // A single custom with no ambiguity is valid.
    expect(detectComposeFile('x', ['miapp.yaml'])).toEqual({ file: 'miapp.yaml', ambiguous: [] });
    // Two tied customs → ambiguous, it is not guessed.
    expect(detectComposeFile('x', ['a.yaml', 'b.yaml'])).toEqual({ file: null, ambiguous: ['a.yaml', 'b.yaml'] });
    // Override is never the base.
    expect(detectComposeFile('x', ['compose.override.yaml'])).toEqual({ file: null, ambiguous: [] });
  });

  it('touches nothing during discovery (neither mtimes nor new files)', () => {
    const root = mkstacks();
    const dir = proj(root, 'sonarr', { 'compose.yaml': 'services: {}' });
    const before = statSync(join(dir, 'compose.yaml')).mtimeMs;
    discoverProjects(root);
    summarizeProject(root, 'sonarr');
    scanTree(dir);
    expect(statSync(join(dir, 'compose.yaml')).mtimeMs).toBe(before);
  });

  it('ignores symlinks, hidden files and managed junk', () => {
    const root = mkstacks();
    proj(root, 'real', { 'compose.yaml': 'x' });
    mkdirSync(join(root, '.oculto'));
    writeFileSync(join(root, '.oculto', 'compose.yaml'), 'x');
    mkdirSync(join(root, '.arcane-trash-viejo'));
    try {
      symlinkSync(join(root, 'real'), join(root, 'enlace'));
    } catch {
      /* FS without symlinks */
    }
    const all = discoverProjects(root).map((p) => p.name);
    expect(all).toEqual(['real']);
  });

  it('nonexistent root → empty list (no exception)', () => {
    expect(discoverProjects(join(tmpdir(), 'vigiarr-no-existe-xyz'))).toEqual([]);
  });

  it('registers discovered projects assigning a persistent UUID that does not change in successive scans', async () => {
    const { openDb } = await import('../src/db/index.js');
    const { syncDiscoveredProject } = await import('../src/server/projects/store.js');
    const root = mkstacks();
    mkdirSync(join(root, 'app-a'));
    writeFileSync(join(root, 'app-a', 'compose.yaml'), 'name: mi-compose\nservices:\n  w:\n    image: x\n');
    const db = openDb(':memory:');
    const p1 = syncDiscoveredProject(db, root, 'app-a', null);
    expect(p1.id).toBeDefined();
    expect(p1.id.length).toBeGreaterThan(10);
    expect(p1.name).toBe('app-a');
    expect(p1.displayName).toBe('app-a');

    // The second scan keeps the same UUID
    const p2 = syncDiscoveredProject(db, root, 'app-a', null);
    expect(p2.id).toBe(p1.id);
    expect(p2.displayName).toBe('app-a');
  });
});

