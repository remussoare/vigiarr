import { t } from '../../i18n/index.js';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Real Docker Compose via CLI (route A): `docker compose -f <file> …`
 * with `execFile` (no shell, no concatenation) and `cwd` confined to the project.
 * The runner is injectable for tests (without real Docker).
 */

export interface ComposeResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type ComposeRunner = (args: string[], opts: { cwd: string; timeoutMs: number; onLine?: (line: string) => void }) => Promise<ComposeResult>;

const VALIDATE_TIMEOUT_MS = 30_000;
const OP_TIMEOUT_MS = 10 * 60_000;
const BUILD_TIMEOUT_MS = 20 * 60_000;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
const ANSI_RE = /\x1b\[[0-9;?]*[a-zA-Z]/g;

/** Output capped (64 KiB) and without credentials in URLs. */
export function sanitizeOutput(text: string, maxBytes = 64 * 1024): string {
  const cut = text.length > maxBytes ? `${text.slice(-maxBytes)}\n${t('server.compose.outputTruncated')}` : text;
  // Bounded scheme and credentials: linear, no backtracking on long outputs.
  return cut.replace(/([a-zA-Z][a-zA-Z0-9+.-]{0,20}:\/\/[^:/@\s]{0,128}:)([^@\s]{0,512})(@)/g, '$1••••$3');
}

/** Extracts a concise live progress label from a docker compose / BuildKit output line, or null if noisy. */
export function formatComposeProgressLine(baseLabel: string, rawLine: string): string | null {
  const line = rawLine.replace(ANSI_RE, '').trim();
  if (!line) return null;

  // BuildKit step: "#7 [backend 3/6] RUN npm ci" or "#7 [3/6] RUN ..."
  const bkStep = line.match(/^#\d+\s+\[([^\]]+)\]\s*(.*)$/);
  if (bkStep) {
    const stage = bkStep[1].trim();
    const cmd = bkStep[2].trim().slice(0, 42);
    return cmd ? `${baseLabel} · [${stage}] ${cmd}` : `${baseLabel} · [${stage}]`;
  }

  // Pull layer progress: "abc123 Downloading 45.2MB / 120.5MB" or "Extracting 12.1MB / 80MB"
  const layerDl = line.match(/(Downloading|Extracting)\s+([0-9.]+\s*[kMGTP]?B(?:\s*\/\s*[0-9.]+\s*[kMGTP]?B)?)/i);
  if (layerDl) {
    const verb = layerDl[1].toLowerCase() === 'extracting' ? 'Extrayendo' : 'Descargando';
    return `${baseLabel} · ${verb} ${layerDl[2].replace(/\s+/g, ' ')}`;
  }

  // Compose service/container status lines: "Container foo-web-1 Starting" / "web Pulling" / "web Pulled"
  const svcStatus = line.match(/^(?:Container\s+)?([a-zA-Z0-9_.-]{1,64})\s+(Pulling|Pulled|Building|Built|Creating|Created|Starting|Started|Recreating|Restarting|Stopping|Stopped|Healthy)\b/i);
  if (svcStatus) {
    return `${baseLabel} · ${svcStatus[1]} (${svcStatus[2]})`;
  }

  return null;
}

export function realComposeRunner(args: string[], opts: { cwd: string; timeoutMs: number; onLine?: (line: string) => void }): Promise<ComposeResult> {
  return new Promise((resolve) => {
    const child = spawn('docker', args, { cwd: opts.cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let outBuf = '';
    let errBuf = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, opts.timeoutMs);

    const feedLines = (chunk: string, isErr: boolean) => {
      if (!opts.onLine) return;
      const combined = (isErr ? errBuf : outBuf) + chunk;
      const parts = combined.split(/[\r\n]+/);
      const tail = parts.pop() ?? '';
      if (isErr) errBuf = tail;
      else outBuf = tail;
      for (const p of parts) {
        if (p.trim()) {
          try {
            opts.onLine(p);
          } catch {
            /* ignore progress callback errors */
          }
        }
      }
    };

    child.stdout?.on('data', (d: Buffer) => {
      const s = d.toString('utf8');
      if (stdout.length < MAX_CAPTURE_BYTES) stdout += s;
      feedLines(s, false);
    });
    child.stderr?.on('data', (d: Buffer) => {
      const s = d.toString('utf8');
      if (stderr.length < MAX_CAPTURE_BYTES) stderr += s;
      feedLines(s, true);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: stderr || err.message, code: 1 });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (opts.onLine) {
        if (outBuf.trim()) opts.onLine(outBuf);
        if (errBuf.trim()) opts.onLine(errBuf);
      }
      resolve({ stdout, stderr, code: timedOut ? 124 : (code ?? 1) });
    });
  });
}

export class ComposeError extends Error {
  constructor(
    message: string,
    public readonly output: string,
  ) {
    super(message);
  }
}

function fail(cmd: string, r: ComposeResult): never {
  const raw = [r.stdout, r.stderr].filter(Boolean).join('\n').trim() || t('server.compose.failedWithCode', { cmd, code: r.code });
  throw new ComposeError('compose_failed', sanitizeOutput(raw));
}

async function run(
  runner: ComposeRunner,
  dir: string,
  file: string,
  cmd: string[],
  timeoutMs: number,
  onProgress?: (label: string) => void,
  baseLabel?: string,
): Promise<string> {
  let lastEmit = 0;
  const onLine =
    onProgress && baseLabel
      ? (line: string) => {
          const formatted = formatComposeProgressLine(baseLabel, line);
          if (!formatted) return;
          const now = Date.now();
          if (now - lastEmit < 400) return;
          lastEmit = now;
          onProgress(formatted);
        }
      : undefined;
  const r = await runner(['compose', '-f', file, ...cmd], { cwd: dir, timeoutMs, ...(onLine ? { onLine } : {}) });
  if (r.code !== 0) fail(cmd[0], r);
  return sanitizeOutput([r.stdout, r.stderr].filter(Boolean).join('\n'));
}

export interface ComposeService {
  name: string;
  image: string | null;
  build: boolean;
}

/** Real validation (`config --quiet`): does not start, stop or recreate anything. */
export async function validateCompose(
  runner: ComposeRunner,
  dir: string,
  file: string,
): Promise<{ ok: boolean; errors: string[]; warnings: string[] }> {
  const r = await runner(['compose', '-f', file, 'config', '--quiet'], { cwd: dir, timeoutMs: VALIDATE_TIMEOUT_MS });
  if (r.code === 0) {
    const warnings = sanitizeOutput(r.stderr)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^\s*$/.test(l));
    return { ok: true, errors: [], warnings };
  }
  const errors = sanitizeOutput([r.stdout, r.stderr].filter(Boolean).join('\n'))
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return { ok: false, errors: errors.length ? errors : [t('server.compose.invalidConfig')], warnings: [] };
}

const VALIDATE_TMP_PREFIX = '.vigiarr-validate-';
const STALE_TMP_MS = 5 * 60_000;

/**
 * Validates a buffer without dirtying the project: hidden temporary (without the
 * `.yaml` extension, so the discoverer ignores it) inside the directory itself so that
 * `env_file`, `build:` and `include` resolve the same as for the real file.
 * It is always deleted when done; leftovers from dead validations (>5 min)
 * are swept at start. For the editor's live check.
 */
export async function validateBuffer(
  runner: ComposeRunner,
  dir: string,
  file: string,
  content: string,
): Promise<{ ok: boolean; errors: string[]; warnings: string[] }> {
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > 512 * 1024 || content.includes('\0')) {
    return { ok: false, errors: [t('server.compose.invalidContent')], warnings: [] };
  }
  // Sweep leftovers from interrupted validations (only our temporaries).
  try {
    for (const e of readdirSync(dir)) {
      if (!e.startsWith(VALIDATE_TMP_PREFIX)) continue;
      try {
        const st = statSync(join(dir, e));
        if (Date.now() - st.mtimeMs > STALE_TMP_MS) rmSync(join(dir, e), { force: true });
      } catch {
        /* another process is using it */
      }
    }
  } catch {
    return { ok: false, errors: [t('server.compose.unreadableProject')], warnings: [] };
  }
  const tmpName = `${VALIDATE_TMP_PREFIX}${process.pid}-${randomBytes(4).toString('hex')}`;
  const tmpAbs = join(dir, tmpName);
  try {
    writeFileSync(tmpAbs, content, { flag: 'wx', mode: 0o600 });
    const r = await runner(['compose', '-f', tmpName, 'config', '--quiet'], { cwd: dir, timeoutMs: VALIDATE_TIMEOUT_MS });
    const cleanTmp = (s: string) => s.replaceAll(tmpAbs, file).replaceAll(tmpName, file);
    if (r.code === 0) {
      const warnings = sanitizeOutput(cleanTmp(r.stderr)).split('\n').map((l) => l.trim()).filter(Boolean);
      return { ok: true, errors: [], warnings };
    }
    const errors = sanitizeOutput(cleanTmp([r.stdout, r.stderr].filter(Boolean).join('\n'))).split('\n').map((l) => l.trim()).filter(Boolean);
    return { ok: false, errors: errors.length ? errors : [t('server.compose.invalidConfig')], warnings: [] };
  } finally {
    rmSync(tmpAbs, { force: true });
  }
}

/** Effective configuration as JSON (validates along the way). Secrets interpolated, masked before responding. */
export async function effectiveConfig(
  runner: ComposeRunner,
  dir: string,
  file: string,
): Promise<{ name: string | null; services: ComposeService[]; warnings: string[] }> {
  const r = await runner(['compose', '-f', file, 'config', '--format', 'json'], { cwd: dir, timeoutMs: VALIDATE_TIMEOUT_MS });
  if (r.code !== 0) fail('config', r);
  let json: { name?: string; services?: Record<string, { image?: string; build?: unknown }>; warnings?: unknown };
  try {
    json = JSON.parse(r.stdout) as typeof json;
  } catch {
    throw new ComposeError('compose_failed', t('server.compose.cannotParse'));
  }
  const composeName = typeof json.name === 'string' && json.name.trim() ? json.name.trim() : null;
  const services: ComposeService[] = Object.entries(json.services ?? {}).map(([name, s]) => ({
    name,
    image: typeof s.image === 'string' ? s.image : null,
    build: s.build !== undefined && s.build !== null,
  }));
  return { name: composeName, services, warnings: [] };
}


/** Authorized operations. No `down` (and never `down -v`): see project operations. */
export type ComposeOp = 'up' | 'stop' | 'start' | 'restart' | 'pull' | 'down';

export async function composeOp(
  runner: ComposeRunner,
  dir: string,
  file: string,
  op: ComposeOp,
  services: string[] = [],
  extraArgs: string[] = [],
  progress?: { baseLabel: string; onUpdate: (label: string) => void },
): Promise<string> {
  const svc = services.filter((s) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(s));
  const safeExtra = extraArgs.filter((a) => /^--[a-z0-9-]+$/.test(a));
  switch (op) {
    case 'up':
      return run(runner, dir, file, ['up', '-d', ...safeExtra, ...svc], OP_TIMEOUT_MS, progress?.onUpdate, progress?.baseLabel);
    case 'stop':
      return run(runner, dir, file, ['stop', ...safeExtra, ...svc], OP_TIMEOUT_MS, progress?.onUpdate, progress?.baseLabel);
    case 'start':
      return run(runner, dir, file, ['start', ...safeExtra, ...svc], OP_TIMEOUT_MS, progress?.onUpdate, progress?.baseLabel);
    case 'restart':
      return run(runner, dir, file, ['restart', ...safeExtra, ...svc], OP_TIMEOUT_MS, progress?.onUpdate, progress?.baseLabel);
    case 'pull':
      return run(runner, dir, file, ['pull', ...safeExtra, ...svc], OP_TIMEOUT_MS, progress?.onUpdate, progress?.baseLabel);
    case 'down':
      return run(runner, dir, file, ['down', ...safeExtra, ...svc], OP_TIMEOUT_MS, progress?.onUpdate, progress?.baseLabel);
  }
}

export async function composeBuild(
  runner: ComposeRunner,
  dir: string,
  file: string,
  services: string[] = [],
  progress?: { baseLabel: string; onUpdate: (label: string) => void },
): Promise<string> {
  const svc = services.filter((s) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(s));
  return run(runner, dir, file, ['build', ...svc], BUILD_TIMEOUT_MS, progress?.onUpdate, progress?.baseLabel);
}

export async function composeLogs(runner: ComposeRunner, dir: string, file: string, service: string | null, tail: number): Promise<string> {
  const t = Math.min(Math.max(tail || 200, 1), 2000);
  const svc = service && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(service) ? [service] : [];
  return run(runner, dir, file, ['logs', '--no-color', '--tail', String(t), ...svc], VALIDATE_TIMEOUT_MS);
}
