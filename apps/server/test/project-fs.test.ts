import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  FsConflictError,
  FsInvalidError,
  FsNotFoundError,
  createEntry,
  deleteEntry,
  readTextFile,
  renameEntry,
  resolveInProject,
  writeTextFile,
} from '../src/server/projects/fs.js';

function mkstacks(): string {
  const root = mkdtempSync(join(tmpdir(), 'vigiarr-fs-'));
  mkdirSync(join(root, 'app'));
  writeFileSync(join(root, 'app', 'compose.yaml'), 'services: {}');
  writeFileSync(join(root, 'app', '.env'), 'A=1\n');
  return root;
}

describe('confined filesystem', () => {
  it('reads and writes inside the project with external-conflict control', () => {
    const root = mkstacks();
    const r = readTextFile(root, 'app', 'compose.yaml');
    expect(r.content).toBe('services: {}');
    const m2 = writeTextFile(root, 'app', 'compose.yaml', 'services: {a: 1}', { baseMtime: r.mtime });
    expect(m2).toBeGreaterThan(r.mtime);
    // The file changed outside: a write with a stale baseMtime is rejected.
    expect(() => writeTextFile(root, 'app', 'compose.yaml', 'otro', { baseMtime: r.mtime })).toThrow(FsConflictError);
  });

  it('rejects path traversal and absolute paths', () => {
    const root = mkstacks();
    for (const bad of ['../fuera.txt', '../../etc/passwd', '/absoluto.txt', 'a/../../b', '..', '']) {
      expect(() => resolveInProject(root, 'app', bad), bad).toThrow(FsInvalidError);
      expect(() => readTextFile(root, 'app', bad), bad).toThrow();
    }
    expect(() => resolveInProject(root, '../mal', 'x')).toThrow(FsInvalidError);
  });

  it('does not escape through symbolic links', () => {
    const root = mkstacks();
    const outside = mkdtempSync(join(tmpdir(), 'vigiarr-fuera-'));
    writeFileSync(join(outside, 'secreto.txt'), 'secreto');
    try {
      symlinkSync(outside, join(root, 'app', 'link'));
    } catch {
      return; // FS without symlinks: not applicable
    }
    expect(() => readTextFile(root, 'app', 'link/secreto.txt')).toThrow(FsInvalidError);
    expect(() => readTextFile(root, 'app', 'link')).toThrow();
  });

  it('create, rename and delete with confirmation; the root is never deleted', () => {
    const root = mkstacks();
    createEntry(root, 'app', 'docs', 'dir');
    createEntry(root, 'app', 'docs/nota.txt', 'file');
    renameEntry(root, 'app', 'docs/nota.txt', 'docs/nota2.txt');
    expect(readTextFile(root, 'app', 'docs/nota2.txt').content).toBe('');
    // Deleting a folder without exact confirmation → rejected.
    expect(() => deleteEntry(root, 'app', 'docs')).toThrow(FsInvalidError);
    expect(() => deleteEntry(root, 'app', 'docs', 'otro')).toThrow(FsInvalidError);
    deleteEntry(root, 'app', 'docs', 'app');
    expect(() => readTextFile(root, 'app', 'docs/nota2.txt')).toThrow(FsNotFoundError);
    expect(() => deleteEntry(root, 'app', '.', 'app')).toThrow(FsInvalidError);
  });

  it('rejects binaries and files that are too large', () => {
    const root = mkstacks();
    writeFileSync(join(root, 'app', 'bin.dat'), Buffer.from([0, 1, 2, 3]));
    expect(() => readTextFile(root, 'app', 'bin.dat')).toThrow(FsInvalidError);
    expect(() => readTextFile(root, 'app', 'compose.yaml', 4)).toThrow();
    expect(() => writeTextFile(root, 'app', 'compose.yaml', 'x'.repeat(600 * 1024))).toThrow();
  });

  it('automatically creates parent folders when creating a nested file', () => {
    const root = mkstacks();
    createEntry(root, 'app', 'deep/nested/script.sh', 'file');
    const res = readTextFile(root, 'app', 'deep/nested/script.sh');
    expect(res.content).toBe('');
  });
});

