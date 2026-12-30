import type { Duplex, Readable } from 'node:stream';
import { getLanguage } from '../../i18n/index.js';

export interface RawPort {
  PrivatePort: number;
  PublicPort?: number;
  Type: 'tcp' | 'udp' | string;
  IP?: string;
}
export interface RawContainer {
  Id: string;
  Names: string[];
  Image: string;
  ImageID: string;
  State: string;
  Status: string;
  Labels: Record<string, string>;
  Ports: RawPort[];
  Created: number;
}
/** Subset of `docker inspect` used by the panel (the rest is kept for cloning). */
export interface ContainerInspect {
  Id: string;
  Name: string;
  Image: string;
  Created: string;
  RestartCount: number;
  State: { Status: string; Running: boolean; Restarting: boolean; StartedAt: string; FinishedAt: string; ExitCode: number; OOMKilled: boolean; Health?: { Status: string } };
  Config: { Image: string; Env?: string[]; Labels?: Record<string, string>; [k: string]: unknown };
  HostConfig: { RestartPolicy?: { Name: string }; PortBindings?: Record<string, { HostIp?: string; HostPort?: string }[]>; NetworkMode?: string; Binds?: string[] | null; Mounts?: { Type: string; Source?: string; Target: string }[] | null; VolumesFrom?: string[] | null; Links?: string[] | null; [k: string]: unknown };
  NetworkSettings: { Networks?: Record<string, { Aliases?: string[] | null; IPAMConfig?: unknown; [k: string]: unknown }> };
  Mounts?: { Type: string; Source: string; Destination: string; RW: boolean; Name?: string }[];
}
export interface ContainerStats {
  cpuPercent: number;
  memBytes: number;
  memLimit: number;
  rxBps: number;
  txBps: number;
}
/** Built only by the functions in docker/tools.ts, never from a request. */
export interface ExecSession {
  stream: Duplex;
  resize(cols: number, rows: number): Promise<void>;
}
export interface OneShotSpec {
  Image: string;
  User?: string;
  /** Replaces the one from the image. */
  Entrypoint?: string[];
  Cmd: string[];
  Labels: Record<string, string>;
  HostConfig: Record<string, unknown>;
}
export interface DockerEvent {
  Type: string;
  Action: string;
  Actor: { ID: string; Attributes: Record<string, string> };
  time: number;
}
export interface ImageInfo {
  Id: string;
  RepoTags: string[];
  RepoDigests: string[];
  Size: number;
  Created: number;
  /** Platform of the local image (to pick its manifest inside a multi-architecture index). */
  Architecture?: string;
  Os?: string;
  Containers?: number;
  /** Default configuration of the image (only in inspectImage). */
  Config?: { Env?: string[]; Cmd?: string[] | null; Entrypoint?: string[] | null; Labels?: Record<string, string> | null; ExposedPorts?: Record<string, unknown> | null; Volumes?: Record<string, unknown> | null; WorkingDir?: string; User?: string; Healthcheck?: unknown };
}

export interface PullProgress {
  downloadedBytes: number;
  totalBytes: number;
  phase: 'downloading' | 'extracting';
  speedBps?: number;
  extractedLayers?: number;
  totalLayers?: number;
}

/** Formats Docker pull progress into a clean human-readable MB/GB, speed and extraction suffix. */
export function formatPullProgress(baseLabel: string, p: PullProgress): string {
  const fmtMb = (bytes: number) => {
    const mb = bytes / (1024 * 1024);
    return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
  };
  const fmtSpeed = (bps?: number) => {
    if (!bps || bps < 1024) return '';
    const mb = bps / (1024 * 1024);
    return mb >= 0.1 ? ` · ${mb.toFixed(1)} MB/s` : ` · ${Math.round(bps / 1024)} KB/s`;
  };
  if (p.phase === 'extracting') {
    const verb = getLanguage() === 'es' ? 'Extrayendo' : 'Extracting';
    if (p.totalLayers && p.totalLayers > 0) {
      return `${baseLabel} · ${verb} (${p.extractedLayers ?? 0}/${p.totalLayers})`;
    }
    return `${baseLabel} · ${verb}…`;
  }
  if (p.totalBytes > 0) {
    const cur = Math.min(p.downloadedBytes, p.totalBytes);
    const pct = Math.min(100, Math.round((cur / p.totalBytes) * 100));
    return `${baseLabel} · ${fmtMb(cur)} / ${fmtMb(p.totalBytes)} (${pct}%)${fmtSpeed(p.speedBps)}`;
  }
  if (p.downloadedBytes > 0) {
    return `${baseLabel} · ${fmtMb(p.downloadedBytes)}${fmtSpeed(p.speedBps)}`;
  }
  return baseLabel;
}

/** All the panel asks of Docker. There is a real adapter (dockerode) and a fake one for tests. */
export interface DockerPort {
  ping(): Promise<boolean>;
  listContainers(): Promise<RawContainer[]>;
  inspectContainer(id: string): Promise<ContainerInspect>;
  stats(id: string): Promise<ContainerStats>;
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  restart(id: string): Promise<void>;
  pause(id: string): Promise<void>;
  unpause(id: string): Promise<void>;
  /** Force stop (SIGKILL, without waiting). */
  kill(id: string): Promise<void>;
  logs(id: string, opts: { tail: number; follow: boolean; since?: number }): Promise<Readable>;
  /** Interactive session (docker exec with TTY): input/output stream and resize. */
  exec(id: string, opts: { cmd: string[]; tty: boolean }): Promise<ExecSession>;
  /** Reads a path inside a container (even stopped) as a tar stream (Docker Archive API). */
  getArchive?(id: string, path: string): Promise<NodeJS.ReadableStream>;
  /** Extracts a tar buffer into a container directory (even stopped) (Docker Archive API). */
  putArchive?(id: string, path: string, tar: Buffer): Promise<void>;
  events(onEvent: (e: DockerEvent) => void): () => void;
  pull(ref: string, onProgress?: (p: PullProgress) => void): Promise<void>;
  inspectImage(ref: string): Promise<ImageInfo | null>;
  tagImage(id: string, repo: string, tag: string): Promise<void>;
  createContainer(opts: Record<string, unknown>): Promise<string>;
  connectNetwork(network: string, containerId: string, config: Record<string, unknown>): Promise<void>;
  renameContainer(id: string, name: string): Promise<void>;
  /** Changes the restart policy of an existing container (`no`, `always`, `unless-stopped`, `on-failure`). */
  updateRestartPolicy(id: string, name: string): Promise<void>;
  removeContainer(id: string, opts: { force: boolean; volumes?: boolean }): Promise<void>;
  listImages(): Promise<ImageInfo[]>;
  removeImage(id: string): Promise<void>;
  listVolumes(): Promise<{ Name: string; UsageData?: { Size: number; RefCount: number } }[]>;
  removeVolume(name: string): Promise<void>;
  createVolume(name: string): Promise<void>;
  listNetworks(): Promise<{ Id: string; Name: string; Containers?: Record<string, unknown> }[]>;
  removeNetwork(id: string): Promise<void>;
  createNetwork(name: string): Promise<void>;
  df(): Promise<{ Images: ImageInfo[]; Volumes: { Name: string; UsageData?: { Size: number; RefCount: number } }[]; BuildCache?: { Size: number }[] }>;
  pruneBuildCache(): Promise<number>;
  pruneVolumes(): Promise<{ deleted: string[]; freedBytes: number }>;
  /** One-shot container with fixed configuration (maintenance): creates, starts, waits, collects the output and deletes. */
  runOneShot(spec: OneShotSpec): Promise<{ exitCode: number; output: string }>;
  /** Id (or prefix) of the container Vigiarr runs in, if it runs in Docker. */
  selfId(): string | null;
}
