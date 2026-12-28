export interface ServerSnapshot {
  /** Machine data (null if Glances does not provide it). */
  host: { hostname: string | null; os: string | null; kernel: string | null; cpuModel: string | null; ip: string | null };
  cpu: { percent: number; cores: number; load: [number, number, number]; perCore: number[] };
  gpus: { name: string; percent: number; memPercent: number | null; tempC: number | null }[];
  fans: { label: string; rpm: number }[];
  mem: { percent: number; usedBytes: number; totalBytes: number };
  swap: { percent: number };
  uptimeSeconds: number;
  net: { rxBps: number; txBps: number };
  temps: { cpu: number | null; disks: Record<string, number> };
  fs: { mount: string; device: string; usedBytes: number; totalBytes: number; percent: number }[];
  diskio: Record<string, { readBps: number; writeBps: number }>;
  processes: { pid: number; name: string; cpu: number; memPercent: number }[];
  smartRaw: unknown | null;
  raidRaw: unknown | null;
}

export type SnapshotResult = { available: true; at: number; source?: 'host' | 'glances'; snapshot: ServerSnapshot } | { available: false; reason: string };

const PLUGINS = ['cpu', 'load', 'mem', 'memswap', 'uptime', 'sensors', 'fs', 'diskio', 'network', 'processlist', 'raid', 'smart', 'system', 'quicklook', 'percpu', 'gpu', 'ip'] as const;
type Plugin = (typeof PLUGINS)[number];

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** "12 days, 3:04:05", "3:04:05", number, or Glances v5 `{ seconds, uptime }` → seconds. */
export function parseUptime(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.seconds === 'number' && Number.isFinite(o.seconds)) return o.seconds;
    if (typeof o.uptime === 'string') return parseUptime(o.uptime);
    return 0;
  }
  if (typeof v !== 'string') return 0;
  const m = v.match(/(?:(\d+)\s+days?,\s*)?(\d+):(\d+):(\d+)/);
  if (!m) return 0;
  return Number(m[1] ?? 0) * 86400 + Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

const VIRTUAL_NET = /^(lo|docker\d*|veth|br-|virbr|tailscale|wg|tun)/;
const VIRTUAL_FS = /^(overlay|tmpfs|squashfs|devtmpfs|nsfs)$/;
const IGNORED_DISK = /^(loop|ram|zram|dm-|sr)\d*/;
/** Partitions (sda1, nvme0n1p2, mmcblk0p1): for read/write only whole disks and RAID count. */
const PARTITION = /^(sd[a-z]+\d+|hd[a-z]+\d+|vd[a-z]+\d+|(nvme\d+n\d+|mmcblk\d+)p\d+)$/;

const rate = (o: Record<string, unknown>, key: string) => {
  const r = o[`${key}_rate_per_sec`];
  if (typeof r === 'number') return r;
  const t = num(o.time_since_update, 1) || 1;
  return num(o[key]) / t;
};

type IoSample = { at: number; r: number; w: number };
const WINDOW = 60_000;
const ioHistory = new Map<string, Map<string, IoSample[]>>();
const apiVersionCache = new Map<string, 4 | 5>();

/**
 * Average speed over the last minute from Glances' total counters (read_bytes_gauge).
 * The speed Glances reports is only that of its last ~3 s and almost always comes out 0 on a quiet server.
 */
export function diskRates(
  hist: Map<string, IoSample[]>,
  disk: string,
  s: { readGauge: number | null; writeGauge: number | null; readBps: number; writeBps: number },
  now: number,
): { readBps: number; writeBps: number } {
  if (s.readGauge === null || s.writeGauge === null) return { readBps: s.readBps, writeBps: s.writeBps };
  const list = (hist.get(disk) ?? []).filter((x) => x.at >= now - WINDOW && x.at < now);
  const first = list[0];
  list.push({ at: now, r: s.readGauge, w: s.writeGauge });
  hist.set(disk, list);
  if (!first) return { readBps: s.readBps, writeBps: s.writeBps };
  const dt = (now - first.at) / 1000;
  return { readBps: Math.max(0, (s.readGauge - first.r) / dt), writeBps: Math.max(0, (s.writeGauge - first.w) / dt) };
}

/** The same device mounted in several folders (bind mounts, e.g. from the RAID) counts once: the shortest path. */
function dedupeFs<T extends { mount: string; device: string }>(list: T[]): T[] {
  const best = new Map<string, T>();
  for (const f of list) {
    const cur = best.get(f.device);
    if (!cur || f.mount.length < cur.mount.length) best.set(f.device, f);
  }
  return list.filter((f) => best.get(f.device) === f);
}

async function fetchPlugins(base: string, apiVer: 4 | 5, fetchImpl: typeof fetch, timeoutMs: number) {
  return Promise.all(
    PLUGINS.map(async (p) => {
      try {
        const res = await fetchImpl(`${base}/api/${apiVer}/${p}`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) return { p, ok: false as const, status: res.status, reason: `HTTP ${res.status}` };
        return { p, ok: true as const, data: (await res.json()) as unknown };
      } catch (e) {
        const err = e as Error & { cause?: { code?: string } };
        const reason = err.name === 'TimeoutError' ? 'timeout' : (err.cause?.code ?? err.message);
        return { p, ok: false as const, status: 0, reason };
      }
    }),
  );
}

export async function getGlancesSnapshot(baseUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = 5000): Promise<SnapshotResult> {
  const base = baseUrl.replace(/\/+$/, '');
  let apiVer: 4 | 5 = apiVersionCache.get(base) ?? 4;
  let results = await fetchPlugins(base, apiVer, fetchImpl, timeoutMs);
  if (results.every((r) => !r.ok && r.status === 404)) {
    const alt: 4 | 5 = apiVer === 4 ? 5 : 4;
    const altResults = await fetchPlugins(base, alt, fetchImpl, timeoutMs);
    if (altResults.some((r) => r.ok)) {
      apiVer = alt;
      results = altResults;
      apiVersionCache.set(base, apiVer);
    }
  } else if (results.some((r) => r.ok)) {
    apiVersionCache.set(base, apiVer);
  }
  if (results.every((r) => !r.ok)) return { available: false, reason: (results[0] as { reason: string }).reason };
  const d = Object.fromEntries(results.map((r) => [r.p, r.ok ? r.data : null])) as Record<Plugin, unknown>;

  const cpu = obj(d.cpu);
  const load = obj(d.load);
  const mem = obj(d.mem);
  const sensors = arr(d.sensors);
  const isTemp = (s: Record<string, unknown>) => String(s.type ?? '').startsWith('temperature');
  const cpuTemp =
    sensors.find((s) => /^(Package id|Tctl|Tdie|CPU)/i.test(String(s.label)) && isTemp(s)) ??
    sensors
      .filter((s) => /^Core\s*\d+/i.test(String(s.label)) && isTemp(s))
      .sort((a, b) => num(b.value) - num(a.value))[0];
  const disks: Record<string, number> = {};
  for (const s of sensors) if (/^(sd[a-z]+|nvme\d+n\d+|hd[a-z])$/.test(String(s.label)) && isTemp(s)) disks[String(s.label)] = num(s.value);

  const net = arr(d.network).filter((n) => !VIRTUAL_NET.test(String(n.interface_name)));
  const netRx = (n: Record<string, unknown>) => num(n.bytes_recv_rate_per_sec, num(n.rx));
  const netTx = (n: Record<string, unknown>) => num(n.bytes_sent_rate_per_sec, num(n.tx));
  const diskio: ServerSnapshot['diskio'] = {};
  const ioHist = ioHistory.get(base) ?? new Map<string, IoSample[]>();
  ioHistory.set(base, ioHist);
  for (const x of arr(d.diskio)) {
    const name = String(x.disk_name);
    if (IGNORED_DISK.test(name) || PARTITION.test(name)) continue;
    // Cumulative counters: Glances sends the total since boot in `read_bytes`/`write_bytes`
    // (`*_gauge` only exists in some versions). The last-minute average is computed from the history.
    const gauge = (k: string) => {
      const g = x[`${k}_gauge`];
      if (typeof g === 'number') return g;
      const c = x[k];
      return typeof c === 'number' ? c : null;
    };
    diskio[name] = diskRates(ioHist, name, { readGauge: gauge('read_bytes'), writeGauge: gauge('write_bytes'), readBps: rate(x, 'read_bytes'), writeBps: rate(x, 'write_bytes') }, Date.now());
  }

  const system = obj(d.system);
  const perCore = arr(d.percpu).sort((a, b) => num(a.cpu_number) - num(b.cpu_number)).map((c) => num(c.total));
  const fallbackIp = net.map((n) => str(n.address)).find(Boolean) ?? null;
  const snapshot: ServerSnapshot = {
    host: {
      hostname: str(system.hostname),
      os: str(system.linux_distro) ?? str(system.os_name),
      kernel: str(system.os_version),
      cpuModel: str(obj(d.quicklook).cpu_name),
      ip: str(obj(d.ip).address) ?? fallbackIp,
    },
    cpu: {
      percent: num(cpu.total),
      cores: num(cpu.cpucore, num(cpu.cpucount, num(load.cpucore, perCore.length))),
      load: [num(load.min1), num(load.min5), num(load.min15)],
      perCore,
    },
    gpus: arr(d.gpu).map((g) => ({ name: String(g.name ?? g.gpu_id ?? 'GPU'), percent: num(g.proc), memPercent: numOrNull(g.mem), tempC: numOrNull(g.temperature) })),
    fans: sensors.filter((s) => String(s.type ?? '').startsWith('fan') && num(s.value) > 0).map((s) => ({ label: String(s.label), rpm: num(s.value) })),
    mem: { percent: num(mem.percent), usedBytes: num(mem.used), totalBytes: num(mem.total) },
    swap: { percent: num(obj(d.memswap).percent) },
    uptimeSeconds: parseUptime(d.uptime),
    net: { rxBps: net.reduce((a, n) => a + netRx(n), 0), txBps: net.reduce((a, n) => a + netTx(n), 0) },
    temps: { cpu: cpuTemp ? num(cpuTemp.value) : null, disks },
    fs: dedupeFs(
      arr(d.fs)
        .filter((f) => !VIRTUAL_FS.test(String(f.fs_type)) && !String(f.mnt_point).startsWith('/var/lib/docker'))
        .map((f) => ({ mount: String(f.mnt_point), device: String(f.device_name), usedBytes: num(f.used), totalBytes: num(f.size), percent: num(f.percent) })),
    ),
    diskio,
    processes: arr(d.processlist)
      .map((p) => ({ pid: num(p.pid), name: String(p.name ?? ''), cpu: num(p.cpu_percent), memPercent: num(p.memory_percent) }))
      .sort((a, b) => b.cpu - a.cpu)
      .slice(0, 10),
    smartRaw: d.smart ?? null,
    raidRaw: d.raid ?? null,
  };
  return { available: true, at: Date.now(), source: 'glances', snapshot };
}
