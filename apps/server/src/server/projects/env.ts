import { MASK } from '../docker/inspect.js';

/**
 * `.env` handling as text (the editor is a text editor, not a table).
 * Values never appear in listings, logs, activity or errors: only
 * the explicit reveal endpoint returns them (and it is audited).
 */

export interface EnvVar {
  key: string;
  /** 'set' | 'empty': distinguishes absent (not listed) from empty. */
  state: 'set' | 'empty';
  /** Non-sensitive hint (•••• + last 0 characters: never the value). */
  masked: string;
  line: number;
}

const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

function unquote(v: string): string {
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    const q = v[0];
    const inner = v.slice(1, -1);
    return q === '"' ? inner.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner;
  }
  return v;
}

/** Extracts `KEY=value` ignoring comments, `export` and blank lines. */
export function parseEnvVars(text: string): { key: string; value: string; line: number }[] {
  const out: { key: string; value: string; line: number }[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (!KEY.test(key)) continue;
    out.push({ key, value: unquote(line.slice(eq + 1).trim()), line: i + 1 });
  }
  return out;
}

/** Listing without values (the last definition wins, as in Compose). */
export function listEnvVars(text: string): EnvVar[] {
  const byKey = new Map<string, { value: string; line: number }>();
  for (const v of parseEnvVars(text)) byKey.set(v.key, { value: v.value, line: v.line });
  return [...byKey.entries()].map(([key, { value, line }]) => ({
    key,
    state: value === '' ? ('empty' as const) : ('set' as const),
    masked: value === '' ? '' : MASK,
    line,
  }));
}

/** `${VAR}` / `$VAR` references in the compose that are not defined in the `.env`. */
export function findUndefinedRefs(composeText: string, defined: Set<string>): string[] {
  const found = new Set<string>();
  const re = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-?[^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
  let m: RegExpExecArray | null;
  // "$$" is a literal escape in Compose, not a reference.
  const cleaned = composeText.replace(/\$\$/g, '');
  while ((m = re.exec(cleaned)) !== null) {
    const name = m[1] ?? m[2];
    if (name && !defined.has(name)) found.add(name);
  }
  return [...found].sort();
}
