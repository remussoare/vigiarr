import type { AppDeps } from '../../app.js';
import { getConnection } from '../../connections/store.js';
import { getSettings } from '../../settings/store.js';
import { detectServiceContainer } from '../docker/service-detector.js';
import { recordEvent } from '../../events/store.js';
import { getGlancesSnapshot, type SnapshotResult } from './client.js';
import { createHostMetricsReader, isHostMetricsAvailable } from './host-metrics.js';
import { compact, saveSample } from './history.js';
import { readRaid, trackRaidCheck, type RaidCheck, type RaidInfo } from './raid.js';
import { listDisks, readBlockInfo } from '../docker/tools.js';
import { readHostFs } from './hostfs.js';
import { evaluateSmart, parseGlancesSmart, type DiskHealth, type SmartReading } from './smart.js';

export interface ServerNow {
  at: number;
  glances: SnapshotResult;
  raid: (RaidInfo & RaidCheck & { mounts: string[] })[];
  disks: DiskView[];
  smartAvailable: boolean;
}
/** Physical host disk: /sys data always; SMART only if there is a reading (hasSmart). */
export type DiskView = DiskHealth & { sizeBytes: number | null; rotational: boolean | null; hasSmart: boolean; mounts: { mount: string; via: string | null }[] };

/** "sda1" → "sda", "nvme0n1p2" → "nvme0n1", "md127" → "md127". */
export function parentDisk(dev: string): string {
  const d = dev.replace(/^\/dev\//, '');
  if (/^(nvme\d+n\d+|mmcblk\d+)p\d+$/.test(d)) return d.replace(/p\d+$/, '');
  if (/^(sd|hd|vd)[a-z]+\d+$/.test(d)) return d.replace(/\d+$/, '');
  return d;
}

export interface ServerMonitor {
  tick(now?: number): Promise<ServerNow>;
  /** Glances only (CPU, RAM, network…) for whoever is watching: no history, events, RAID or SMART. */
  tickLive(now?: number): Promise<ServerNow>;
  latest(): ServerNow | undefined;
  /** SMART readings from another source (e.g. smartctl, Task 15) when Glances does not provide them. */
  setExtraSmart(readings: SmartReading[]): void;
}

const FS_HIGH = 90;
const CPU_HOT = 85;
const DISK_HOT = 55;
const HOT_SAMPLES = 3;
const HOUR = 3_600_000;

export function createServerMonitor(deps: AppDeps): ServerMonitor {
  const clock = deps.clock ?? Date.now;
  let last: ServerNow | undefined;
  let extraSmart: SmartReading[] = [];
  let lastCompact = 0;
  const hot = new Map<string, number>(); // // consecutive samples above the threshold
  const fsHigh = new Set<string>();
  const hostReader = deps.config.hostRoot
    ? createHostMetricsReader({ hostRoot: deps.config.hostRoot, hostSys: deps.config.hostSys })
    : null;
  const ev = (type: string, target: string, severity: 'info' | 'warning' | 'critical', details: unknown, now: number) =>
    recordEvent(deps.db, { type, target, severity, details }, now);

  async function fetchGlances(): Promise<SnapshotResult> {
    if (deps.glancesFetch) {
      const g = await getGlancesSnapshot('http://demo', deps.glancesFetch);
      if (g.available && deps.config.hostRoot) {
        const fs = readHostFs(deps.config.hostRoot);
        if (fs && fs.length) g.snapshot.fs = fs;
      }
      return g;
    }

    const lanHost = getSettings(deps.db).serverLanHost || '';

    // 1. Direct Linux host metrics (/host/root/proc + /host/sys): <2 ms, zero Glances container required.
    if (hostReader && isHostMetricsAvailable(deps.config.hostRoot)) {
      const direct = hostReader.read(clock(), lanHost);
      if (direct.available) return direct;
    }

    // 2. Fallback to Glances (if explicitly configured or auto-detected via Docker).
    const conn = getConnection(deps.db, deps.config.secretKey, 'glances');
    let url = conn?.url;
    if (!url && deps.docker) {
      try {
        const rawContainers = await deps.docker.listContainers().catch(() => []);
        const detected = detectServiceContainer(rawContainers, 'glances', lanHost || 'localhost');
        if (detected?.url) {
          url = detected.url;
        }
      } catch {
        // ignore
      }
    }
    const g: SnapshotResult = url ? await getGlancesSnapshot(url) : { available: false, reason: 'not_configured' };
    // Glances in a container only sees its own folders: if the server's file system is mounted, Vigiarr reads the space.
    if (g.available && deps.config.hostRoot) {
      const fs = readHostFs(deps.config.hostRoot);
      if (fs && fs.length) g.snapshot.fs = fs;
    }
    return g;
  }
  // Glances' raw JSON is not sent to clients.
  function publicView(glances: SnapshotResult): SnapshotResult {
    if (!glances.available) return glances;
    const snapshot = { ...glances.snapshot } as Partial<typeof glances.snapshot>;
    delete snapshot.smartRaw;
    delete snapshot.raidRaw;
    return { ...glances, snapshot: snapshot as typeof glances.snapshot };
  }

  async function tickLive(now = clock()): Promise<ServerNow> {
    if (!last) return tick(now);
    const glances = await fetchGlances();
    if (!glances.available) return last;
    last = { ...last, at: now, glances: publicView(glances) };
    deps.hub?.publish('glances.now', last);
    return last;
  }

  async function tick(now = clock()): Promise<ServerNow> {
    const glances = await fetchGlances();

    const raidInfo = readRaid(deps.config.hostProc ?? '/host/proc', deps.config.hostSys ?? '/host/sys');
    const checks = trackRaidCheck(deps.db, raidInfo, now);
    // Folders mounted per device (from Vigiarr or Glances), to know what each disk and RAID belongs to.
    const fsList = glances.available ? glances.snapshot.fs : [];
    const mountsOf = (dev: string) => fsList.filter((f) => f.device.replace(/^\/dev\//, '') === dev).map((f) => f.mount);
    const raid = raidInfo.map((r, i) => ({ ...r, ...checks[i], mounts: mountsOf(r.device) }));
    const diskMounts = (disk: string) => {
      const direct = fsList.filter((f) => parentDisk(f.device) === disk && !f.device.includes('/md')).map((f) => ({ mount: f.mount, via: null as string | null }));
      const viaRaid = raid.filter((r) => r.members.some((m) => parentDisk(m.name) === disk)).flatMap((r) => r.mounts.map((mount) => ({ mount, via: r.device })));
      return [...direct, ...viaRaid];
    };

    const glancesSmart = glances.available ? parseGlancesSmart(glances.snapshot.smartRaw) : [];
    const readings = glancesSmart.length ? glancesSmart : extraSmart;
    const health = new Map(evaluateSmart(deps.db, readings, now).map((d) => [d.device, d]));
    const hostSys = deps.config.hostSys ?? '/host/sys';
    const devices = [...new Set([...listDisks(hostSys), ...health.keys()])].sort();
    const disks: DiskView[] = devices.map((device) => {
      const info = readBlockInfo(hostSys, device);
      const h = health.get(device);
      if (h) return { ...h, model: h.model ?? info.model, sizeBytes: info.sizeBytes, rotational: info.rotational, hasSmart: true, mounts: diskMounts(device) };
      return { device, model: info.model, passed: null, tempC: null, powerOnHours: null, reallocated: null, pending: null, uncorrectable: null, level: 'ok', reasons: [], sizeBytes: info.sizeBytes, rotational: info.rotational, hasSmart: false, mounts: diskMounts(device) };
    });

    // --- events on state change ---
    for (const r of raid) {
      const prev = last?.raid.find((x) => x.device === r.device);
      if (prev && prev.state !== r.state) {
        ev('raid.state_changed', r.device, r.state === 'degradado' || r.state === 'reconstruyendo' ? 'critical' : 'info', { from: prev.state, to: r.state, pattern: r.pattern }, now);
      }
      if (prev && r.lastCheckAt !== prev.lastCheckAt && r.lastCheckResult && r.lastCheckFailed) {
        ev('raid.check_failed', r.device, 'critical', { result: r.lastCheckResult }, now);
      }
    }
    for (const d of disks) {
      if (!d.hasSmart) continue;
      const prev = last?.disks.find((x) => x.device === d.device && x.hasSmart);
      if (prev && prev.level !== d.level) ev('smart.level_changed', d.device, d.level === 'fallo' ? 'critical' : d.level === 'vigilar' ? 'warning' : 'info', { from: prev.level, to: d.level, reasons: d.reasons }, now);
      for (const reason of d.increased ?? []) ev('smart.counter_increased', d.device, 'warning', { reason }, now);
    }
    if (glances.available) {
      const s = glances.snapshot;
      saveSample(deps.db, s, now);
      for (const f of s.fs) {
        if (f.percent >= FS_HIGH && !fsHigh.has(f.mount)) {
          fsHigh.add(f.mount);
          ev('fs.usage_high', f.mount, 'warning', { percent: f.percent }, now);
        } else if (f.percent < FS_HIGH) fsHigh.delete(f.mount);
      }
      const temps: [string, number | null, number][] = [['cpu', s.temps.cpu, CPU_HOT], ...Object.entries(s.temps.disks).map(([k, v]) => [k, v, DISK_HOT] as [string, number, number])];
      for (const [k, v, limit] of temps) {
        const n = v !== null && v >= limit ? (hot.get(k) ?? 0) + 1 : 0;
        hot.set(k, n);
        if (n === HOT_SAMPLES) ev('temp.high', k, 'warning', { tempC: v }, now);
      }
    }
    if (now - lastCompact > HOUR) {
      compact(deps.db, now);
      lastCompact = now;
    }

    last = { at: now, glances: publicView(glances), raid, disks, smartAvailable: readings.length > 0 };
    deps.hub?.publish('glances.now', last);
    return last;
  }

  return { tick, tickLive, latest: () => last, setExtraSmart: (r) => (extraSmart = r) };
}

/**
 * Full sampling (history, events, RAID, SMART) every `fullMs`; in between, if someone is
 * watching the server, a light Glances read every `liveMs` so CPU/RAM are almost live.
 */
export function startSampler(monitor: ServerMonitor, opts: { hasWatchers?: () => boolean; fullMs?: number; liveMs?: number } = {}): () => void {
  const { hasWatchers = () => false, fullMs = 30_000, liveMs = 3_000 } = opts;
  let running = false;
  let sinceFull = 0;
  const t = setInterval(async () => {
    sinceFull += liveMs;
    if (running) return;
    const full = sinceFull >= fullMs;
    if (!full && !hasWatchers()) return;
    running = true;
    try {
      if (full) {
        sinceFull = 0;
        await monitor.tick();
      } else await monitor.tickLive();
    } catch (e) {
      console.error('Muestreo del servidor:', (e as Error).message);
    } finally {
      running = false;
    }
  }, liveMs);
  return () => clearInterval(t);
}
