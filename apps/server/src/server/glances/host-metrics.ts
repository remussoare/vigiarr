import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { diskRates, type ServerSnapshot, type SnapshotResult } from './client.js';
import { readHostFs } from './hostfs.js';

const VIRTUAL_NET = /^(lo|docker\d*|veth|br-|virbr|tailscale|wg|tun)/;
const IGNORED_DISK = /^(loop|ram|zram|dm-|sr)\d*/;
const PARTITION = /^(sd[a-z]+\d+|hd[a-z]+\d+|vd[a-z]+\d+|(nvme\d+n\d+|mmcblk\d+)p\d+)$/;

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

export function isHostMetricsAvailable(hostRoot?: string): boolean {
  if (!hostRoot) return false;
  return existsSync(join(hostRoot, 'proc/stat')) && existsSync(join(hostRoot, 'proc/meminfo'));
}

interface CpuTicks {
  busy: number;
  total: number;
}

function parseProcStat(text: string): { total: CpuTicks | null; cores: CpuTicks[] } {
  let total: CpuTicks | null = null;
  const cores: CpuTicks[] = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^cpu(\d*)\s+(.+)$/);
    if (!m) continue;
    const nums = m[2].trim().split(/\s+/).map(Number);
    if (nums.length < 4 || nums.some((n) => !Number.isFinite(n))) continue;
    const [user, nice, system, idle, iowait = 0, irq = 0, softirq = 0, steal = 0] = nums;
    const tot = user + nice + system + idle + iowait + irq + softirq + steal;
    const busy = tot - idle - iowait;
    if (m[1] === '') total = { busy, total: tot };
    else cores[Number(m[1])] = { busy, total: tot };
  }
  return { total, cores: cores.filter(Boolean) };
}

function cpuPct(prev: CpuTicks | undefined, cur: CpuTicks | undefined): number {
  if (!prev || !cur) return 0;
  const dt = cur.total - prev.total;
  if (dt <= 0) return 0;
  const db = Math.max(0, cur.busy - prev.busy);
  return Math.round(Math.min(100, (db / dt) * 100) * 10) / 10;
}

function parseMemInfo(text: string): { mem: ServerSnapshot['mem']; swap: ServerSnapshot['swap'] } {
  const vals = new Map<string, number>();
  for (const line of text.split('\n')) {
    const m = line.match(/^([A-Za-z0-9_()]+):\s+(\d+)\s*(kB)?/);
    if (m) vals.set(m[1], Number(m[2]) * 1024);
  }
  const totalBytes = vals.get('MemTotal') ?? 0;
  const availBytes =
    vals.get('MemAvailable') ??
    ((vals.get('MemFree') ?? 0) + (vals.get('Buffers') ?? 0) + (vals.get('Cached') ?? 0));
  const usedBytes = Math.max(0, totalBytes - availBytes);
  const percent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;

  const swapTotal = vals.get('SwapTotal') ?? 0;
  const swapFree = vals.get('SwapFree') ?? 0;
  const swapPercent = swapTotal > 0 ? Math.round(((swapTotal - swapFree) / swapTotal) * 1000) / 10 : 0;
  return { mem: { percent, usedBytes, totalBytes }, swap: { percent: swapPercent } };
}

function parseLoadAvg(text: string | null): [number, number, number] {
  if (!text) return [0, 0, 0];
  const p = text.trim().split(/\s+/).map(Number);
  return [
    Number.isFinite(p[0]) ? p[0] : 0,
    Number.isFinite(p[1]) ? p[1] : 0,
    Number.isFinite(p[2]) ? p[2] : 0,
  ];
}

function parseNetDev(text: string | null): { rx: number; tx: number } | null {
  if (!text) return null;
  let rx = 0;
  let tx = 0;
  for (const line of text.split('\n').slice(2)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const iface = line.slice(0, idx).trim();
    if (!iface || VIRTUAL_NET.test(iface)) continue;
    const cols = line.slice(idx + 1).trim().split(/\s+/).map(Number);
    if (cols.length < 9) continue;
    if (Number.isFinite(cols[0])) rx += cols[0];
    if (Number.isFinite(cols[8])) tx += cols[8];
  }
  return { rx, tx };
}

function parseDiskStats(text: string | null): Record<string, { readBytes: number; writeBytes: number }> {
  const out: Record<string, { readBytes: number; writeBytes: number }> = {};
  if (!text) return out;
  for (const line of text.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 10) continue;
    const name = cols[2];
    if (!name || IGNORED_DISK.test(name) || PARTITION.test(name)) continue;
    const readSectors = Number(cols[5]);
    const writeSectors = Number(cols[9]);
    if (!Number.isFinite(readSectors) || !Number.isFinite(writeSectors)) continue;
    out[name] = { readBytes: readSectors * 512, writeBytes: writeSectors * 512 };
  }
  return out;
}

function parseHostIpFromFibTrie(text: string | null): string | null {
  if (!text) return null;
  const lines = text.split('\n');
  let best: string | null = null;
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i + 1]?.includes('/32 host LOCAL')) continue;
    const m = lines[i].match(/\|--\s+(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/);
    if (!m) continue;
    const ip = m[1];
    if (ip.startsWith('127.') || ip.startsWith('169.254.')) continue;
    // Prefer RFC1918 LAN IPs (10.x / 192.168.x) over Docker 172.17-31.x bridges
    if (ip.startsWith('10.') || ip.startsWith('192.168.')) return ip;
    if (!best) best = ip;
  }
  return best;
}

function readSensors(hostSys?: string): {
  cpuTemp: number | null;
  diskTemps: Record<string, number>;
  fans: ServerSnapshot['fans'];
} {
  const diskTemps: Record<string, number> = {};
  const fans: ServerSnapshot['fans'] = [];
  let cpuTemp: number | null = null;
  const coreTemps: number[] = [];

  if (!hostSys) return { cpuTemp, diskTemps, fans };

  const hwmonDir = join(hostSys, 'class/hwmon');
  try {
    for (const entry of readdirSync(hwmonDir)) {
      const dir = join(hwmonDir, entry);
      const chip = (readText(join(dir, 'name')) ?? '').trim().toLowerCase();
      let files: string[];
      try {
        files = readdirSync(dir);
      } catch {
        continue;
      }

      for (const f of files) {
        const tm = f.match(/^temp(\d+)_input$/);
        if (tm) {
          const raw = Number(readText(join(dir, f))?.trim());
          if (!Number.isFinite(raw) || raw <= 0 || raw > 150_000) continue;
          const deg = Math.round((raw / 1000) * 10) / 10;
          const label = (readText(join(dir, `temp${tm[1]}_label`)) ?? '').trim();

          if (/^(coretemp|k10temp|zenpower|cpu_thermal|acpitz)$/i.test(chip) || /^(Package id|Tctl|Tdie|CPU)/i.test(label)) {
            if (/^(Package id|Tctl|Tdie|CPU)/i.test(label)) {
              cpuTemp = deg;
            } else if (/^Core\s*\d+/i.test(label)) {
              coreTemps.push(deg);
            } else if (cpuTemp === null && /^(k10temp|zenpower|cpu_thermal)$/i.test(chip)) {
              cpuTemp = deg;
            }
          } else if (chip === 'nvme' || chip === 'drivetemp') {
            const devName = label || chip;
            if (/^(sd[a-z]+|nvme\d+n\d+)$/.test(devName)) diskTemps[devName] = deg;
          }
        }

        const fm = f.match(/^fan(\d+)_input$/);
        if (fm) {
          const rpm = Number(readText(join(dir, f))?.trim());
          if (!Number.isFinite(rpm) || rpm <= 0) continue;
          const label = (readText(join(dir, `fan${fm[1]}_label`)) ?? '').trim() || `Fan ${fm[1]}`;
          fans.push({ label, rpm: Math.round(rpm) });
        }
      }
    }
  } catch {
    /* hwmon unavailable */
  }

  if (cpuTemp === null && coreTemps.length > 0) {
    cpuTemp = Math.max(...coreTemps);
  }

  if (cpuTemp === null) {
    const tzDir = join(hostSys, 'class/thermal');
    try {
      for (const entry of readdirSync(tzDir)) {
        if (!entry.startsWith('thermal_zone')) continue;
        const type = (readText(join(tzDir, entry, 'type')) ?? '').trim().toLowerCase();
        if (!/(x86_pkg_temp|cpu|soc|tctl)/.test(type)) continue;
        const raw = Number(readText(join(tzDir, entry, 'temp'))?.trim());
        if (Number.isFinite(raw) && raw > 0 && raw < 150_000) {
          cpuTemp = Math.round((raw / 1000) * 10) / 10;
          break;
        }
      }
    } catch {
      /* thermal_zone unavailable */
    }
  }

  return { cpuTemp, diskTemps, fans };
}

function readAmdGpus(hostSys?: string): ServerSnapshot['gpus'] {
  if (!hostSys) return [];
  const gpus: ServerSnapshot['gpus'] = [];
  const drmDir = join(hostSys, 'class/drm');
  try {
    for (const card of readdirSync(drmDir)) {
      if (!/^card\d+$/.test(card)) continue;
      const devDir = join(drmDir, card, 'device');
      const busyText = readText(join(devDir, 'gpu_busy_percent'));
      if (busyText === null) continue;
      const percent = Number(busyText.trim());
      if (!Number.isFinite(percent)) continue;
      const vramUsed = Number(readText(join(devDir, 'mem_info_vram_used'))?.trim());
      const vramTotal = Number(readText(join(devDir, 'mem_info_vram_total'))?.trim());
      const memPercent =
        Number.isFinite(vramUsed) && Number.isFinite(vramTotal) && vramTotal > 0
          ? Math.round((vramUsed / vramTotal) * 1000) / 10
          : null;
      gpus.push({ name: `GPU ${card}`, percent, memPercent, tempC: null });
    }
  } catch {
    /* no drm */
  }
  return gpus;
}

function detectPageSize(hostRoot: string): number {
  const smaps = readText(join(hostRoot, 'proc/self/smaps')) ?? readText('/proc/self/smaps');
  const m = smaps?.match(/^KernelPageSize:\s+(\d+)\s+kB/m);
  if (m) {
    const kb = Number(m[1]);
    if (Number.isFinite(kb) && kb > 0) return kb * 1024;
  }
  return 4096;
}

function readHostProcesses(
  hostRoot: string,
  prevProcs: Map<number, number>,
  dtTotal: number,
  memTotalBytes: number,
  pageSize: number,
): { processes: ServerSnapshot['processes']; nextProcs: Map<number, number> } {
  const nextProcs = new Map<number, number>();
  const procDir = join(hostRoot, 'proc');
  let entries: string[];
  try {
    entries = readdirSync(procDir);
  } catch {
    return { processes: [], nextProcs };
  }

  const list: (ServerSnapshot['processes'][number] & { rssPages: number })[] = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    const stat = readText(join(procDir, entry, 'stat'));
    if (!stat) continue;
    const open = stat.indexOf('(');
    const close = stat.lastIndexOf(')');
    if (open === -1 || close <= open) continue;
    const name = stat.slice(open + 1, close).trim();
    if (!name) continue;
    const rest = stat.slice(close + 2).trim().split(/\s+/);
    // Field 14 (utime) = rest[11], Field 15 (stime) = rest[12], Field 24 (rss pages) = rest[21]
    if (rest.length < 22) continue;
    const utime = Number(rest[11]);
    const stime = Number(rest[12]);
    const rssPages = Number(rest[21]);
    if (!Number.isFinite(utime) || !Number.isFinite(stime) || !Number.isFinite(rssPages)) continue;

    const totalTicks = utime + stime;
    nextProcs.set(pid, totalTicks);

    let cpu = 0;
    if (dtTotal > 0) {
      const prev = prevProcs.get(pid);
      if (prev !== undefined && totalTicks >= prev) {
        cpu = Math.round(Math.min(100, ((totalTicks - prev) / dtTotal) * 100) * 10) / 10;
      }
    }
    const memPercent =
      memTotalBytes > 0 && rssPages > 0
        ? Math.round(Math.min(100, ((rssPages * pageSize) / memTotalBytes) * 100) * 10) / 10
        : 0;

    // Skip idle kernel threads (0 RSS and 0 CPU)
    if (cpu === 0 && rssPages <= 0) continue;
    list.push({ pid, name, cpu, memPercent, rssPages });
  }

  list.sort((a, b) => b.cpu - a.cpu || b.memPercent - a.memPercent || b.rssPages - a.rssPages);
  return {
    processes: list.slice(0, 10).map(({ pid, name, cpu, memPercent }) => ({ pid, name, cpu, memPercent })),
    nextProcs,
  };
}

export interface HostMetricsReader {
  read(now?: number, lanHostHint?: string): SnapshotResult;
}

/**
 * Direct Linux host metrics reader from `/host/root/proc`, `/host/root/etc`, and `/host/sys`.
 * Returns the exact same `ServerSnapshot` as Glances with <2 ms latency and zero extra containers.
 */
export function createHostMetricsReader(opts: { hostRoot: string; hostSys?: string }): HostMetricsReader {
  let prevCpu: { total: CpuTicks | null; cores: CpuTicks[] } | null = null;
  let prevProcs = new Map<number, number>();
  let prevNet: { at: number; rx: number; tx: number } | null = null;
  const ioHist = new Map<string, { at: number; r: number; w: number }[]>();
  let staticHost: Omit<ServerSnapshot['host'], 'ip'> | null = null;
  const pageSize = detectPageSize(opts.hostRoot);

  function loadStaticHost(): Omit<ServerSnapshot['host'], 'ip'> {
    if (staticHost) return staticHost;
    const hostname = readText(join(opts.hostRoot, 'etc/hostname'))?.trim() || null;
    const osRelease = readText(join(opts.hostRoot, 'etc/os-release')) ?? '';
    const prettyMatch = osRelease.match(/^PRETTY_NAME=(?:"([^"]+)"|(.+))$/m);
    const os = (prettyMatch?.[1] ?? prettyMatch?.[2] ?? '').trim() || null;
    const kernel = readText(join(opts.hostRoot, 'proc/sys/kernel/osrelease'))?.trim() || null;
    const cpuinfo = readText(join(opts.hostRoot, 'proc/cpuinfo')) ?? '';
    const modelMatch = cpuinfo.match(/^model name\s*:\s*(.+)$/m);
    const cpuModel = modelMatch?.[1]?.trim() || null;
    staticHost = { hostname, os, kernel, cpuModel };
    return staticHost;
  }

  return {
    read(now = Date.now(), lanHostHint?: string): SnapshotResult {
      const statText = readText(join(opts.hostRoot, 'proc/stat'));
      const memText = readText(join(opts.hostRoot, 'proc/meminfo'));
      if (!statText || !memText) return { available: false, reason: 'host_proc_unavailable' };

      const curCpu = parseProcStat(statText);
      const dtTotal =
        prevCpu?.total && curCpu.total ? Math.max(0, curCpu.total.total - prevCpu.total.total) : 0;
      const totalPct = prevCpu ? cpuPct(prevCpu.total ?? undefined, curCpu.total ?? undefined) : 0;
      const perCore = curCpu.cores.map((c, i) => (prevCpu ? cpuPct(prevCpu.cores[i], c) : 0));
      prevCpu = curCpu;

      const { mem, swap } = parseMemInfo(memText);
      const { processes, nextProcs } = readHostProcesses(opts.hostRoot, prevProcs, dtTotal, mem.totalBytes, pageSize);
      prevProcs = nextProcs;
      const load = parseLoadAvg(readText(join(opts.hostRoot, 'proc/loadavg')));
      const uptimeRaw = Number(readText(join(opts.hostRoot, 'proc/uptime'))?.trim().split(/\s+/)[0]);
      const uptimeSeconds = Number.isFinite(uptimeRaw) ? Math.floor(uptimeRaw) : 0;

      // Read host PID 1 net/dev so we see host physical NICs even inside a Docker bridge container.
      const netText =
        readText(join(opts.hostRoot, 'proc/1/net/dev')) ??
        readText(join(opts.hostRoot, 'proc/net/dev'));
      const curNet = parseNetDev(netText);
      let rxBps = 0;
      let txBps = 0;
      if (curNet && prevNet && now > prevNet.at) {
        const dt = (now - prevNet.at) / 1000;
        rxBps = Math.max(0, (curNet.rx - prevNet.rx) / dt);
        txBps = Math.max(0, (curNet.tx - prevNet.tx) / dt);
      }
      if (curNet) prevNet = { at: now, rx: curNet.rx, tx: curNet.tx };

      const rawDiskIo = parseDiskStats(readText(join(opts.hostRoot, 'proc/diskstats')));
      const diskio: ServerSnapshot['diskio'] = {};
      for (const [name, c] of Object.entries(rawDiskIo)) {
        diskio[name] = diskRates(ioHist, name, { readGauge: c.readBytes, writeGauge: c.writeBytes, readBps: 0, writeBps: 0 }, now);
      }

      const fs = readHostFs(opts.hostRoot) ?? [];
      const { cpuTemp, diskTemps, fans } = readSensors(opts.hostSys);
      const gpus = readAmdGpus(opts.hostSys);
      const hostBase = loadStaticHost();
      const ipHint = lanHostHint && /^\d{1,3}(\.\d{1,3}){3}$/.test(lanHostHint.trim()) ? lanHostHint.trim() : null;
      const ip =
        ipHint ??
        parseHostIpFromFibTrie(
          readText(join(opts.hostRoot, 'proc/1/net/fib_trie')) ??
            readText(join(opts.hostRoot, 'proc/net/fib_trie')),
        );

      return {
        available: true,
        at: now,
        source: 'host',
        snapshot: {
          host: { ...hostBase, ip },
          cpu: {
            percent: totalPct,
            cores: curCpu.cores.length || 1,
            load,
            perCore,
          },
          gpus,
          fans,
          mem,
          swap,
          uptimeSeconds,
          net: { rxBps, txBps },
          temps: { cpu: cpuTemp, disks: diskTemps },
          fs,
          diskio,
          processes,
          smartRaw: null,
          raidRaw: null,
        },
      };
    },
  };
}
