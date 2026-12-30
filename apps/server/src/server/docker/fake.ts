import { t } from '../../i18n/index.js';
import { posix } from 'node:path';
import { Duplex, PassThrough, Readable } from 'node:stream';
import type { ContainerInspect, ContainerStats, DockerEvent, DockerPort, ExecSession, ImageInfo, OneShotSpec, RawContainer } from './port.js';
import { createTar, parseTar, type CreateTarEntry } from './tar-mini.js';

export interface FakeContainer {
  id: string;
  name: string;
  image: string;
  imageId?: string;
  state?: string;
  health?: string;
  labels?: Record<string, string>;
  ports?: { private: number; public?: number; type?: string }[];
  env?: string[];
  restartCount?: number;
  exitCode?: number;
  oom?: boolean;
  restartPolicy?: string;
  networks?: string[];
  /** Seconds since the epoch (like Docker's `Created`); 0 by default = very old. */
  createdAt?: number;
  /** Extra fields returned by inspect (merged by sections). */
  inspect?: { Config?: Record<string, unknown>; HostConfig?: Record<string, unknown>; Mounts?: ContainerInspect['Mounts']; NetworkSettings?: ContainerInspect['NetworkSettings'] };
}

/** In-memory Docker for tests (and for demo mode without Docker). */
export class FakeDocker implements DockerPort {
  containers = new Map<string, FakeContainer & { created: Record<string, unknown> | null }>();
  images = new Map<string, ImageInfo>();
  volumes = new Map<string, { Name: string; UsageData?: { Size: number; RefCount: number } }>();
  networks = new Map<string, { Id: string; Name: string; Containers?: Record<string, unknown> }>([['bridge', { Id: 'bridge', Name: 'bridge' }]]);
  calls: { method: string; args: unknown[] }[] = [];
  available = true;
  self: string | null = null;
  private listeners = new Set<(e: DockerEvent) => void>();
  private failures = new Map<string, Error>();
  logStreams = new Map<string, PassThrough[]>();
  buildCache = 0;
  /** In-memory container filesystem for offline tar archive API tests (`getArchive`/`putArchive`). */
  files = new Map<string, Map<string, { kind: 'file' | 'dir' | 'symlink'; content?: Buffer; linkname?: string }>>();

  setFile(containerId: string, absPath: string, content: Buffer | string) {
    const c = this.get(containerId);
    const norm = posix.normalize(absPath);
    let map = this.files.get(c.id);
    if (!map) {
      map = new Map();
      this.files.set(c.id, map);
    }
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    map.set(norm, { kind: 'file', content: buf });
    // Ensure parent directories exist
    let dir = posix.dirname(norm);
    while (dir && dir !== '/' && !map.has(dir)) {
      map.set(dir, { kind: 'dir' });
      dir = posix.dirname(dir);
    }
  }
  setDir(containerId: string, absPath: string) {
    const c = this.get(containerId);
    const norm = posix.normalize(absPath).replace(/\/+$/, '') || '/';
    let map = this.files.get(c.id);
    if (!map) {
      map = new Map();
      this.files.set(c.id, map);
    }
    map.set(norm, { kind: 'dir' });
  }
  setSymlink(containerId: string, absPath: string, target: string) {
    const c = this.get(containerId);
    const norm = posix.normalize(absPath);
    let map = this.files.get(c.id);
    if (!map) {
      map = new Map();
      this.files.set(c.id, map);
    }
    map.set(norm, { kind: 'symlink', linkname: target });
  }

  constructor(initial: FakeContainer[] = []) {
    for (const c of initial) this.add(c);
  }
  add(c: FakeContainer) {
    this.containers.set(c.id, { state: 'running', labels: {}, ports: [], env: [], restartCount: 0, networks: ['bridge'], ...c, created: null });
    if (!this.images.has(c.imageId ?? `sha256:${c.image}`)) {
      this.images.set(c.imageId ?? `sha256:${c.image}`, { Id: c.imageId ?? `sha256:${c.image}`, RepoTags: [c.image], RepoDigests: [], Size: 100, Created: 0, Architecture: 'amd64', Os: 'linux' });
    }
  }
  failNext(method: string, error = new Error(`fallo simulado en ${method}`)) {
    this.failures.set(method, error);
  }
  emit(e: Partial<DockerEvent> & { Action: string; id?: string; name?: string }) {
    const ev: DockerEvent = { Type: e.Type ?? 'container', Action: e.Action, Actor: e.Actor ?? { ID: e.id ?? '', Attributes: { name: e.name ?? '' } }, time: e.time ?? Math.floor(Date.now() / 1000) };
    for (const l of this.listeners) l(ev);
  }
  writeLog(id: string, stream: 'stdout' | 'stderr', text: string) {
    for (const s of this.logStreams.get(id) ?? []) s.write(frame(stream, text));
  }

  private track(method: string, ...args: unknown[]) {
    this.calls.push({ method, args });
    const f = this.failures.get(method);
    if (f) {
      this.failures.delete(method);
      throw f;
    }
  }
  private get(id: string) {
    const c = this.containers.get(id) ?? [...this.containers.values()].find((x) => x.name === id || x.id.startsWith(id));
    if (!c) throw Object.assign(new Error(`no such container: ${id}`), { statusCode: 404 });
    return c;
  }

  async ping() {
    this.track('ping');
    return this.available;
  }
  async listContainers(): Promise<RawContainer[]> {
    this.track('listContainers');
    if (!this.available) throw new Error('connect ENOENT /var/run/docker.sock');
    return [...this.containers.values()].map((c) => ({
      Id: c.id,
      Names: [`/${c.name}`],
      Image: c.image,
      ImageID: c.imageId ?? `sha256:${c.image}`,
      State: c.state!,
      Status: c.state!,
      Labels: c.labels!,
      Ports: c.ports!.map((p) => ({ PrivatePort: p.private, PublicPort: p.public, Type: p.type ?? 'tcp', IP: p.public ? '0.0.0.0' : undefined })),
      Created: c.createdAt ?? 0,
    }));
  }
  async inspectContainer(id: string): Promise<ContainerInspect> {
    this.track('inspectContainer', id);
    const c = this.get(id);
    return {
      Id: c.id,
      Name: `/${c.name}`,
      Image: c.imageId ?? `sha256:${c.image}`,
      Created: new Date(0).toISOString(),
      RestartCount: c.restartCount!,
      State: { Status: c.state!, Running: c.state === 'running', Restarting: c.state === 'restarting', StartedAt: c.state === 'created' ? '0001-01-01T00:00:00Z' : new Date(Date.now() - 2 * 86400_000).toISOString(), FinishedAt: new Date(Date.now() - 3 * 3600_000).toISOString(), ExitCode: c.exitCode ?? 0, OOMKilled: !!c.oom, Health: c.health ? { Status: c.health } : undefined },
      Config: { Image: c.image, Env: c.env, Labels: c.labels, ...(c.inspect?.Config ?? {}) },
      HostConfig: { RestartPolicy: { Name: c.restartPolicy ?? 'unless-stopped' }, PortBindings: Object.fromEntries(c.ports!.filter((p) => p.public).map((p) => [`${p.private}/${p.type ?? 'tcp'}`, [{ HostPort: String(p.public) }]])), ...(c.inspect?.HostConfig ?? {}) },
      NetworkSettings: c.inspect?.NetworkSettings ?? { Networks: Object.fromEntries(c.networks!.map((n, i) => [n, { Aliases: [c.name], IPAddress: `172.18.0.${i + 2}` }])) },
      Mounts: c.inspect?.Mounts ?? [],
    };
  }
  async stats(id: string): Promise<ContainerStats> {
    this.track('stats', id);
    const c = this.get(id);
    if (this.statsFor) return this.statsFor(c);
    return { cpuPercent: 1, memBytes: 100 * 1024 * 1024, memLimit: 0, rxBps: 0, txBps: 0 };
  }
  async start(id: string) {
    this.track('start', id);
    this.get(id).state = 'running';
  }
  async stop(id: string) {
    this.track('stop', id);
    this.get(id).state = 'exited';
  }
  async restart(id: string) {
    this.track('restart', id);
    this.get(id).state = 'running';
  }
  async pause(id: string) {
    this.track('pause', id);
    this.get(id).state = 'paused';
  }
  async unpause(id: string) {
    this.track('unpause', id);
    this.get(id).state = 'running';
  }
  async kill(id: string) {
    this.track('kill', id);
    this.get(id).state = 'exited';
  }
  async logs(id: string, opts: { tail: number; follow: boolean }): Promise<Readable> {
    this.track('logs', id, opts);
    this.get(id);
    if (!opts.follow) return Readable.from([frame('stdout', `${t('server.demo.logStart')}\n`), frame('stderr', `\u001b[31mERROR\u001b[0m ${t('server.demo.logFailed')}\n`)]);
    const s = new PassThrough();
    this.logStreams.set(id, [...(this.logStreams.get(id) ?? []), s]);
    return s;
  }
  events(onEvent: (e: DockerEvent) => void) {
    this.listeners.add(onEvent);
    return () => this.listeners.delete(onEvent);
  }
  async pull(ref: string) {
    this.track('pull', ref);
    const id = `sha256:${ref}-new-${this.calls.length}`;
    for (const img of this.images.values()) img.RepoTags = img.RepoTags.filter((t) => t !== ref);
    this.images.set(id, { Id: id, RepoTags: [ref], RepoDigests: [], Size: 120, Created: 1, Architecture: 'amd64', Os: 'linux' });
  }
  async inspectImage(ref: string) {
    this.track('inspectImage', ref);
    return this.images.get(ref) ?? [...this.images.values()].find((i) => i.RepoTags.includes(ref)) ?? null;
  }
  async tagImage(id: string, repo: string, tag: string) {
    this.track('tagImage', id, repo, tag);
    const img = this.images.get(id);
    if (img) img.RepoTags.push(`${repo}:${tag}`);
  }
  async createContainer(opts: Record<string, unknown>) {
    this.track('createContainer', opts);
    const name = String(opts.name);
    if ([...this.containers.values()].some((c) => c.name === name)) throw new Error(`Conflict: name ${name} in use`);
    const image = String(opts.Image);
    const imageId = (await this.inspectImage(image))?.Id;
    const id = `${name}-${this.calls.length}`.padEnd(12, '0');
    const labels = (opts.Labels as Record<string, string>) ?? {};
    const ports = Object.entries(((opts.HostConfig as Record<string, unknown>)?.PortBindings as Record<string, { HostPort?: string }[]>) ?? {}).map(([k, v]) => ({ private: Number(k.split('/')[0]), public: Number(v[0]?.HostPort), type: k.split('/')[1] }));
    const mounts = (((opts.HostConfig as Record<string, unknown>)?.Mounts as { Type: string; Source?: string; Target: string }[]) ?? [])
      .filter((m) => m.Type === 'volume' && m.Source)
      .map((m) => ({ Type: 'volume', Name: m.Source, Source: `/var/lib/docker/volumes/${m.Source}/_data`, Destination: m.Target, RW: true }));
    this.containers.set(id, { id, name, image, imageId, state: 'created', labels, ports, env: (opts.Env as string[]) ?? [], restartCount: 0, networks: Object.keys(((opts.NetworkingConfig as Record<string, unknown>)?.EndpointsConfig as object) ?? {}), createdAt: Math.floor(Date.now() / 1000), inspect: mounts.length ? { Mounts: mounts as ContainerInspect['Mounts'] } : undefined, created: opts });
    return id;
  }
  async connectNetwork(network: string, containerId: string) {
    this.track('connectNetwork', network, containerId);
    const c = this.get(containerId);
    if (!c.networks!.includes(network)) c.networks!.push(network);
  }
  async renameContainer(id: string, name: string) {
    this.track('renameContainer', id, name);
    const c = this.get(id);
    // Docker does not allow two containers with the same name.
    if ([...this.containers.values()].some((x) => x !== c && x.name === name)) throw Object.assign(new Error(`Conflict: name ${name} in use`), { statusCode: 409 });
    c.name = name;
  }
  async removeContainer(id: string, opts: { force: boolean; volumes?: boolean }) {
    this.track('removeContainer', id, opts);
    this.containers.delete(this.get(id).id);
  }
  async updateRestartPolicy(id: string, name: string) {
    this.track('updateRestartPolicy', id, name);
    this.get(id).restartPolicy = name;
  }
  async listImages() {
    this.track('listImages');
    return [...this.images.values()].map((i) => ({ ...i, Containers: [...this.containers.values()].filter((c) => (c.imageId ?? `sha256:${c.image}`) === i.Id).length }));
  }
  async removeImage(id: string) {
    this.track('removeImage', id);
    // Like Docker: removing by tag only removes that tag, and the image goes away if it is left with none and unused.
    const byTag = [...this.images.values()].find((i) => i.RepoTags.includes(id));
    if (byTag) {
      byTag.RepoTags = byTag.RepoTags.filter((t) => t !== id);
      const inUse = [...this.containers.values()].some((c) => (c.imageId ?? `sha256:${c.image}`) === byTag.Id);
      if (!byTag.RepoTags.length && !inUse) this.images.delete(byTag.Id);
      return;
    }
    this.images.delete(id);
  }
  async listVolumes() {
    this.track('listVolumes');
    return [...this.volumes.values()];
  }
  async removeVolume(name: string) {
    this.track('removeVolume', name);
    this.volumes.delete(name);
  }
  async createVolume(name: string) {
    this.track('createVolume', name);
    this.volumes.set(name, { Name: name });
  }
  async listNetworks() {
    this.track('listNetworks');
    return [...this.networks.values()];
  }
  async removeNetwork(id: string) {
    this.track('removeNetwork', id);
    // The network may come by its Id or its name; the map key is not always the Id.
    for (const [key, n] of this.networks) {
      if (key === id || n.Id === id || n.Name === id) {
        this.networks.delete(key);
        break;
      }
    }
  }
  async createNetwork(name: string) {
    this.track('createNetwork', name);
    this.networks.set(name, { Id: name, Name: name });
  }
  async df() {
    this.track('df');
    return { Images: await this.listImages(), Volumes: [...this.volumes.values()], BuildCache: [{ Size: this.buildCache }] };
  }
  async pruneBuildCache() {
    this.track('pruneBuildCache');
    const n = this.buildCache;
    this.buildCache = 0;
    return n;
  }
  async pruneVolumes() {
    this.track('pruneVolumes');
    const deleted: string[] = [];
    let freedBytes = 0;
    for (const [name, v] of [...this.volumes.entries()]) {
      if ((v.UsageData?.RefCount ?? 0) === 0) {
        deleted.push(name);
        freedBytes += v.UsageData?.Size ?? 0;
        this.volumes.delete(name);
      }
    }
    return { deleted, freedBytes };
  }
  /** Simulated stats per container (demo mode makes them vary). */
  statsFor?: (c: FakeContainer) => ContainerStats;
  /** Simulated response for each one-shot container. */
  oneShot: (spec: OneShotSpec) => { exitCode: number; output: string } = () => ({ exitCode: 0, output: '{}' });
  async runOneShot(spec: OneShotSpec) {
    this.track('runOneShot', spec);
    return this.oneShot(spec);
  }
  /** Optional override for non-interactive or custom `docker exec` tests. */
  execFor?: (c: FakeContainer, opts: { cmd: string[]; tty: boolean }) => Promise<ExecSession> | ExecSession;
  /** Simulated terminal: echoes what is typed and answers a few commands. */
  async exec(id: string, opts: { cmd: string[]; tty: boolean }): Promise<ExecSession> {
    this.track('exec', id, opts);
    const c = this.get(id);
    if (this.execFor) return this.execFor(c, opts);
    let line = '';
    const prompt = `${c.name}:/# `;
    const answer = (cmd: string) =>
      cmd === 'ls' ? 'bin  config  data  etc  usr' : cmd === 'pwd' ? '/' : cmd === 'whoami' ? 'root' : cmd ? `${cmd}: (${t('server.demo.shell')})` : '';
    const stream: Duplex = new Duplex({
      read() {},
      write(chunk: Buffer, _enc, done) {
        for (const ch of chunk.toString('utf8')) {
          if (ch === '\r') {
            const out = answer(line.trim());
            stream.push(`\r\n${out ? `${out}\r\n` : ''}${prompt}`);
            line = '';
          } else if (ch === '\u007f') {
            if (line) {
              line = line.slice(0, -1);
              stream.push('\b \b');
            }
          } else {
            line += ch;
            stream.push(ch);
          }
        }
        done();
      },
    });
    setTimeout(() => stream.push(prompt), 5);
    return { stream, resize: async (cols, rows) => void this.track('execResize', cols, rows) };
  }
  async getArchive(id: string, path: string): Promise<NodeJS.ReadableStream> {
    this.track('getArchive', id, path);
    const c = this.get(id);
    const norm = posix.normalize(path).replace(/\/+$/, '') || '/';
    const map = this.files.get(c.id) ?? new Map();
    const direct = map.get(norm);
    const base = norm === '/' ? '.' : posix.basename(norm);

    if (direct && (direct.kind === 'file' || direct.kind === 'symlink')) {
      const tar = createTar([
        direct.kind === 'symlink'
          ? { name: base, kind: 'symlink', linkname: direct.linkname ?? '/etc/passwd' }
          : { name: base, kind: 'file', content: direct.content ?? Buffer.alloc(0) },
      ]);
      return Readable.from([tar]);
    }

    const prefix = norm === '/' ? '/' : `${norm}/`;
    const children: CreateTarEntry[] = [];
    for (const [p, entry] of map.entries()) {
      if (!p.startsWith(prefix) || p === norm) continue;
      const rel = p.slice(prefix.length);
      const entryName = base === '.' ? rel : `${base}/${rel}`;
      if (entry.kind === 'dir') children.push({ name: entryName, kind: 'dir' });
      else if (entry.kind === 'symlink') children.push({ name: entryName, kind: 'symlink', linkname: entry.linkname ?? '' });
      else children.push({ name: entryName, kind: 'file', content: entry.content ?? Buffer.alloc(0) });
    }

    // Also accept declared mount roots as existing empty directories
    const isMountRoot = (c.inspect?.Mounts ?? []).some((m) => (posix.normalize(m.Destination).replace(/\/+$/, '') || '/') === norm);
    if (!direct && children.length === 0 && !isMountRoot) {
      throw Object.assign(new Error(`Could not find the file ${norm} in container ${c.id}`), { statusCode: 404 });
    }

    const entries: CreateTarEntry[] = [{ name: base, kind: 'dir' }, ...children];
    return Readable.from([createTar(entries)]);
  }
  async putArchive(id: string, path: string, tar: Buffer): Promise<void> {
    this.track('putArchive', id, path);
    const c = this.get(id);
    const root = posix.normalize(path).replace(/\/+$/, '') || '/';
    let map = this.files.get(c.id);
    if (!map) {
      map = new Map();
      this.files.set(c.id, map);
    }
    const entries = parseTar(tar, { includeContent: true });
    for (const e of entries) {
      const cleanName = e.name.replace(/^\.\/+/, '').replace(/\/+$/, '');
      if (!cleanName || cleanName === '.') continue;
      const full = posix.normalize(posix.join(root, cleanName));
      if (e.kind === 'dir') {
        map.set(full, { kind: 'dir' });
      } else if (e.kind === 'file') {
        map.set(full, { kind: 'file', content: e.content ?? Buffer.alloc(0) });
      }
    }
  }
  selfId() {
    return this.self;
  }
}

/** Multiplexed format of Docker logs: 8-byte header (type, 0,0,0, uint32 BE size). */
export function frame(stream: 'stdout' | 'stderr', text: string): Buffer {
  const body = Buffer.from(text, 'utf8');
  const h = Buffer.alloc(8);
  h[0] = stream === 'stdout' ? 1 : 2;
  h.writeUInt32BE(body.length, 4);
  return Buffer.concat([h, body]);
}
