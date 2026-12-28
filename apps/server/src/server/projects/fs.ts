import { closeSync, existsSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { MAX_FILE_BYTES } from './scanner.js';

/** Project names = sane directory names (no paths). */
export const PROJECT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/;

export class FsNotFoundError extends Error {}
export class FsConflictError extends Error {}
export class FsTooLargeError extends Error {}
export class FsInvalidError extends Error {}

function stacksRoot(stacksDir: string): string {
  return realpathSync(stacksDir);
}

/** Real project directory, confined to stacksDir (resolves symlinks). */
export function resolveProjectDir(stacksDir: string, name: string): string {
  if (!PROJECT_NAME.test(name)) throw new FsInvalidError('invalid_project');
  const root = stacksRoot(stacksDir);
  const dir = join(root, name);
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    throw new FsNotFoundError('not_found');
  }
  if (real !== join(root, name) && !real.startsWith(`${root}${sep}`)) throw new FsInvalidError('outside_stacks');
  if (real !== join(root, name)) throw new FsInvalidError('symlink_project');
  const st = statSync(real);
  if (!st.isDirectory()) throw new FsInvalidError('not_a_project');
  return real;
}

function assertRelPath(rel: string): string {
  if (typeof rel !== 'string' || !rel || rel.length > 1024) throw new FsInvalidError('invalid_path');
  if (rel.includes('\0')) throw new FsInvalidError('invalid_path');
  if (isAbsolute(rel)) throw new FsInvalidError('invalid_path');
  const norm = normalize(rel).replace(/\\/g, '/');
  if (norm === '.' || norm.startsWith('../') || norm.includes('/../') || norm.endsWith('/..')) throw new FsInvalidError('outside_project');
  const parts = norm.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) throw new FsInvalidError('invalid_path');
  if (parts.some((p) => p.length > 255)) throw new FsInvalidError('invalid_path');
  return norm;
}

/**
 * Real path of a file inside the project, confined.
 * Resolves symlinks of the existing target (or of its parent if it does not exist).
 */
export function resolveInProject(stacksDir: string, name: string, rel: string, opts: { allowMissingParents?: boolean } = {}): { dir: string; abs: string; rel: string } {
  const dir = resolveProjectDir(stacksDir, name);
  const norm = assertRelPath(rel);
  const abs = resolve(dir, norm);
  if (abs !== dir && !abs.startsWith(`${dir}${sep}`)) throw new FsInvalidError('outside_project');
  // If it exists, it cannot be (or hang from) a symlink that escapes.
  try {
    const real = realpathSync(abs);
    if (real !== abs && !real.startsWith(`${dir}${sep}`)) throw new FsInvalidError('symlink_escape');
  } catch (e) {
    if (e instanceof FsInvalidError) throw e;
    // It does not exist: the parent must exist and be inside (or allowMissingParents if its ancestors safely exist).
    const parent = dirname(abs);
    try {
      const realParent = realpathSync(parent);
      if (realParent !== parent && !realParent.startsWith(`${dir}${sep}`)) throw new FsInvalidError('symlink_escape');
    } catch (e2) {
      if (e2 instanceof FsInvalidError) throw e2;
      if (!opts.allowMissingParents) {
        throw new FsNotFoundError('parent_not_found');
      }
      let curr = parent;
      while (curr !== dir && !existsSync(curr)) {
        curr = dirname(curr);
      }
      try {
        const realCurr = realpathSync(curr);
        if (realCurr !== curr && !realCurr.startsWith(`${dir}${sep}`)) throw new FsInvalidError('symlink_escape');
      } catch {
        throw new FsNotFoundError('parent_not_found');
      }
    }
  }
  return { dir, abs, rel: norm };
}

export interface ReadResult {
  content: string;
  mtime: number;
  size: number;
}

export function readTextFile(stacksDir: string, name: string, rel: string, maxBytes = MAX_FILE_BYTES): ReadResult {
  const { abs } = resolveInProject(stacksDir, name, rel);
  let st;
  try {
    st = statSync(abs);
  } catch {
    throw new FsNotFoundError('not_found');
  }
  if (!st.isFile()) throw new FsInvalidError('not_a_file');
  if (st.size > maxBytes) throw new FsTooLargeError('too_large');
  const buf = Buffer.alloc(st.size);
  // Direct read without dependencies.
  const fd = openSync(abs, 'r');
  try {
    readFileSyncInto(fd, buf);
  } finally {
    closeSync(fd);
  }
  if (buf.includes(0)) throw new FsInvalidError('binary_file');
  return { content: buf.toString('utf8'), mtime: st.mtimeMs, size: st.size };
}

// Read with fd to avoid duplicating the file in memory.
function readFileSyncInto(fd: number, buf: Buffer): void {
  let off = 0;
  while (off < buf.length) {
    const n = readSync(fd, buf, off, buf.length - off, null);
    if (n === 0) break;
    off += n;
  }
}

/** Atomic write (tmp + rename) with mtime conflict control. Returns the new mtime. */
export function writeTextFile(
  stacksDir: string,
  name: string,
  rel: string,
  content: string,
  opts: { baseMtime?: number; mode?: number } = {},
): number {
  if (typeof content !== 'string') throw new FsInvalidError('invalid_body');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_FILE_BYTES) throw new FsTooLargeError('too_large');
  if (content.includes('\0')) throw new FsInvalidError('invalid_body');
  const { dir, abs } = resolveInProject(stacksDir, name, rel);
  let st;
  try {
    st = statSync(abs);
  } catch {
    throw new FsNotFoundError('not_found');
  }
  if (!st.isFile()) throw new FsInvalidError('not_a_file');
  if (opts.baseMtime !== undefined && Math.abs(st.mtimeMs - opts.baseMtime) > 0.001) {
    throw new FsConflictError('changed_externally');
  }
  const tmp = join(dir, `.vigiarr-tmp-${randomBytes(8).toString('hex')}`);
  try {
    writeFileSync(tmp, content, { mode: opts.mode ?? 0o644 });
    renameSync(tmp, abs);
  } catch (e) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* noop */
    }
    throw e;
  }
  let newSt = statSync(abs);
  if (newSt.mtimeMs <= st.mtimeMs + 2) {
    const bumped = (st.mtimeMs + 5) / 1000;
    try {
      utimesSync(abs, bumped, bumped);
      newSt = statSync(abs);
    } catch {
      /* noop */
    }
  }
  return newSt.mtimeMs;
}

export function createEntry(stacksDir: string, name: string, rel: string, type: 'file' | 'dir'): void {
  const { abs } = resolveInProject(stacksDir, name, rel, { allowMissingParents: true });
  try {
    statSync(abs);
    throw new FsInvalidError('already_exists');
  } catch (e) {
    if (e instanceof FsInvalidError) throw e;
  }
  const parent = dirname(abs);
  if (!existsSync(parent)) {
    mkdirSync(parent, { recursive: true });
  }
  if (type === 'dir') mkdirSync(abs, { recursive: true });
  else writeFileSync(abs, '', { flag: 'wx', mode: 0o644 });
}

export function renameEntry(stacksDir: string, name: string, from: string, to: string): void {
  const a = resolveInProject(stacksDir, name, from);
  const b = resolveInProject(stacksDir, name, to);
  if (a.abs === a.dir || b.abs === b.dir) throw new FsInvalidError('cannot_move_root');
  try {
    statSync(b.abs);
    throw new FsInvalidError('already_exists');
  } catch (e) {
    if (e instanceof FsInvalidError) throw e;
  }
  try {
    statSync(a.abs);
  } catch {
    throw new FsNotFoundError('not_found');
  }
  mkdirSync(dirname(b.abs), { recursive: true });
  renameSync(a.abs, b.abs);
}

/** Deletes a file or folder (recursive). Folders require confirm = project name. Never deletes the root. */
export function deleteEntry(stacksDir: string, name: string, rel: string, confirm?: string): { deleted: string } {
  const { dir, abs, rel: norm } = resolveInProject(stacksDir, name, rel);
  if (abs === dir) throw new FsInvalidError('cannot_delete_root');
  let st;
  try {
    st = statSync(abs);
  } catch {
    throw new FsNotFoundError('not_found');
  }
  if (st.isDirectory()) {
    if (confirm !== name) throw new FsInvalidError('confirm_mismatch');
    const kids = readdirSync(abs);
    if (kids.length > 2000) throw new FsInvalidError('dir_too_large');
    rmSync(abs, { recursive: true, force: false });
  } else if (st.isFile()) {
    rmSync(abs, { force: false });
  } else {
    throw new FsInvalidError('not_deletable');
  }
  return { deleted: norm };
}

/** Renames a project directory inside stacksDir (atomic with renameSync). */
export function renameProjectDir(stacksDir: string, oldName: string, newName: string): string {
  if (!PROJECT_NAME.test(oldName) || !PROJECT_NAME.test(newName)) throw new FsInvalidError('invalid_project');
  const root = stacksRoot(stacksDir);
  const oldDir = resolveProjectDir(stacksDir, oldName);
  const targetDir = join(root, newName);
  if (existsSync(targetDir)) throw new FsConflictError('already_exists');
  renameSync(oldDir, targetDir);
  return targetDir;
}
