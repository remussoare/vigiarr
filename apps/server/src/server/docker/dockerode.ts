import Docker from 'dockerode';
import type { Readable } from 'node:stream';
import { readFileSync } from 'node:fs';

/** Id of the current container from /proc/self/mountinfo (paths /containers/<64 hex>/). */
export function selfIdFromMountinfo(text: string): string | null {
  return text.match(/\/containers\/([0-9a-f]{64})\//)?.[1] ?? null;
}
import type { ContainerInspect, ContainerStats, DockerEvent, DockerPort, ImageInfo, OneShotSpec, PullProgress, RawContainer } from './port.js';
import { readLines } from './logs.js';
import { runOneShotWith } from './one-shot.js';

/** Real adapter over the Docker socket. */
export class DockerodePort implements DockerPort {
  private d: Docker;
  private prevNet = new Map<string, { at: number; rx: number; tx: number }>();
  constructor(socketPath = '/var/run/docker.sock') {
    this.d = new Docker({ socketPath });
  }
  async ping() {
    try {
      await this.d.ping();
      return true;
    } catch {
      return false;
    }
  }
  async listContainers() {
    return (await this.d.listContainers({ all: true })) as unknown as RawContainer[];
  }
  async inspectContainer(id: string) {
    return (await this.d.getContainer(id).inspect()) as unknown as ContainerInspect;
  }
  async stats(id: string): Promise<ContainerStats> {
    const s = (await this.d.getContainer(id).stats({ stream: false })) as unknown as Record<string, any>;
    const cpuDelta = (s.cpu_stats?.cpu_usage?.total_usage ?? 0) - (s.precpu_stats?.cpu_usage?.total_usage ?? 0);
    const sysDelta = (s.cpu_stats?.system_cpu_usage ?? 0) - (s.precpu_stats?.system_cpu_usage ?? 0);
    const cpus = s.cpu_stats?.online_cpus ?? 1;
    const mem = (s.memory_stats?.usage ?? 0) - (s.memory_stats?.stats?.inactive_file ?? 0);
    const nets = Object.values((s.networks ?? {}) as Record<string, { rx_bytes: number; tx_bytes: number }>);
    const rx = nets.reduce((a, n) => a + n.rx_bytes, 0);
    const tx = nets.reduce((a, n) => a + n.tx_bytes, 0);
    const now = Date.now();
    const prev = this.prevNet.get(id);
    this.prevNet.set(id, { at: now, rx, tx });
    const dt = prev ? (now - prev.at) / 1000 : 0;
    return {
      cpuPercent: sysDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0,
      memBytes: Math.max(0, mem),
      memLimit: s.memory_stats?.limit ?? 0,
      rxBps: prev && dt > 0 ? Math.max(0, (rx - prev.rx) / dt) : 0,
      txBps: prev && dt > 0 ? Math.max(0, (tx - prev.tx) / dt) : 0,
    };
  }
  async start(id: string) {
    await this.d.getContainer(id).start();
  }
  async stop(id: string) {
    await this.d.getContainer(id).stop();
  }
  async restart(id: string) {
    await this.d.getContainer(id).restart();
  }
  async pause(id: string) {
    await this.d.getContainer(id).pause();
  }
  async unpause(id: string) {
    await this.d.getContainer(id).unpause();
  }
  async kill(id: string) {
    await this.d.getContainer(id).kill();
  }
  async logs(id: string, opts: { tail: number; follow: boolean; since?: number }): Promise<Readable> {
    const c = this.d.getContainer(id);
    if (opts.follow) return (await c.logs({ follow: true, stdout: true, stderr: true, timestamps: true, tail: 0, since: opts.since })) as unknown as Readable;
    const buf = (await c.logs({ follow: false, stdout: true, stderr: true, timestamps: true, tail: opts.tail })) as unknown as Buffer;
    const { Readable: R } = await import('node:stream');
    return R.from([buf]);
  }
  async exec(id: string, opts: { cmd: string[]; tty: boolean }) {
    const ex = await this.d.getContainer(id).exec({ Cmd: opts.cmd, AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: opts.tty });
    const stream = (await ex.start({ hijack: true, stdin: true, Tty: opts.tty })) as unknown as import('node:stream').Duplex;
    return { stream, resize: async (cols: number, rows: number) => void (await ex.resize({ w: cols, h: rows })) };
  }
  async getArchive(id: string, path: string): Promise<NodeJS.ReadableStream> {
    return (await this.d.getContainer(id).getArchive({ path })) as unknown as NodeJS.ReadableStream;
  }
  async putArchive(id: string, path: string, tar: Buffer): Promise<void> {
    await this.d.getContainer(id).putArchive(tar, { path });
  }
  events(onEvent: (e: DockerEvent) => void) {
    let stream: (NodeJS.ReadableStream & { destroy?: () => void }) | undefined;
    let closed = false;
    let reconnecting = false;
    let since: number | undefined;
    const reconnect = (delay: number) => {
      if (closed || reconnecting) return;
      reconnecting = true;
      stream?.destroy?.();
      setTimeout(() => {
        reconnecting = false;
        connect();
      }, delay);
    };
    const connect = () => {
      if (closed) return;
      this.d.getEvents({ filters: { type: ['container'] }, ...(since ? { since } : {}) }, (err, s) => {
        if (closed) return void (s as { destroy?: () => void } | undefined)?.destroy?.();
        if (err || !s) return reconnect(5000);
        stream = s as typeof stream;
        let buf = '';
        s.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          let i: number;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i);
            buf = buf.slice(i + 1);
            let ev: DockerEvent;
            try {
              ev = JSON.parse(line);
            } catch {
              continue;
            }
            since = ev.time;
            try {
              onEvent(ev);
            } catch (e) {
              console.error('Evento de Docker:', (e as Error).message);
            }
          }
        });
        s.on('end', () => reconnect(2000));
        s.on('close', () => reconnect(2000));
        s.on('error', () => reconnect(5000));
      });
    };
    connect();
    return () => {
      closed = true;
      stream?.destroy?.();
    };
  }
  async pull(ref: string, onProgress?: (p: PullProgress) => void) {
    const stream = await this.d.pull(ref);
    const layers = new Map<string, { current: number; total: number }>();
    const knownLayers = new Set<string>();
    const extractedLayers = new Set<string>();
    let lastEmit = 0;
    let firstByteAt = 0;
    let phase: 'downloading' | 'extracting' = 'downloading';
    const emit = (force = false) => {
      if (!onProgress) return;
      const now = Date.now();
      if (!force && now - lastEmit < 400) return;
      let downloadedBytes = 0;
      let totalBytes = 0;
      for (const l of layers.values()) {
        downloadedBytes += l.current;
        totalBytes += l.total;
      }
      if (downloadedBytes === 0 && totalBytes === 0 && phase !== 'extracting') return;
      if (downloadedBytes > 0 && !firstByteAt) firstByteAt = now;
      const elapsedSec = firstByteAt ? Math.max(0.25, (now - firstByteAt) / 1000) : 0;
      const speedBps = phase === 'downloading' && elapsedSec > 0 ? downloadedBytes / elapsedSec : undefined;
      lastEmit = now;
      try {
        onProgress({
          downloadedBytes,
          totalBytes,
          phase,
          speedBps,
          extractedLayers: extractedLayers.size,
          totalLayers: knownLayers.size,
        });
      } catch {
        /* ignore progress callback errors */
      }
    };
    await new Promise<void>((resolve, reject) =>
      this.d.modem.followProgress(
        stream,
        (err: Error | null) => {
          if (!err) emit(true);
          return err ? reject(err) : resolve();
        },
        (event: { id?: string; status?: string; progressDetail?: { current?: number; total?: number } }) => {
          if (!onProgress || !event?.id) return;
          const status = event.status ?? '';
          const detail = event.progressDetail;
          if (status === 'Downloading') {
            knownLayers.add(event.id);
            phase = 'downloading';
            const prev = layers.get(event.id) ?? { current: 0, total: 0 };
            const current = typeof detail?.current === 'number' && Number.isFinite(detail.current) ? Math.max(prev.current, detail.current) : prev.current;
            const total = typeof detail?.total === 'number' && Number.isFinite(detail.total) ? Math.max(prev.total, detail.total) : prev.total;
            layers.set(event.id, { current, total });
            emit();
          } else if (status === 'Download complete' || status === 'Verifying Checksum') {
            knownLayers.add(event.id);
            const prev = layers.get(event.id);
            if (prev && prev.total > 0) {
              layers.set(event.id, { current: prev.total, total: prev.total });
              emit();
            }
          } else if (status === 'Extracting') {
            knownLayers.add(event.id);
            const allDownloaded = [...layers.values()].every((l) => l.total > 0 && l.current >= l.total);
            if (allDownloaded) {
              phase = 'extracting';
              emit();
            }
          } else if (status === 'Pull complete') {
            knownLayers.add(event.id);
            extractedLayers.add(event.id);
            if (phase === 'extracting') emit();
          }
        },
      ),
    );
  }
  async inspectImage(ref: string) {
    try {
      const i = (await this.d.getImage(ref).inspect()) as unknown as Record<string, any>;
      return { Id: i.Id, RepoTags: i.RepoTags ?? [], RepoDigests: i.RepoDigests ?? [], Size: i.Size, Created: Date.parse(i.Created) / 1000, Architecture: i.Architecture, Os: i.Os, Config: i.Config } as ImageInfo;
    } catch {
      return null;
    }
  }
  async tagImage(id: string, repo: string, tag: string) {
    await this.d.getImage(id).tag({ repo, tag });
  }
  async createContainer(opts: Record<string, unknown>) {
    return (await this.d.createContainer(opts as Docker.ContainerCreateOptions)).id;
  }
  async connectNetwork(network: string, containerId: string, config: Record<string, unknown>) {
    await this.d.getNetwork(network).connect({ Container: containerId, EndpointConfig: config });
  }
  async renameContainer(id: string, name: string) {
    await this.d.getContainer(id).rename({ name });
  }
  async updateRestartPolicy(id: string, name: string) {
    await this.d.getContainer(id).update({ RestartPolicy: { Name: name } });
  }
  async removeContainer(id: string, opts: { force: boolean; volumes?: boolean }) {
    // v: also the container's anonymous volumes (never the named ones).
    await this.d.getContainer(id).remove({ force: opts.force, v: !!opts.volumes });
  }
  async listImages() {
    return (await this.d.listImages({ all: false })) as unknown as ImageInfo[];
  }
  async removeImage(id: string) {
    // encodeURI: a tag ("repo/name:tag") must arrive with its "/" and ":" as they are.
    await this.d.getImage(encodeURI(id)).remove();
  }
  async listVolumes() {
    return ((await this.d.listVolumes()).Volumes ?? []) as { Name: string; UsageData?: { Size: number; RefCount: number } }[];
  }
  async removeVolume(name: string) {
    await this.d.getVolume(encodeURIComponent(name)).remove();
  }
  async createVolume(name: string) {
    await this.d.createVolume({ Name: name });
  }
  async listNetworks() {
    return (await this.d.listNetworks()).map((n) => ({ Id: n.Id, Name: n.Name, Containers: n.Containers ?? {} }));
  }
  async removeNetwork(id: string) {
    await this.d.getNetwork(encodeURIComponent(id)).remove();
  }
  async createNetwork(name: string) {
    await this.d.createNetwork({ Name: name, CheckDuplicate: true });
  }
  async df() {
    return (await this.d.df()) as any;
  }
  async pruneBuildCache() {
    const r = (await (this.d as any).pruneBuilder?.()) ?? (await this.d.modem.dial({ path: '/build/prune?', method: 'POST', statusCodes: { 200: true } } as any, () => undefined));
    return Number(r?.SpaceReclaimed ?? 0);
  }
  async pruneVolumes() {
    const r = (await (this.d as any).pruneVolumes?.()) ?? (await this.d.modem.dial({ path: '/volumes/prune?', method: 'POST', statusCodes: { 200: true } } as any, () => undefined));
    return {
      deleted: ((r?.VolumesDeleted ?? []) as string[]).filter(Boolean),
      freedBytes: Number(r?.SpaceReclaimed ?? 0),
    };
  }
  async runOneShot(spec: OneShotSpec, timeoutMs = 120_000) {
    return runOneShotWith(
      {
        hasImage: async (ref) => !!(await this.inspectImage(ref)),
        pull: (ref) => this.pull(ref),
        create: async (s) => {
          const c = await this.d.createContainer({ Image: s.Image, User: s.User, Entrypoint: s.Entrypoint, Cmd: s.Cmd, Labels: s.Labels, HostConfig: s.HostConfig } as Docker.ContainerCreateOptions);
          return {
            start: async () => void (await c.start()),
            wait: async () => (await c.wait()) as { StatusCode: number },
            output: async () => {
              const buf = (await c.logs({ stdout: true, stderr: true, follow: false })) as unknown as Buffer;
              const { Readable: R } = await import('node:stream');
              return (await readLines(R.from([buf]))).map((l) => l.text).join('\n');
            },
            remove: async () => void (await c.remove({ force: true, v: true })),
          };
        },
      },
      spec,
      timeoutMs,
    );
  }

  private cachedSelf: string | null | undefined;
  selfId() {
    if (this.cachedSelf !== undefined) return this.cachedSelf;
    let id: string | null = null;
    try {
      id = selfIdFromMountinfo(readFileSync('/proc/self/mountinfo', 'utf8'));
    } catch {
      /* outside Linux */
    }
    const h = process.env.HOSTNAME ?? '';
    this.cachedSelf = id ?? (/^[0-9a-f]{12,64}$/.test(h) ? h : null);
    return this.cachedSelf;
  }
}
