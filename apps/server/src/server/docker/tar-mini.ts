import { posix } from 'node:path';

export type TarEntryKind = 'file' | 'dir' | 'symlink' | 'link' | 'other';

export interface TarEntry {
  name: string;
  kind: TarEntryKind;
  size: number;
  mode: number;
  linkname?: string;
  content?: Buffer;
}

export interface CreateTarEntry {
  name: string;
  kind?: 'file' | 'dir' | 'symlink';
  content?: Buffer;
  linkname?: string;
  mode?: number;
  mtime?: number;
}

const BLOCK_SIZE = 512;

function readCString(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len);
  const zero = slice.indexOf(0);
  return (zero >= 0 ? slice.subarray(0, zero) : slice).toString('utf8');
}

function readOctalOrBase256(buf: Buffer, start: number, len: number): number {
  const first = buf[start];
  if ((first & 0x80) !== 0) {
    // GNU/POSIX base-256 big-endian integer
    let val = first & 0x7f;
    for (let i = 1; i < len; i++) {
      val = val * 256 + buf[start + i];
    }
    return val;
  }
  const str = readCString(buf, start, len).trim();
  if (!str) return 0;
  const parsed = parseInt(str, 8);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isZeroBlock(buf: Buffer, offset: number): boolean {
  const end = Math.min(offset + BLOCK_SIZE, buf.length);
  for (let i = offset; i < end; i++) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

function parsePaxRecords(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  const text = data.toString('utf8');
  let i = 0;
  while (i < text.length) {
    const sp = text.indexOf(' ', i);
    if (sp < 0) break;
    const len = parseInt(text.slice(i, sp), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const recordEnd = i + len;
    const rec = text.slice(sp + 1, recordEnd).replace(/\n$/, '');
    const eq = rec.indexOf('=');
    if (eq > 0) {
      out[rec.slice(0, eq)] = rec.slice(eq + 1);
    }
    i = recordEnd;
  }
  return out;
}

function kindFromTypeflag(flag: string): TarEntryKind {
  switch (flag) {
    case '0':
    case '\0':
    case '':
      return 'file';
    case '5':
      return 'dir';
    case '2':
      return 'symlink';
    case '1':
      return 'link';
    default:
      return 'other';
  }
}

/**
 * Parses a USTAR/POSIX tar buffer into entries.
 * Preserves symlink/hardlink entries with `kind: 'symlink' | 'link'` so callers can reject them.
 */
export function parseTar(
  buf: Buffer,
  opts: { includeContent?: boolean; maxFileBytes?: number } = {},
): TarEntry[] {
  const includeContent = opts.includeContent !== false;
  const maxFileBytes = opts.maxFileBytes ?? 32 * 1024 * 1024;
  const entries: TarEntry[] = [];
  let offset = 0;
  let paxNext: Record<string, string> | null = null;
  let gnuLongName: string | null = null;
  let gnuLongLink: string | null = null;

  while (offset + BLOCK_SIZE <= buf.length) {
    if (isZeroBlock(buf, offset)) {
      offset += BLOCK_SIZE;
      if (offset + BLOCK_SIZE <= buf.length && isZeroBlock(buf, offset)) break;
      continue;
    }

    const rawName = readCString(buf, offset, 100);
    const mode = readOctalOrBase256(buf, offset + 100, 8);
    let size = readOctalOrBase256(buf, offset + 124, 12);
    const typeChar = String.fromCharCode(buf[offset + 156]);
    let linkname = readCString(buf, offset + 157, 100);
    const magic = readCString(buf, offset + 257, 6);
    const prefix = magic.startsWith('ustar') ? readCString(buf, offset + 345, 155) : '';

    const dataStart = offset + BLOCK_SIZE;
    const dataEnd = Math.min(dataStart + size, buf.length);
    const paddedSize = Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;
    offset = dataStart + paddedSize;

    // PAX extended header for next entry
    if (typeChar === 'x') {
      paxNext = parsePaxRecords(buf.subarray(dataStart, dataEnd));
      continue;
    }
    // PAX global header: ignore
    if (typeChar === 'g') {
      continue;
    }
    // GNU long filename / linkname
    if (typeChar === 'L') {
      gnuLongName = buf.subarray(dataStart, dataEnd).toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (typeChar === 'K') {
      gnuLongLink = buf.subarray(dataStart, dataEnd).toString('utf8').replace(/\0+$/, '');
      continue;
    }

    let fullName = prefix ? `${prefix}/${rawName}` : rawName;
    if (gnuLongName) {
      fullName = gnuLongName;
      gnuLongName = null;
    }
    if (gnuLongLink) {
      linkname = gnuLongLink;
      gnuLongLink = null;
    }
    if (paxNext) {
      if (paxNext.path) fullName = paxNext.path;
      if (paxNext.linkpath) linkname = paxNext.linkpath;
      if (paxNext.size) {
        const ps = Number(paxNext.size);
        if (Number.isFinite(ps) && ps >= 0) size = ps;
      }
      paxNext = null;
    }

    const kind = kindFromTypeflag(typeChar);
    const entry: TarEntry = {
      name: fullName,
      kind,
      size,
      mode,
      ...(linkname ? { linkname } : {}),
    };

    if (includeContent && kind === 'file') {
      if (size <= maxFileBytes) {
        entry.content = Buffer.from(buf.subarray(dataStart, Math.min(dataStart + size, buf.length)));
      }
    }
    entries.push(entry);
  }

  return entries;
}

function writeOctal(header: Buffer, offset: number, length: number, value: number): void {
  const str = Math.max(0, Math.floor(value)).toString(8).padStart(length - 1, '0');
  header.write(str.slice(-(length - 1)), offset, length - 1, 'ascii');
  header[offset + length - 1] = 0;
}

function buildHeaderBlock(opts: {
  name: string;
  prefix?: string;
  size: number;
  mode: number;
  mtime: number;
  typeflag: string;
  linkname?: string;
}): Buffer {
  const hdr = Buffer.alloc(BLOCK_SIZE, 0);
  hdr.write(opts.name.slice(0, 100), 0, 100, 'utf8');
  writeOctal(hdr, 100, 8, opts.mode);
  writeOctal(hdr, 108, 8, 0); // uid
  writeOctal(hdr, 116, 8, 0); // gid
  writeOctal(hdr, 124, 12, opts.size);
  writeOctal(hdr, 136, 12, opts.mtime);
  // Checksum field filled with spaces for checksum computation
  hdr.fill(0x20, 148, 156);
  hdr[156] = opts.typeflag.charCodeAt(0);
  if (opts.linkname) {
    hdr.write(opts.linkname.slice(0, 100), 157, 100, 'utf8');
  }
  hdr.write('ustar\0', 257, 6, 'ascii');
  hdr.write('00', 263, 2, 'ascii');
  if (opts.prefix) {
    hdr.write(opts.prefix.slice(0, 155), 345, 155, 'utf8');
  }

  let sum = 0;
  for (let i = 0; i < BLOCK_SIZE; i++) sum += hdr[i];
  const sumStr = sum.toString(8).padStart(6, '0');
  hdr.write(sumStr, 148, 6, 'ascii');
  hdr[154] = 0;
  hdr[155] = 0x20;
  return hdr;
}

function buildPaxHeader(records: Record<string, string>): Buffer[] {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(records)) {
    const body = ` ${k}=${v}\n`;
    let total = Buffer.byteLength(body, 'utf8') + 1;
    while (String(total).length + Buffer.byteLength(body, 'utf8') !== total) {
      total = String(total).length + Buffer.byteLength(body, 'utf8');
    }
    lines.push(`${total}${body}`);
  }
  const payload = Buffer.from(lines.join(''), 'utf8');
  const hdr = buildHeaderBlock({
    name: 'PaxHeaders/entry',
    size: payload.length,
    mode: 0o644,
    mtime: Math.floor(Date.now() / 1000),
    typeflag: 'x',
  });
  const pad = (BLOCK_SIZE - (payload.length % BLOCK_SIZE)) % BLOCK_SIZE;
  return pad > 0 ? [hdr, payload, Buffer.alloc(pad, 0)] : [hdr, payload];
}

/** Creates a USTAR `.tar` archive buffer containing one or more files, directories or symlinks. */
export function createTar(entries: CreateTarEntry[]): Buffer {
  const chunks: Buffer[] = [];
  const defaultMtime = Math.floor(Date.now() / 1000);

  for (const entry of entries) {
    const kind = entry.kind ?? 'file';
    const rawName = entry.name.replace(/^\/+/, '');
    const normalized = kind === 'dir' ? (rawName.endsWith('/') ? rawName : `${rawName}/`) : rawName;
    const content = kind === 'file' ? (entry.content ?? Buffer.alloc(0)) : Buffer.alloc(0);
    const mode = entry.mode ?? (kind === 'dir' ? 0o755 : 0o644);
    const mtime = entry.mtime ?? defaultMtime;
    const typeflag = kind === 'dir' ? '5' : kind === 'symlink' ? '2' : '0';

    let name = normalized;
    let prefix = '';
    const nameBytes = Buffer.byteLength(normalized, 'utf8');
    if (nameBytes > 100) {
      const dir = posix.dirname(normalized);
      const base = posix.basename(normalized) + (kind === 'dir' ? '/' : '');
      if (dir !== '.' && Buffer.byteLength(dir, 'utf8') <= 155 && Buffer.byteLength(base, 'utf8') <= 100) {
        prefix = dir;
        name = base;
      } else {
        chunks.push(...buildPaxHeader({ path: normalized }));
        name = normalized.slice(-99);
      }
    }

    chunks.push(
      buildHeaderBlock({
        name,
        prefix,
        size: content.length,
        mode,
        mtime,
        typeflag,
        linkname: entry.linkname,
      }),
    );

    if (content.length > 0) {
      chunks.push(content);
      const pad = (BLOCK_SIZE - (content.length % BLOCK_SIZE)) % BLOCK_SIZE;
      if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
    }
  }

  // Two 512-byte zero blocks mark EOF
  chunks.push(Buffer.alloc(BLOCK_SIZE * 2, 0));
  return Buffer.concat(chunks);
}

/** Collects a ReadableStream into a Buffer with a hard byte limit to avoid memory exhaustion. */
export async function streamToBuffer(
  stream: NodeJS.ReadableStream,
  maxBytes = 32 * 1024 * 1024,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) return reject(err);
      resolve(Buffer.concat(chunks));
    };
    stream.on('data', (chunk: Buffer | string) => {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += b.length;
      if (total > maxBytes) {
        (stream as { destroy?: () => void }).destroy?.();
        finish(new Error('stream_too_large'));
        return;
      }
      chunks.push(b);
    });
    stream.on('error', (err: Error) => finish(err));
    stream.on('end', () => finish());
    stream.on('close', () => finish());
  });
}
