import { posix } from 'node:path';
import type { ContainerInspect, DockerPort } from './port.js';
import { createTar, parseTar, streamToBuffer, type CreateTarEntry } from './tar-mini.js';

export const MAX_VOLUME_FILE_BYTES = 512 * 1024; // 512 KB max for text editor
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB max for file upload
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024; // 25 MB max for file download

export interface VolumeMountInfo {
  target: string;
  source: string;
  type: string;
  readOnly: boolean;
  name?: string;
}

export interface VolumeFileEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file' | 'symlink';
  size: number;
}

export class VolumeFileError extends Error {
  constructor(
    public code:
      | 'not_found'
      | 'container_stopped'
      | 'invalid_path'
      | 'read_only_mount'
      | 'file_too_large'
      | 'symlink_escape'
      | 'exec_failed',
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** Excludes socket files like /var/run/docker.sock and host root mounts from browsable volume mounts. */
export function browsableMountsOf(inspect: ContainerInspect): VolumeMountInfo[] {
  return (inspect.Mounts ?? [])
    .filter(
      (m) =>
        m.Destination &&
        !m.Destination.endsWith('.sock') &&
        !m.Source?.endsWith('.sock') &&
        posix.normalize(m.Destination) !== '/host/root' &&
        !posix.normalize(m.Destination).startsWith('/host/root/'),
    )
    .map((m) => ({
      target: posix.normalize(m.Destination),
      source: m.Source ?? '',
      type: m.Type ?? 'bind',
      readOnly: m.RW === false,
      name: m.Name,
    }))
    .sort((a, b) => a.target.localeCompare(b.target));
}

/**
 * Resolves a relative path inside a specific container mount target,
 * preventing any path traversal (`..`), null bytes, or escape outside `mountTarget`.
 */
export function resolveInsideMount(mountTarget: string, relPath = ''): { absPath: string; relPath: string } {
  if (mountTarget.includes('\0') || relPath.includes('\0')) {
    throw new VolumeFileError('invalid_path');
  }
  const root = posix.normalize(mountTarget).replace(/\/+$/, '') || '/';
  const cleanedRel = relPath.replace(/^\/+/, '');
  const joined = cleanedRel ? posix.normalize(posix.join(root, cleanedRel)) : root;
  const inside = root === '/' ? joined.startsWith('/') : joined === root || joined.startsWith(`${root}/`);
  if (!inside) throw new VolumeFileError('invalid_path');
  const normRel = joined === root ? '' : joined.slice(root === '/' ? 1 : root.length + 1);
  return { absPath: joined, relPath: normRel };
}

/**
 * Finds the declared mount covering an absolute container path (longest prefix match)
 * or uses `explicitMount` when provided.
 */
export function resolveMountForPath(
  mounts: VolumeMountInfo[],
  pathArg: string,
  explicitMount?: string,
): { mount: VolumeMountInfo; absPath: string; relPath: string } {
  if (!pathArg || pathArg.includes('\0')) throw new VolumeFileError('invalid_path');
  if (explicitMount) {
    const normTarget = posix.normalize(explicitMount).replace(/\/+$/, '') || '/';
    const mount = mounts.find((m) => (m.target.replace(/\/+$/, '') || '/') === normTarget);
    if (!mount) throw new VolumeFileError('invalid_path');
    const resolved = resolveInsideMount(mount.target, pathArg);
    return { mount, ...resolved };
  }
  if (!pathArg.startsWith('/')) throw new VolumeFileError('invalid_path');
  const normAbs = posix.normalize(pathArg);
  // Longest mount target prefix match
  const sorted = [...mounts].sort((a, b) => b.target.length - a.target.length);
  for (const m of sorted) {
    const root = m.target.replace(/\/+$/, '') || '/';
    const inside = root === '/' ? normAbs.startsWith('/') : normAbs === root || normAbs.startsWith(`${root}/`);
    if (inside) {
      const rel = normAbs === root ? '' : normAbs.slice(root === '/' ? 1 : root.length + 1);
      const checked = resolveInsideMount(m.target, rel);
      return { mount: m, ...checked };
    }
  }
  throw new VolumeFileError('invalid_path');
}

/**
 * Demultiplexes Docker's non-TTY multiplexed stream (`[type,0,0,0,sizeBE32]` frames).
 * If the buffer is not multiplexed (e.g. fake/test stream), returns it as stdout unchanged.
 */
export function demuxDockerOutput(raw: Buffer): { stdout: Buffer; stderr: Buffer } {
  if (raw.length < 8) return { stdout: raw, stderr: Buffer.alloc(0) };
  const firstType = raw[0];
  if ((firstType !== 1 && firstType !== 2 && firstType !== 3) || raw[1] !== 0 || raw[2] !== 0 || raw[3] !== 0) {
    return { stdout: raw, stderr: Buffer.alloc(0) };
  }
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= raw.length) {
    const type = raw[offset];
    const size = raw.readUInt32BE(offset + 4);
    if ((type !== 1 && type !== 2 && type !== 3) || raw[offset + 1] !== 0 || offset + 8 + size > raw.length) {
      return { stdout: raw, stderr: Buffer.alloc(0) };
    }
    const chunk = raw.subarray(offset + 8, offset + 8 + size);
    if (type === 2) err.push(chunk);
    else out.push(chunk);
    offset += 8 + size;
  }
  if (offset !== raw.length) return { stdout: raw, stderr: Buffer.alloc(0) };
  return { stdout: Buffer.concat(out), stderr: Buffer.concat(err) };
}

async function execCapture(
  docker: DockerPort,
  containerId: string,
  cmd: string[],
  stdinData?: Buffer,
  timeoutMs = 15_000,
): Promise<{ stdout: Buffer; stderr: Buffer }> {
  const session = await docker.exec(containerId, { cmd, tty: false });
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) return reject(err);
      resolve(demuxDockerOutput(Buffer.concat(chunks)));
    };
    const timer = setTimeout(() => {
      try { session.stream.destroy(); } catch { /* ignore */ }
      finish(new VolumeFileError('exec_failed', 'timeout'));
    }, timeoutMs);
    session.stream.on('data', (c: Buffer | string) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    session.stream.on('error', (e: Error) => finish(new VolumeFileError('exec_failed', e.message)));
    session.stream.on('end', () => finish());
    session.stream.on('close', () => finish());
    if (stdinData !== undefined) {
      session.stream.end(stdinData);
    }
  });
}

async function resolveContainerAndMount(
  docker: DockerPort,
  containerName: string,
  mountTarget?: string,
  opts: { requireWritable?: boolean; requireRunning?: boolean; needArchiveRead?: boolean; needArchiveWrite?: boolean } = {},
): Promise<{ inspect: ContainerInspect; mounts: VolumeMountInfo[]; mount?: VolumeMountInfo }> {
  const list = await docker.listContainers();
  const clean = containerName.replace(/^\/+/, '');
  const found = list.find((c) => c.Names.some((n) => n.replace(/^\/+/, '') === clean) || c.Id.startsWith(clean));
  if (!found) throw new VolumeFileError('not_found');
  const inspect = await docker.inspectContainer(found.Id);
  const mounts = browsableMountsOf(inspect);
  if (!mountTarget) return { inspect, mounts };
  const normTarget = posix.normalize(mountTarget).replace(/\/+$/, '') || '/';
  const mount = mounts.find((m) => (m.target.replace(/\/+$/, '') || '/') === normTarget);
  if (!mount) throw new VolumeFileError('invalid_path');
  if (opts.requireWritable && mount.readOnly) throw new VolumeFileError('read_only_mount');
  if (!inspect.State.Running) {
    if (opts.requireRunning) throw new VolumeFileError('container_stopped');
    if (opts.needArchiveRead && !docker.getArchive) throw new VolumeFileError('container_stopped');
    if (opts.needArchiveWrite && !docker.putArchive) throw new VolumeFileError('container_stopped');
  }
  return { inspect, mounts, mount };
}

function mapArchiveError(e: unknown): VolumeFileError {
  if (e instanceof VolumeFileError) return e;
  const err = e as { statusCode?: number; message?: string };
  if (err?.statusCode === 404 || /not found|no such file|could not find/i.test(err?.message ?? '')) {
    return new VolumeFileError('not_found');
  }
  if (err?.message === 'stream_too_large') {
    return new VolumeFileError('file_too_large');
  }
  return new VolumeFileError('exec_failed', err?.message ?? 'archive_error');
}

function normalizeTarEntryName(raw: string): string {
  return raw.replace(/^\.\/+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
}

function assertSafeTarPath(name: string): void {
  if (!name || name.includes('\0')) return;
  const segs = name.split('/');
  if (segs.includes('..')) throw new VolumeFileError('symlink_escape');
}

async function listViaArchive(
  docker: DockerPort,
  containerId: string,
  mount: VolumeMountInfo,
  absPath: string,
  normRel: string,
): Promise<{ mount: VolumeMountInfo; path: string; entries: VolumeFileEntry[] }> {
  if (!docker.getArchive) throw new VolumeFileError('container_stopped');
  let raw: Buffer;
  try {
    const stream = await docker.getArchive(containerId, absPath);
    raw = await streamToBuffer(stream, 64 * 1024 * 1024);
  } catch (e) {
    throw mapArchiveError(e);
  }

  const parsed = parseTar(raw, { includeContent: false });
  if (parsed.length === 0) {
    return { mount, path: normRel, entries: [] };
  }

  const rootName = absPath === '/' ? '' : posix.basename(absPath);
  const first = parsed[0];
  const firstNorm = normalizeTarEntryName(first.name);

  if (first.kind === 'symlink' || first.kind === 'link') {
    throw new VolumeFileError('symlink_escape');
  }
  if (parsed.length === 1 && first.kind === 'file' && (firstNorm === rootName || firstNorm === '')) {
    throw new VolumeFileError('not_found');
  }

  const entriesMap = new Map<string, VolumeFileEntry>();
  for (const e of parsed) {
    const norm = normalizeTarEntryName(e.name);
    assertSafeTarPath(norm);
    if (!norm || norm === '.' || norm === rootName) continue;

    let sub = norm;
    if (rootName && norm.startsWith(`${rootName}/`)) {
      sub = norm.slice(rootName.length + 1);
    }
    if (!sub || sub.includes('/')) continue; // direct children only

    const kind: VolumeFileEntry['kind'] =
      e.kind === 'dir' ? 'dir' : e.kind === 'symlink' || e.kind === 'link' ? 'symlink' : 'file';
    entriesMap.set(sub, {
      name: sub,
      path: normRel ? `${normRel}/${sub}` : sub,
      kind,
      size: e.kind === 'file' ? e.size : 0,
    });
  }

  const entries = [...entriesMap.values()].sort((a, b) => {
    if (a.kind === 'dir' && b.kind !== 'dir') return -1;
    if (a.kind !== 'dir' && b.kind === 'dir') return 1;
    return a.name.localeCompare(b.name);
  });

  return { mount, path: normRel, entries };
}

async function readBytesViaArchive(
  docker: DockerPort,
  containerId: string,
  absPath: string,
  maxBytes: number,
): Promise<{ content: Buffer; size: number }> {
  if (!docker.getArchive) throw new VolumeFileError('container_stopped');
  let raw: Buffer;
  try {
    const stream = await docker.getArchive(containerId, absPath);
    // Allow tar header + block padding overhead on top of maxBytes
    raw = await streamToBuffer(stream, maxBytes + 64 * 1024);
  } catch (e) {
    throw mapArchiveError(e);
  }

  const parsed = parseTar(raw, { includeContent: true, maxFileBytes: maxBytes });
  if (parsed.length === 0) throw new VolumeFileError('not_found');

  for (const e of parsed) {
    assertSafeTarPath(normalizeTarEntryName(e.name));
    if (e.kind === 'symlink' || e.kind === 'link') {
      throw new VolumeFileError('symlink_escape');
    }
  }

  const target = parsed.find((e) => e.kind === 'file');
  if (!target) throw new VolumeFileError('not_found');
  if (target.size > maxBytes) throw new VolumeFileError('file_too_large');
  return { content: target.content ?? Buffer.alloc(0), size: target.size };
}

async function assertNotSymlinkViaArchive(docker: DockerPort, containerId: string, absPath: string): Promise<void> {
  if (!docker.getArchive) return;
  try {
    const stream = await docker.getArchive(containerId, absPath);
    const raw = await streamToBuffer(stream, 2 * 1024 * 1024);
    const parsed = parseTar(raw, { includeContent: false });
    if (parsed.some((e) => e.kind === 'symlink' || e.kind === 'link')) {
      throw new VolumeFileError('symlink_escape');
    }
  } catch (e) {
    if (e instanceof VolumeFileError && e.code === 'symlink_escape') throw e;
    // File does not exist yet or too large to inspect -> safe to proceed
  }
}

async function writeBytesViaArchive(
  docker: DockerPort,
  containerId: string,
  mountTarget: string,
  _absPath: string,
  normRel: string,
  buf: Buffer,
): Promise<void> {
  if (!docker.putArchive) throw new VolumeFileError('container_stopped');
  // Ensure we never overwrite through a symlink at target or any parent dir inside the mount
  const segments = normRel.split('/').filter(Boolean);
  let cur = mountTarget.replace(/\/+$/, '') || '/';
  for (const seg of segments) {
    cur = cur === '/' ? `/${seg}` : `${cur}/${seg}`;
    await assertNotSymlinkViaArchive(docker, containerId, cur);
  }

  const entries: CreateTarEntry[] = [];
  // Include parent directory entries so nested files can be created cleanly
  if (segments.length > 1) {
    for (let i = 1; i < segments.length; i++) {
      entries.push({ name: segments.slice(0, i).join('/'), kind: 'dir', mode: 0o755 });
    }
  }
  entries.push({ name: normRel, kind: 'file', content: buf, mode: 0o644 });
  const tar = createTar(entries);
  try {
    await docker.putArchive(containerId, mountTarget, tar);
  } catch (e) {
    throw mapArchiveError(e);
  }
}

async function mkdirViaArchive(
  docker: DockerPort,
  containerId: string,
  mountTarget: string,
  normRel: string,
): Promise<void> {
  if (!docker.putArchive) throw new VolumeFileError('container_stopped');
  const segments = normRel.split('/').filter(Boolean);
  let cur = mountTarget.replace(/\/+$/, '') || '/';
  for (const seg of segments) {
    cur = cur === '/' ? `/${seg}` : `${cur}/${seg}`;
    await assertNotSymlinkViaArchive(docker, containerId, cur);
  }
  const entries: CreateTarEntry[] = [];
  for (let i = 1; i <= segments.length; i++) {
    entries.push({ name: segments.slice(0, i).join('/'), kind: 'dir', mode: 0o755 });
  }
  const tar = createTar(entries);
  try {
    await docker.putArchive(containerId, mountTarget, tar);
  } catch (e) {
    throw mapArchiveError(e);
  }
}

export async function getContainerMounts(docker: DockerPort, containerName: string) {
  const { inspect, mounts } = await resolveContainerAndMount(docker, containerName);
  return { running: !!inspect.State.Running, mounts };
}

const SYMLINK_GUARD =
  'rp() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null || return 1; }; ' +
  'root="$(rp "$2")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
  'tgt="$(rp "$1")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
  'case "$tgt" in "$root"|"$root"/*) ;; *) echo "__SYMLINK_ESCAPE__" >&2; exit 3 ;; esac; ';

/**
 * Lists files and folders directly inside a container's mounted volume path.
 * Uses pure POSIX shell when running, falling back transparently to the Docker Archive Tar API
 * when the container is stopped, crash-looping, or lacks `/bin/sh` (e.g. distroless).
 */
export async function listVolumeDir(
  docker: DockerPort,
  containerName: string,
  mountTarget: string,
  relPath = '',
): Promise<{ mount: VolumeMountInfo; path: string; entries: VolumeFileEntry[] }> {
  const { inspect, mount } = await resolveContainerAndMount(docker, containerName, mountTarget, { needArchiveRead: true });
  const { absPath, relPath: normRel } = resolveInsideMount(mount!.target, relPath);

  if (!inspect.State.Running) {
    return listViaArchive(docker, inspect.Id, mount!, absPath, normRel);
  }

  const script = [
    '[ -d "$1" ] || { echo "__NOT_DIR__" >&2; exit 2; }',
    SYMLINK_GUARD,
    'dir="$tgt"',
    'for f in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do',
    '  [ -e "$f" ] || [ -L "$f" ] || continue',
    '  name=$(basename "$f")',
    '  if [ -L "$f" ]; then k="L"; sz=0',
    '  elif [ -d "$f" ]; then k="D"; sz=0',
    '  else k="F"; sz=$(wc -c < "$f" 2>/dev/null | tr -d " " || echo 0); fi',
    '  printf "%s\\t%s\\t%s\\n" "$k" "$sz" "$name"',
    'done',
  ].join('\n');

  let stdout: Buffer;
  let stderr: Buffer;
  try {
    ({ stdout, stderr } = await execCapture(docker, inspect.Id, ['sh', '-c', script, '--', absPath, mount!.target]));
  } catch (e) {
    if (docker.getArchive) {
      return listViaArchive(docker, inspect.Id, mount!, absPath, normRel);
    }
    throw e;
  }

  const errStr = stderr.toString('utf8');
  if (errStr.includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('invalid_path');
  if (errStr.includes('__NOT_DIR__')) throw new VolumeFileError('not_found');
  if (errStr && /executable file not found|no such file|not found/i.test(errStr) && !stdout.length && docker.getArchive) {
    return listViaArchive(docker, inspect.Id, mount!, absPath, normRel);
  }

  const entries: VolumeFileEntry[] = [];
  for (const line of stdout.toString('utf8').split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [k, szStr, ...rest] = parts;
    const name = rest.join('\t');
    if (!name || name === '.' || name === '..') continue;
    const kind: VolumeFileEntry['kind'] = k === 'D' ? 'dir' : k === 'L' ? 'symlink' : 'file';
    entries.push({
      name,
      path: normRel ? `${normRel}/${name}` : name,
      kind,
      size: Number(szStr) || 0,
    });
  }

  entries.sort((a, b) => {
    if (a.kind === 'dir' && b.kind !== 'dir') return -1;
    if (a.kind !== 'dir' && b.kind === 'dir') return 1;
    return a.name.localeCompare(b.name);
  });

  return { mount: mount!, path: normRel, entries };
}

/** Reads a text file (up to 512 KB) inside a container's mounted volume (works even if stopped via Tar Archive API). */
export async function readVolumeFile(
  docker: DockerPort,
  containerName: string,
  mountTarget: string,
  relPath: string,
): Promise<{ path: string; content: string; size: number; binary: boolean; readOnly: boolean }> {
  const { inspect, mount } = await resolveContainerAndMount(docker, containerName, mountTarget, { needArchiveRead: true });
  const { absPath, relPath: normRel } = resolveInsideMount(mount!.target, relPath);
  if (!normRel) throw new VolumeFileError('invalid_path');

  if (!inspect.State.Running) {
    const { content, size } = await readBytesViaArchive(docker, inspect.Id, absPath, MAX_VOLUME_FILE_BYTES);
    const binary = content.includes(0);
    return {
      path: normRel,
      content: binary ? '' : content.toString('utf8'),
      size,
      binary,
      readOnly: mount!.readOnly,
    };
  }

  const sizeScript = `[ -e "$1" ] || [ -L "$1" ] || { echo "__NOT_FILE__" >&2; exit 2; }; ${SYMLINK_GUARD}f="$tgt"; [ -f "$f" ] || { echo "__NOT_FILE__" >&2; exit 2; }; wc -c < "$f" | tr -d " "`;
  let szRes: { stdout: Buffer; stderr: Buffer };
  try {
    szRes = await execCapture(docker, inspect.Id, ['sh', '-c', sizeScript, '--', absPath, mount!.target]);
  } catch (e) {
    if (docker.getArchive) {
      const { content, size } = await readBytesViaArchive(docker, inspect.Id, absPath, MAX_VOLUME_FILE_BYTES);
      const binary = content.includes(0);
      return { path: normRel, content: binary ? '' : content.toString('utf8'), size, binary, readOnly: mount!.readOnly };
    }
    throw e;
  }

  const szErr = szRes.stderr.toString('utf8');
  if (szErr.includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('invalid_path');
  if (szErr.includes('__NOT_FILE__')) throw new VolumeFileError('not_found');
  const size = Number(szRes.stdout.toString('utf8').trim()) || 0;
  if (size > MAX_VOLUME_FILE_BYTES) throw new VolumeFileError('file_too_large');

  const { stdout, stderr } = await execCapture(docker, inspect.Id, ['sh', '-c', `${SYMLINK_GUARD}cat "$tgt"`, '--', absPath, mount!.target]);
  if (stderr.toString('utf8').includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('invalid_path');
  const binary = stdout.includes(0);
  return {
    path: normRel,
    content: binary ? '' : stdout.toString('utf8'),
    size: stdout.length || size,
    binary,
    readOnly: mount!.readOnly,
  };
}

/** Writes UTF-8 text content to a file inside a writable container volume mount (works offline via Tar Archive API). */
export async function writeVolumeFile(
  docker: DockerPort,
  containerName: string,
  mountTarget: string,
  relPath: string,
  content: string,
): Promise<{ path: string; size: number }> {
  const { inspect, mount } = await resolveContainerAndMount(docker, containerName, mountTarget, {
    requireWritable: true,
    needArchiveWrite: true,
  });
  const { absPath, relPath: normRel } = resolveInsideMount(mount!.target, relPath);
  if (!normRel) throw new VolumeFileError('invalid_path');
  const buf = Buffer.from(content, 'utf8');
  if (buf.length > MAX_VOLUME_FILE_BYTES) throw new VolumeFileError('file_too_large');

  if (!inspect.State.Running) {
    await writeBytesViaArchive(docker, inspect.Id, mount!.target, absPath, normRel, buf);
    return { path: normRel, size: buf.length };
  }

  const script =
    'rp() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null || return 1; }; ' +
    'root="$(rp "$2")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'f="$1"; d="$(dirname "$f")"; ' +
    'anc="$d"; while [ ! -e "$anc" ] && [ ! -L "$anc" ] && [ "$anc" != "/" ]; do anc="$(dirname "$anc")"; done; ' +
    'ranc="$(rp "$anc")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'case "$ranc" in "$root"|"$root"/*) ;; *) echo "__SYMLINK_ESCAPE__" >&2; exit 3 ;; esac; ' +
    'mkdir -p "$d" || exit 1; ' +
    'rd="$(rp "$d")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'case "$rd" in "$root"|"$root"/*) ;; *) echo "__SYMLINK_ESCAPE__" >&2; exit 3 ;; esac; ' +
    'if [ -L "$f" ]; then echo "__SYMLINK_ESCAPE__" >&2; exit 3; fi; ' +
    'cat > "$f"';
  try {
    const { stderr } = await execCapture(docker, inspect.Id, ['sh', '-c', script, '--', absPath, mount!.target], buf);
    const errText = stderr.toString('utf8').trim();
    if (errText.includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('invalid_path');
    if (errText && /read-only|permission denied|cannot create/i.test(errText)) {
      throw new VolumeFileError('exec_failed', errText);
    }
    return { path: normRel, size: buf.length };
  } catch (e) {
    if (e instanceof VolumeFileError && (e.code === 'invalid_path' || e.code === 'symlink_escape' || e.code === 'read_only_mount')) {
      throw e;
    }
    if (docker.putArchive) {
      await writeBytesViaArchive(docker, inspect.Id, mount!.target, absPath, normRel, buf);
      return { path: normRel, size: buf.length };
    }
    throw e;
  }
}

/** Downloads any file (text or binary, up to 25 MB) from a container mount (online or offline). */
export async function downloadVolumeFile(
  docker: DockerPort,
  containerName: string,
  filePath: string,
  explicitMount?: string,
): Promise<{ filename: string; content: Buffer; size: number; mount: VolumeMountInfo; relPath: string }> {
  const { inspect, mounts } = await resolveContainerAndMount(docker, containerName);
  const { mount, absPath, relPath } = resolveMountForPath(mounts, filePath, explicitMount);
  if (!relPath) throw new VolumeFileError('invalid_path');

  if (!inspect.State.Running || docker.getArchive) {
    if (docker.getArchive) {
      const { content, size } = await readBytesViaArchive(docker, inspect.Id, absPath, MAX_DOWNLOAD_BYTES);
      return { filename: posix.basename(absPath), content, size, mount, relPath };
    }
    if (!inspect.State.Running) throw new VolumeFileError('container_stopped');
  }

  const sizeScript = `[ -e "$1" ] || [ -L "$1" ] || { echo "__NOT_FILE__" >&2; exit 2; }; ${SYMLINK_GUARD}f="$tgt"; [ -f "$f" ] || { echo "__NOT_FILE__" >&2; exit 2; }; wc -c < "$f" | tr -d " "`;
  const szRes = await execCapture(docker, inspect.Id, ['sh', '-c', sizeScript, '--', absPath, mount.target]);
  const szErr = szRes.stderr.toString('utf8');
  if (szErr.includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('symlink_escape');
  if (szErr.includes('__NOT_FILE__')) throw new VolumeFileError('not_found');
  const size = Number(szRes.stdout.toString('utf8').trim()) || 0;
  if (size > MAX_DOWNLOAD_BYTES) throw new VolumeFileError('file_too_large');

  const { stdout, stderr } = await execCapture(docker, inspect.Id, ['sh', '-c', `${SYMLINK_GUARD}cat "$tgt"`, '--', absPath, mount.target]);
  if (stderr.toString('utf8').includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('symlink_escape');
  return { filename: posix.basename(absPath), content: stdout, size: stdout.length || size, mount, relPath };
}

/** Uploads a binary or text file (up to 5 MB) into a writable container volume mount (online or offline). */
export async function uploadVolumeFile(
  docker: DockerPort,
  containerName: string,
  filePath: string,
  content: Buffer,
  explicitMount?: string,
): Promise<{ path: string; mount: string; size: number }> {
  if (content.length > MAX_UPLOAD_BYTES) throw new VolumeFileError('file_too_large');
  const { inspect, mounts } = await resolveContainerAndMount(docker, containerName);
  const { mount, absPath, relPath } = resolveMountForPath(mounts, filePath, explicitMount);
  if (!relPath) throw new VolumeFileError('invalid_path');
  if (mount.readOnly) throw new VolumeFileError('read_only_mount');

  if (!inspect.State.Running) {
    if (!docker.putArchive) throw new VolumeFileError('container_stopped');
    await writeBytesViaArchive(docker, inspect.Id, mount.target, absPath, relPath, content);
    return { path: relPath, mount: mount.target, size: content.length };
  }

  if (docker.putArchive) {
    await writeBytesViaArchive(docker, inspect.Id, mount.target, absPath, relPath, content);
    return { path: relPath, mount: mount.target, size: content.length };
  }

  const script =
    'rp() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null || return 1; }; ' +
    'root="$(rp "$2")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'f="$1"; d="$(dirname "$f")"; ' +
    'anc="$d"; while [ ! -e "$anc" ] && [ ! -L "$anc" ] && [ "$anc" != "/" ]; do anc="$(dirname "$anc")"; done; ' +
    'ranc="$(rp "$anc")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'case "$ranc" in "$root"|"$root"/*) ;; *) echo "__SYMLINK_ESCAPE__" >&2; exit 3 ;; esac; ' +
    'mkdir -p "$d" || exit 1; ' +
    'rd="$(rp "$d")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'case "$rd" in "$root"|"$root"/*) ;; *) echo "__SYMLINK_ESCAPE__" >&2; exit 3 ;; esac; ' +
    'if [ -L "$f" ]; then echo "__SYMLINK_ESCAPE__" >&2; exit 3; fi; ' +
    'cat > "$f"';
  const { stderr } = await execCapture(docker, inspect.Id, ['sh', '-c', script, '--', absPath, mount.target], content);
  const errText = stderr.toString('utf8').trim();
  if (errText.includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('symlink_escape');
  if (errText && /read-only|permission denied|cannot create/i.test(errText)) {
    throw new VolumeFileError('exec_failed', errText);
  }
  return { path: relPath, mount: mount.target, size: content.length };
}

/** Creates a directory inside a writable container volume mount (works offline via Tar Archive API). */
export async function mkdirVolumeDir(
  docker: DockerPort,
  containerName: string,
  mountTarget: string,
  relPath: string,
): Promise<{ path: string }> {
  const { inspect, mount } = await resolveContainerAndMount(docker, containerName, mountTarget, {
    requireWritable: true,
    needArchiveWrite: true,
  });
  const { absPath, relPath: normRel } = resolveInsideMount(mount!.target, relPath);
  if (!normRel) throw new VolumeFileError('invalid_path');

  if (!inspect.State.Running) {
    await mkdirViaArchive(docker, inspect.Id, mount!.target, normRel);
    return { path: normRel };
  }

  const script =
    'rp() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null || return 1; }; ' +
    'root="$(rp "$2")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'anc="$1"; while [ ! -e "$anc" ] && [ ! -L "$anc" ] && [ "$anc" != "/" ]; do anc="$(dirname "$anc")"; done; ' +
    'ranc="$(rp "$anc")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'case "$ranc" in "$root"|"$root"/*) ;; *) echo "__SYMLINK_ESCAPE__" >&2; exit 3 ;; esac; ' +
    'mkdir -p "$1" || exit 1; ' +
    'rt="$(rp "$1")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'case "$rt" in "$root"|"$root"/*) ;; *) echo "__SYMLINK_ESCAPE__" >&2; exit 3 ;; esac';
  try {
    const { stderr } = await execCapture(docker, inspect.Id, ['sh', '-c', script, '--', absPath, mount!.target]);
    const errText = stderr.toString('utf8').trim();
    if (errText.includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('invalid_path');
    if (errText) throw new VolumeFileError('exec_failed', errText);
    return { path: normRel };
  } catch (e) {
    if (e instanceof VolumeFileError && (e.code === 'invalid_path' || e.code === 'symlink_escape' || e.code === 'read_only_mount')) {
      throw e;
    }
    if (docker.putArchive) {
      await mkdirViaArchive(docker, inspect.Id, mount!.target, normRel);
      return { path: normRel };
    }
    throw e;
  }
}

/** Deletes a file (or empty/target entry) inside a writable container volume mount. Never allows deleting the mount root. */
export async function deleteVolumeEntry(
  docker: DockerPort,
  containerName: string,
  mountTarget: string,
  relPath: string,
): Promise<{ path: string }> {
  const { inspect, mount } = await resolveContainerAndMount(docker, containerName, mountTarget, {
    requireWritable: true,
    requireRunning: true,
  });
  const { absPath, relPath: normRel } = resolveInsideMount(mount!.target, relPath);
  if (!normRel) throw new VolumeFileError('invalid_path');
  const script =
    'rp() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null || return 1; }; ' +
    'root="$(rp "$2")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'd="$(rp "$(dirname "$1")")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'case "$d" in "$root"|"$root"/*) ;; *) echo "__SYMLINK_ESCAPE__" >&2; exit 3 ;; esac; ' +
    'rm -rf "$1"';
  const { stderr } = await execCapture(docker, inspect.Id, ['sh', '-c', script, '--', absPath, mount!.target]);
  const errText = stderr.toString('utf8').trim();
  if (errText.includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('invalid_path');
  if (errText) throw new VolumeFileError('exec_failed', errText);
  return { path: normRel };
}
