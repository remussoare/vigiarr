import type { Readable } from 'node:stream';

export interface LogLine {
  at: number | null;
  stream: 'stdout' | 'stderr';
  text: string;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
const TS = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s/;
const MAX_LINE = 8 * 1024;

function toLine(stream: 'stdout' | 'stderr', raw: string): LogLine {
  let text = raw.replace(/\r$/, '');
  let at: number | null = null;
  const m = text.match(TS);
  if (m) {
    at = Date.parse(m[1].replace(/\.(\d{3})\d*Z$/, '.$1Z'));
    text = text.slice(m[0].length);
  }
  text = text.replace(ANSI, '');
  if (text.length > MAX_LINE) text = `${text.slice(0, MAX_LINE)}…`;
  return { at, stream, text };
}

/**
 * Reads the Docker log stream. If multiplexed (8-byte header: type 1/2, 0,0,0, size),
 * it separates stdout and stderr; otherwise (TTY containers), it treats everything as stdout.
 */
export function createLogParser(onLine: (l: LogLine) => void) {
  let buf = Buffer.alloc(0);
  let mode: 'mux' | 'raw' | null = null;
  const pending: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' };
  const emitText = (stream: 'stdout' | 'stderr', chunk: string) => {
    pending[stream] += chunk;
    let i: number;
    while ((i = pending[stream].indexOf('\n')) >= 0) {
      onLine(toLine(stream, pending[stream].slice(0, i)));
      pending[stream] = pending[stream].slice(i + 1);
    }
    if (pending[stream].length > MAX_LINE * 4) {
      onLine(toLine(stream, pending[stream]));
      pending[stream] = '';
    }
  };
  return {
    push(chunk: Buffer) {
      buf = Buffer.concat([buf, chunk]);
      if (mode === null && buf.length >= 8) mode = (buf[0] === 1 || buf[0] === 2) && buf[1] === 0 && buf[2] === 0 && buf[3] === 0 ? 'mux' : 'raw';
      if (mode === 'raw') {
        emitText('stdout', buf.toString('utf8'));
        buf = Buffer.alloc(0);
        return;
      }
      while (mode === 'mux' && buf.length >= 8) {
        const size = buf.readUInt32BE(4);
        if (buf.length < 8 + size) break;
        emitText(buf[0] === 2 ? 'stderr' : 'stdout', buf.subarray(8, 8 + size).toString('utf8'));
        buf = buf.subarray(8 + size);
      }
    },
    end() {
      if (mode === null && buf.length) emitText('stdout', buf.toString('utf8'));
      for (const s of ['stdout', 'stderr'] as const) if (pending[s]) onLine(toLine(s, pending[s]));
      pending.stdout = pending.stderr = '';
    },
  };
}

/** Redacts common secret patterns (passwords, tokens, API keys, Bearer/Basic headers, URL credentials) from log text. */
export function redactLogText(text: string): string {
  return text
    .replace(/(Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)\S+/gi, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***')
    .replace(/(https?:\/\/)([^:@\s/]+:[^@\s/]+)@/gi, '$1***@')
    .replace(/([?&](?:api_?key|token|secret|password|passwd|auth)=)([^&\s]+)/gi, '$1***')
    .replace(/([A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|AUTH)[A-Z0-9_]*\s*[=:]\s*)(\S+)/gi, '$1***');
}

export function redactLogLine(line: LogLine): LogLine {
  return { ...line, text: redactLogText(line.text) };
}

export async function readLines(stream: Readable): Promise<LogLine[]> {
  const out: LogLine[] = [];
  const p = createLogParser((l) => out.push(l));
  for await (const chunk of stream) p.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  p.end();
  return out;
}
