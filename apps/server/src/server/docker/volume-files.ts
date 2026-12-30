import { posix } from 'node:path';
import type { ContainerInspect, DockerPort } from './port.js';

export const MAX_VOLUME_FILE_BYTES = 512 * 1024; // 512 KB max for text editor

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
  requireWritable = false,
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
  if (requireWritable && mount.readOnly) throw new VolumeFileError('read_only_mount');
  if (!inspect.State.Running) throw new VolumeFileError('container_stopped');
  return { inspect, mounts, mount };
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
 * Uses pure POSIX shell (compatible with Alpine/BusyBox, Debian, Ubuntu).
 */
export async function listVolumeDir(
  docker: DockerPort,
  containerName: string,
  mountTarget: string,
  relPath = '',
): Promise<{ mount: VolumeMountInfo; path: string; entries: VolumeFileEntry[] }> {
  const { inspect, mount } = await resolveContainerAndMount(docker, containerName, mountTarget);
  const { absPath, relPath: normRel } = resolveInsideMount(mount!.target, relPath);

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

  const { stdout, stderr } = await execCapture(docker, inspect.Id, ['sh', '-c', script, '--', absPath, mount!.target]);
  const errStr = stderr.toString('utf8');
  if (errStr.includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('invalid_path');
  if (errStr.includes('__NOT_DIR__')) throw new VolumeFileError('not_found');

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

/** Reads a text file (up to 512 KB) inside a container's mounted volume. */
export async function readVolumeFile(
  docker: DockerPort,
  containerName: string,
  mountTarget: string,
  relPath: string,
): Promise<{ path: string; content: string; size: number; binary: boolean; readOnly: boolean }> {
  const { inspect, mount } = await resolveContainerAndMount(docker, containerName, mountTarget);
  const { absPath, relPath: normRel } = resolveInsideMount(mount!.target, relPath);
  if (!normRel) throw new VolumeFileError('invalid_path');

  const sizeScript = `[ -e "$1" ] || [ -L "$1" ] || { echo "__NOT_FILE__" >&2; exit 2; }; ${SYMLINK_GUARD}f="$tgt"; [ -f "$f" ] || { echo "__NOT_FILE__" >&2; exit 2; }; wc -c < "$f" | tr -d " "`;
  const szRes = await execCapture(docker, inspect.Id, ['sh', '-c', sizeScript, '--', absPath, mount!.target]);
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

/** Writes UTF-8 text content to a file inside a writable container volume mount (via stdin, zero shell escaping issues). */
export async function writeVolumeFile(
  docker: DockerPort,
  containerName: string,
  mountTarget: string,
  relPath: string,
  content: string,
): Promise<{ path: string; size: number }> {
  const { inspect, mount } = await resolveContainerAndMount(docker, containerName, mountTarget, true);
  const { absPath, relPath: normRel } = resolveInsideMount(mount!.target, relPath);
  if (!normRel) throw new VolumeFileError('invalid_path');
  const buf = Buffer.from(content, 'utf8');
  if (buf.length > MAX_VOLUME_FILE_BYTES) throw new VolumeFileError('file_too_large');

  const script =
    'rp() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null || return 1; }; ' +
    'root="$(rp "$2")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'f="$1"; d="$(dirname "$f")"; mkdir -p "$d" || exit 1; ' +
    'rd="$(rp "$d")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'case "$rd" in "$root"|"$root"/*) ;; *) echo "__SYMLINK_ESCAPE__" >&2; exit 3 ;; esac; ' +
    'if [ -L "$f" ]; then echo "__SYMLINK_ESCAPE__" >&2; exit 3; fi; ' +
    'cat > "$f"';
  const { stderr } = await execCapture(docker, inspect.Id, ['sh', '-c', script, '--', absPath, mount!.target], buf);
  const errText = stderr.toString('utf8').trim();
  if (errText.includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('invalid_path');
  if (errText && /read-only|permission denied|cannot create/i.test(errText)) {
    throw new VolumeFileError('exec_failed', errText);
  }
  return { path: normRel, size: buf.length };
}

/** Creates a directory inside a writable container volume mount. */
export async function mkdirVolumeDir(
  docker: DockerPort,
  containerName: string,
  mountTarget: string,
  relPath: string,
): Promise<{ path: string }> {
  const { inspect, mount } = await resolveContainerAndMount(docker, containerName, mountTarget, true);
  const { absPath, relPath: normRel } = resolveInsideMount(mount!.target, relPath);
  if (!normRel) throw new VolumeFileError('invalid_path');
  const script =
    'rp() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null || return 1; }; ' +
    'root="$(rp "$2")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'mkdir -p "$1" || exit 1; ' +
    'rt="$(rp "$1")" || { echo "__SYMLINK_ESCAPE__" >&2; exit 3; }; ' +
    'case "$rt" in "$root"|"$root"/*) ;; *) echo "__SYMLINK_ESCAPE__" >&2; exit 3 ;; esac';
  const { stderr } = await execCapture(docker, inspect.Id, ['sh', '-c', script, '--', absPath, mount!.target]);
  const errText = stderr.toString('utf8').trim();
  if (errText.includes('__SYMLINK_ESCAPE__')) throw new VolumeFileError('invalid_path');
  if (errText) throw new VolumeFileError('exec_failed', errText);
  return { path: normRel };
}

/** Deletes a file (or empty/target entry) inside a writable container volume mount. Never allows deleting the mount root. */
export async function deleteVolumeEntry(
  docker: DockerPort,
  containerName: string,
  mountTarget: string,
  relPath: string,
): Promise<{ path: string }> {
  const { inspect, mount } = await resolveContainerAndMount(docker, containerName, mountTarget, true);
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
