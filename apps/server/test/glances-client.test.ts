import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getGlancesSnapshot } from '../src/server/glances/client.js';

const FIX = join(import.meta.dirname, 'fixtures/glances');
function glancesFetch(missing: string[] = []) {
  return (async (url: string) => {
    const plugin = String(url).split('/api/4/')[1];
    if (missing.includes(plugin)) return new Response('{"detail":"Unknown plugin"}', { status: 404 });
    return new Response(readFileSync(join(FIX, `${plugin}.json`)), { status: 200 });
  }) as unknown as typeof fetch;
}

describe('Glances client', () => {
  it('builds the snapshot from the Glances data', async () => {
    const r = await getGlancesSnapshot('http://g:61208/', glancesFetch());
    expect(r.available).toBe(true);
    if (!r.available) return;
    const s = r.snapshot;
    expect(s.cpu).toEqual({ percent: 23.4, cores: 8, load: [1.2, 0.9, 0.8], perCore: [31, 12, 58, 9] });
    expect(s.host).toEqual({ hostname: 'nas', os: 'Ubuntu 24.04.1 LTS', kernel: '6.8.0-45-generic', cpuModel: '12th Gen Intel(R) Core(TM) i5-12400', ip: '192.168.1.2' });
    expect(s.gpus).toEqual([{ name: 'Intel UHD Graphics 730', percent: 12, memPercent: 14, tempC: 52 }]);
    expect(s.fans).toEqual([{ label: 'fan1', rpm: 900 }, { label: 'cpu_fan', rpm: 1180 }, { label: 'chassis_fan', rpm: 820 }]);
    expect(s.mem.percent).toBe(61.2);
    expect(s.swap.percent).toBe(0);
    expect(s.uptimeSeconds).toBe(12 * 86400 + 3 * 3600 + 4 * 60 + 5);
    expect(s.net).toEqual({ rxBps: 34_000_000, txBps: 2_000_000 }); // without lo, docker0 or veth
    expect(s.temps.cpu).toBe(48);
    expect(s.temps.disks).toEqual({ sda: 34, sdb: 36 });
    // The same device mounted in several folders (bind mounts) counts only once, with its shortest mount.
    expect(s.fs.map((f) => f.mount)).toEqual(['/', '/mnt/datos']);
    expect(s.diskio.sda).toEqual({ readBps: 1048576, writeBps: 524288 });
    expect(s.diskio.nvme0n1).toEqual({ readBps: 2000, writeBps: 4000 });
    expect(s.diskio.loop0).toBeUndefined();
    // Only whole disks and RAID: no partitions.
    expect(Object.keys(s.diskio).sort()).toEqual(['md0', 'nvme0n1', 'sda', 'sdb']);
    expect(s.processes).toHaveLength(10);
    expect(s.processes[0]).toEqual({ pid: 1, name: 'jellyfin', cpu: 55.5, memPercent: 4 });
    expect(s.smartRaw).not.toBeNull();
    expect(s.raidRaw).not.toBeNull();
  });

  it('without the optional plugins (system, ip, gpu, percpu…) the fields stay empty', async () => {
    const r = await getGlancesSnapshot('http://g:61208', glancesFetch(['system', 'ip', 'quicklook', 'percpu', 'gpu']));
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.snapshot.host).toEqual({ hostname: null, os: null, kernel: null, cpuModel: null, ip: null });
    expect(r.snapshot.cpu.perCore).toEqual([]);
    expect(r.snapshot.gpus).toEqual([]);
  });
  it('a missing plugin does not break the rest', async () => {
    const r = await getGlancesSnapshot('http://g:61208', glancesFetch(['smart', 'raid']));
    expect(r.available).toBe(true);
    if (r.available) {
      expect(r.snapshot.smartRaw).toBeNull();
      expect(r.snapshot.cpu.percent).toBe(23.4);
    }
  });

  it('if Glances does not respond → available:false with the reason', async () => {
    const down = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as unknown as typeof fetch;
    expect(await getGlancesSnapshot('http://g:61208', down)).toEqual({ available: false, reason: 'ECONNREFUSED' });
  });
});

describe('read/write: last-minute average with the Glances counters', () => {
  it('computes the speed between samples with read_bytes_gauge and forgets what is more than a minute old', async () => {
    const { diskRates } = await import('../src/server/glances/client.js');
    const hist = new Map();
    // First sample: nothing to compare against yet → uses the Glances speed.
    expect(diskRates(hist, 'sda', { readGauge: 1_000_000, writeGauge: 0, readBps: 5, writeBps: 0 }, 0)).toEqual({ readBps: 5, writeBps: 0 });
    // 30 s later it has read 30 MB more: 1 MB/s on average, even if Glances says 0 at that instant.
    expect(diskRates(hist, 'sda', { readGauge: 31_000_000, writeGauge: 3_000_000, readBps: 0, writeBps: 0 }, 30_000)).toEqual({ readBps: 1_000_000, writeBps: 100_000 });
    // At 100 s, the 0 s sample no longer counts: it is compared with the 30 s one.
    expect(diskRates(hist, 'sda', { readGauge: 31_000_000, writeGauge: 3_000_000, readBps: 0, writeBps: 0 }, 100_000)).toEqual({ readBps: 0, writeBps: 0 });
  });
  it('without counters (old Glances) it uses the speed Glances gives', async () => {
    const { diskRates } = await import('../src/server/glances/client.js');
    expect(diskRates(new Map(), 'sda', { readGauge: null, writeGauge: null, readBps: 7, writeBps: 9 }, 0)).toEqual({ readBps: 7, writeBps: 9 });
  });
  it('per-minute average with the cumulative read_bytes/write_bytes counters (without _gauge or _rate_per_sec)', async () => {
    vi.useFakeTimers();
    try {
      let llamada = 0;
      const fakeFetch = (async (url: string) => {
        const plugin = String(url).split('/api/4/')[1];
        if (plugin === 'diskio') {
          llamada++;
          // Cumulative counter: +30 MB read / +3 MB write between calls, without _gauge or _rate_per_sec.
          const read = llamada === 1 ? 1_000_000_000 : 1_030_000_000;
          const write = llamada === 1 ? 100_000_000 : 103_000_000;
          return new Response(JSON.stringify([{ disk_name: 'sda', read_bytes: read, write_bytes: write, time_since_update: 30 }]), { status: 200 });
        }
        const vacio: Record<string, unknown> = { cpu: {}, load: {}, mem: {}, memswap: {}, sensors: [], fs: [], network: [], processlist: [], raid: [], smart: [], system: {}, quicklook: {}, percpu: [], gpu: [], ip: {}, uptime: '0:00:00' };
        return new Response(JSON.stringify(vacio[plugin] ?? null), { status: 200 });
      }) as unknown as typeof fetch;
      vi.setSystemTime(0);
      await getGlancesSnapshot('http://g-acumulado:61208', fakeFetch);
      vi.setSystemTime(30_000);
      const r2 = await getGlancesSnapshot('http://g-acumulado:61208', fakeFetch);
      expect(r2.available).toBe(true);
      if (!r2.available) return;
      expect(r2.snapshot.diskio.sda).toEqual({ readBps: 1_000_000, writeBps: 100_000 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Glances v5 (/api/5) compatibility', () => {
  it('auto-detects /api/5 when /api/4 returns 404 and parses v5 payloads', async () => {
    const v5Data: Record<string, unknown> = {
      cpu: { total: 22.5, cpucount: 4 },
      load: { min1: 0.5, min5: 0.4, min15: 0.3 },
      mem: { total: 16_000_000_000, used: 6_400_000_000, percent: 40 },
      memswap: { percent: 5 },
      uptime: { uptime: '3 days, 14:22:10', seconds: 310_930 },
      sensors: [
        { label: 'Core 0', value: 44, unit: 'C', type: 'temperature' },
        { label: 'Core 1', value: 49, unit: 'C', type: 'temperature' },
        { label: 'FAN 1', value: 1200, unit: 'RPM', type: 'fan' },
      ],
      fs: [],
      diskio: [],
      network: [{ interface_name: 'eth0', address: '10.0.0.20', rx: 2048, tx: 1024 }],
      processlist: [],
      raid: [],
      smart: [],
      system: { hostname: 'servidor', linux_distro: 'Ubuntu 24.04', os_version: '6.8.0' },
      quicklook: { cpu_name: 'Intel i3-8100' },
      percpu: [{ cpu_number: 0, total: 20 }, { cpu_number: 1, total: 25 }],
      gpu: [],
      ip: {},
    };
    const fakeFetch = (async (url: string) => {
      if (String(url).includes('/api/4/')) return new Response('Not Found', { status: 404 });
      const plugin = String(url).split('/api/5/')[1];
      return new Response(JSON.stringify(v5Data[plugin] ?? null), { status: 200 });
    }) as unknown as typeof fetch;

    const r = await getGlancesSnapshot('http://g-v5:61208', fakeFetch);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.snapshot.cpu.percent).toBe(22.5);
    expect(r.snapshot.cpu.cores).toBe(4);
    expect(r.snapshot.uptimeSeconds).toBe(310_930);
    expect(r.snapshot.temps.cpu).toBe(49);
    expect(r.snapshot.fans).toEqual([{ label: 'FAN 1', rpm: 1200 }]);
    expect(r.snapshot.net).toEqual({ rxBps: 2048, txBps: 1024 });
    expect(r.snapshot.host.ip).toBe('10.0.0.20');
  });
});
