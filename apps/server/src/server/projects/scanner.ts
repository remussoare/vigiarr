import { Dirent, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';

import { join } from 'node:path';

/**
 * Project discovery in read-only mode.
 * `/opt/stacks` (or VIGIARR_STACKS_DIR) is the source of truth: nothing is ever moved,
 * renamed or modified during discovery.
 */

export const COMPOSE_CANDIDATES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'] as const;
/** Files that are never the base compose (overrides). */
const OVERRIDE_SUFFIX = /\.override\.ya?ml$/i;
/** Junk from Arcane or other managers that is never imported as a project. */
const SKIP_DIRS = /^\.arcane-trash-/;

/** Effective projects root (VIGIARR_STACKS_DIR or /opt/stacks). */
export function stacksOf(config: { stacksDir?: string }): string {
  return config.stacksDir || '/opt/stacks';
}

/** Traversal limits (like Arcane: size/depth/number of entries). */
export const MAX_SCAN_DEPTH = 10;
export const MAX_SCAN_ENTRIES = 2000;
/** Read limit for a project file (512 KiB). */
export const MAX_FILE_BYTES = 512 * 1024;

export interface ComposeDetection {
  /** Base compose file detected (relative to the project) or null. */
  file: string | null;
  /** Tied custom candidates (ambiguous directory, no guessing). */
  ambiguous: string[];
}

export interface ProjectSummary {
  id?: string;
  name: string;
  displayName?: string;
  path?: string;
  composeProjectName?: string | null;
  /** Compose file detected or null (project without a valid compose). */
  composeFile: string | null;
  ambiguousCompose: string[];
  hasDockerfile: boolean;
  hasEnv: boolean;
  /** Number of tree entries (limited). */
  fileCount: number;
  /** Last modification (max mtime of the files) or null. */
  mtime: number | null;
  /** Directory creation time or null if the FS does not provide it. */
  createdAt: number | null;
}


export interface FileEntry {
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
}

function isComposeLike(name: string): boolean {
  return /\.ya?ml$/i.test(name) && !OVERRIDE_SUFFIX.test(name);
}

/** Arcane's order: standard candidates, then custom matching the folder, with "compose" in the name, the only visible one. */
export function detectComposeFile(dir: string, entries: string[]): ComposeDetection {
  for (const c of COMPOSE_CANDIDATES) {
    if (entries.includes(c)) return { file: c, ambiguous: [] };
  }
  const customs = entries.filter((e) => isComposeLike(e));
  if (!customs.length) return { file: null, ambiguous: [] };
  if (customs.length === 1) return { file: customs[0], ambiguous: [] };
  const base = dir.split('/').pop()?.toLowerCase() ?? '';
  const sameName = customs.filter((c) => c.replace(/\.ya?ml$/i, '').toLowerCase() === base);
  if (sameName.length === 1) return { file: sameName[0], ambiguous: [] };
  const withCompose = customs.filter((c) => /compose/i.test(c));
  if (withCompose.length === 1) return { file: withCompose[0], ambiguous: [] };
  return { file: null, ambiguous: customs };
}

function isSkippedDir(name: string, st: Dirent): boolean {
  if (!st.isDirectory() || st.isSymbolicLink()) return true;
  if (name.startsWith('.') || SKIP_DIRS.test(name)) return true;
  return false;
}

/** Limited traversal without following symbolic links. Returns relative entries + max mtime. */
export function scanTree(root: string, maxEntries = MAX_SCAN_ENTRIES, maxDepth = MAX_SCAN_DEPTH): { entries: FileEntry[]; mtime: number | null; truncated: boolean } {
  const entries: FileEntry[] = [];
  let mtime: number | null = null;
  let truncated = false;
  const walk = (rel: string, depth: number): void => {
    if (entries.length >= maxEntries) {
      truncated = true;
      return;
    }
    if (depth > maxDepth) {
      truncated = true;
      return;
    }
    let kids: Dirent[];
    try {
      kids = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const k of kids) {
      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }
      const relChild = rel ? `${rel}/${k.name}` : k.name;
      // Never follow symlinks: neither as a file nor as a directory.
      if (k.isSymbolicLink()) continue;
      let st;
      try {
        st = statSync(join(root, relChild));
      } catch {
        continue;
      }
      if (k.isDirectory()) {
        entries.push({ path: relChild, dir: true, size: 0, mtime: st.mtimeMs });
        walk(relChild, depth + 1);
      } else if (k.isFile()) {
        entries.push({ path: relChild, dir: false, size: st.size, mtime: st.mtimeMs });
        if (mtime === null || st.mtimeMs > mtime) mtime = st.mtimeMs;
      }
    }
  };
  walk('', 0);
  return { entries, mtime, truncated };
}

export function detectComposeProjectName(dir: string, composeFile: string): string | null {
  try {
    const content = readFileSync(join(dir, composeFile), 'utf8');
    const m = /^name:\s*['"]?([a-zA-Z0-9_.-]+)['"]?/m.exec(content);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function summarizeProject(stacksDir: string, name: string): ProjectSummary | null {
  const dir = join(stacksDir, name);
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    return null;
  }
  if (!st.isDirectory() || st.isSymbolicLink()) return null;
  let top: string[];
  try {
    top = readdirSync(dir);
  } catch {
    return null;
  }
  const lower = new Set(top.map((t) => t.toLowerCase()));
  const det = detectComposeFile(name, top);
  const { entries, mtime } = scanTree(dir);
  const createdAt = st.birthtimeMs > 0 ? st.birthtimeMs : null;
  const composeProjectName = det.file ? detectComposeProjectName(dir, det.file) : null;
  return {
    name,
    composeFile: det.file,
    composeProjectName,
    ambiguousCompose: det.ambiguous,
    hasDockerfile: lower.has('dockerfile') || [...lower].some((t) => t.endsWith('.dockerfile')),
    hasEnv: lower.has('.env'),
    fileCount: entries.length,
    mtime,
    createdAt,
  };
}


/** Lists candidate directories (not hidden, not symlinks) and summarizes them. Read-only. */
export function discoverProjects(stacksDir: string): ProjectSummary[] {
  let kids: Dirent[];
  try {
    kids = readdirSync(stacksDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: ProjectSummary[] = [];
  for (const k of kids) {
    if (isSkippedDir(k.name, k)) continue;
    const s = summarizeProject(stacksDir, k.name);
    if (s) out.push(s);
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** Checks that a real directory is contained in stacksDir (after resolving symlinks). */
export function isInsideStacks(stacksDir: string, dir: string): boolean {
  try {
    const root = realpathSync(stacksDir);
    const real = realpathSync(dir);
    return real === root || real.startsWith(`${root}/`);
  } catch {
    return false;
  }
}

export function stacksDirExists(stacksDir: string): boolean {
  try {
    return existsSync(stacksDir) && lstatSync(stacksDir).isDirectory();
  } catch {
    return false;
  }
}
