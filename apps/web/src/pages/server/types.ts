export interface ServerSnapshot {
  host?: { hostname: string | null; os: string | null; kernel: string | null; cpuModel: string | null; ip: string | null };
  cpu: { percent: number; cores: number; load: [number, number, number]; perCore?: number[] };
  gpus?: { name: string; percent: number; memPercent: number | null; tempC: number | null }[];
  fans?: { label: string; rpm: number }[];
  mem: { percent: number; usedBytes: number; totalBytes: number };
  swap: { percent: number };
  uptimeSeconds: number;
  net: { rxBps: number; txBps: number };
  temps: { cpu: number | null; disks: Record<string, number> };
  fs: { mount: string; device: string; usedBytes: number; totalBytes: number; percent: number }[];
  diskio: Record<string, { readBps: number; writeBps: number }>;
  processes: { pid: number; name: string; cpu: number; memPercent: number }[];
}
export interface RaidView {
  device: string;
  level: string;
  state: 'correcto' | 'degradado' | 'reconstruyendo' | 'comprobando';
  progress: number | null;
  pattern: string;
  mismatchCount: number;
  members: { name: string; ok: boolean }[];
  lastCheckAt: number | null;
  lastCheckResult: string | null;
  /** Folders where it is mounted. */
  mounts?: string[];
}
export interface DiskHealth {
  device: string;
  model: string | null;
  level: 'ok' | 'vigilar' | 'fallo';
  reasons: string[];
  tempC: number | null;
  powerOnHours: number | null;
  reallocated: number | null;
  pending: number | null;
  uncorrectable: number | null;
  sizeBytes?: number | null;
  rotational?: boolean | null;
  /** false: the disk exists but there is no SMART reading yet (asleep, no access or pending). */
  hasSmart?: boolean;
  /** Folders where it is mounted: directly or through a RAID (via = md127). */
  mounts?: { mount: string; via: string | null }[];
}
export interface ServerNow {
  at: number;
  glances: { available: true; at: number; source?: 'host' | 'glances'; snapshot: ServerSnapshot } | { available: false; reason: string };
  raid: RaidView[];
  disks: DiskHealth[];
  smartAvailable: boolean;
}
export interface ContainerView {
  id: string;
  name: string;
  stack: string | null;
  service: string | null;
  image: string;
  state: 'running' | 'exited' | 'restarting' | 'paused' | 'created' | 'dead';
  health: 'healthy' | 'unhealthy' | 'starting' | null;
  createdAt?: number | null;
  startedAt: number | null;
  restartCount: number;
  lastExit: { code: number; oom: boolean; at: number } | null;
  ports: { private: number; public: number; type: 'tcp' | 'udp' }[];
  ip?: string | null;
  url: string | null;
  links: string[];
  icon: string;
  isSelf: boolean;
  status: 'new' | 'visible' | 'hidden';
  important: boolean;
  restartPolicy: string | null;
  update?: 'available' | 'up_to_date' | 'unknown';
  updateTo?: string | null;
  updateFrom?: string | null;
  stats?: { cpuPercent: number; memBytes: number; memLimit: number; rxBps: number; txBps: number };
}
export type ContainersResult = { available: true; host?: string | null; containers: ContainerView[] } | { available: false; reason: string };
