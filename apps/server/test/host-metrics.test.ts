import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHostMetricsReader, isHostMetricsAvailable } from '../src/server/glances/host-metrics.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function write(root: string, rel: string, content: string) {
  const full = join(root, rel);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

describe('Direct Linux host metrics reader', () => {
  it('reads CPU deltas, RAM/swap, load, uptime, host PID 1 net/dev, diskstats, hwmon temps & fans', () => {
    const base = mkdtempSync(join(tmpdir(), 'vigiarr-host-'));
    temps.push(base);
    const hostRoot = join(base, 'root');
    const hostSys = join(base, 'sys');

    write(hostRoot, 'etc/hostname', 'servidor\n');
    write(hostRoot, 'etc/os-release', 'NAME="Ubuntu"\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\n');
    write(hostRoot, 'proc/sys/kernel/osrelease', '6.8.0-49-generic\n');
    write(hostRoot, 'proc/cpuinfo', 'processor\t: 0\nmodel name\t: Intel(R) Core(TM) i3-8100 CPU @ 3.60GHz\n');
    write(hostRoot, 'proc/loadavg', '0.42 0.35 0.28 1/312 4123\n');
    write(hostRoot, 'proc/uptime', '864000.55 123456.00\n');
    write(
      hostRoot,
      'proc/meminfo',
      [
        'MemTotal:       16384000 kB',
        'MemFree:         2000000 kB',
        'MemAvailable:    8192000 kB',
        'SwapTotal:       2097152 kB',
        'SwapFree:        1048576 kB',
      ].join('\n'),
    );
    write(
      hostRoot,
      'proc/1/net/fib_trie',
      ['  |-- 10.0.0.20', '     /32 host LOCAL', '  |-- 127.0.0.1', '     /32 host LOCAL'].join('\n'),
    );

    // Sample 1
    write(
      hostRoot,
      'proc/stat',
      [
        'cpu  1000 0 500 8500 0 0 0 0',
        'cpu0 500 0 250 4250 0 0 0 0',
        'cpu1 500 0 250 4250 0 0 0 0',
      ].join('\n'),
    );
    write(
      hostRoot,
      'proc/1/net/dev',
      [
        'Inter-|   Receive |  Transmit',
        ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets',
        '    lo: 999999 0 0 0 0 0 0 0 999999 0',
        '  eth0: 1000000 0 0 0 0 0 0 0 500000 0',
      ].join('\n'),
    );
    write(
      hostRoot,
      'proc/diskstats',
      [
        '   8       0 sda 10 0 2000 0 5 0 1000 0 0 0 0',
        '   8       1 sda1 10 0 2000 0 5 0 1000 0 0 0 0',
      ].join('\n'),
    );

    // hwmon sensors
    write(hostSys, 'class/hwmon/hwmon0/name', 'coretemp\n');
    write(hostSys, 'class/hwmon/hwmon0/temp1_label', 'Package id 0\n');
    write(hostSys, 'class/hwmon/hwmon0/temp1_input', '46000\n');
    write(hostSys, 'class/hwmon/hwmon1/name', 'nct6775\n');
    write(hostSys, 'class/hwmon/hwmon1/fan1_label', 'CPU Fan\n');
    write(hostSys, 'class/hwmon/hwmon1/fan1_input', '1150\n');

    // Host processes (/proc/<pid>/stat): utime=field14, stime=field15, rss=field24 (pages)
    const procStat = (pid: number, name: string, utime: number, stime: number, rssPages: number) =>
      `${pid} (${name}) S 1 1 1 0 -1 4194304 0 0 0 0 ${utime} ${stime} 0 0 20 0 1 0 100 0 ${rssPages} 0\n`;
    write(hostRoot, 'proc/101/stat', procStat(101, 'jellyfin', 100, 50, 409600)); // ~1.6 GB RAM (10% of 16 GB)
    write(hostRoot, 'proc/202/stat', procStat(202, 'node (vigiarr)', 20, 10, 204800)); // ~800 MB RAM (5% of 16 GB)
    write(hostRoot, 'proc/2/stat', procStat(2, 'kworker/0:1', 5, 5, 0)); // idle kernel thread (0 RSS)

    expect(isHostMetricsAvailable(hostRoot)).toBe(true);
    const reader = createHostMetricsReader({ hostRoot, hostSys });
    const r1 = reader.read(10_000);
    expect(r1.available).toBe(true);
    if (!r1.available) return;
    expect(r1.snapshot.host).toEqual({
      hostname: 'servidor',
      os: 'Ubuntu 24.04.1 LTS',
      kernel: '6.8.0-49-generic',
      cpuModel: 'Intel(R) Core(TM) i3-8100 CPU @ 3.60GHz',
      ip: '10.0.0.20',
    });
    expect(r1.snapshot.mem.percent).toBe(50);
    expect(r1.snapshot.swap.percent).toBe(50);
    expect(r1.snapshot.uptimeSeconds).toBe(864000);
    expect(r1.snapshot.temps.cpu).toBe(46);
    expect(r1.snapshot.fans).toEqual([{ label: 'CPU Fan', rpm: 1150 }]);

    // Sample 2 (10 seconds later): +25% CPU busy, +100KB/s rx, +50KB/s tx, +2MB read on sda
    write(
      hostRoot,
      'proc/stat',
      [
        'cpu  1200 0 550 9250 0 0 0 0',
        'cpu0 600 0 300 4600 0 0 0 0',
        'cpu1 600 0 250 4650 0 0 0 0',
      ].join('\n'),
    );
    write(
      hostRoot,
      'proc/1/net/dev',
      [
        'Inter-|   Receive |  Transmit',
        ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets',
        '    lo: 9999999 0 0 0 0 0 0 0 9999999 0',
        '  eth0: 2000000 0 0 0 0 0 0 0 1000000 0',
      ].join('\n'),
    );
    write(
      hostRoot,
      'proc/diskstats',
      '   8       0 sda 20 0 6096 0 10 0 3048 0 0 0 0\n',
    );
    // Process ticks delta over dtTotal = 1000 ticks: jellyfin +200 ticks (20%), node +50 ticks (5%)
    write(hostRoot, 'proc/101/stat', procStat(101, 'jellyfin', 260, 90, 409600));
    write(hostRoot, 'proc/202/stat', procStat(202, 'node (vigiarr)', 60, 20, 204800));
    write(hostRoot, 'proc/2/stat', procStat(2, 'kworker/0:1', 5, 5, 0));

    const r2 = reader.read(20_000);
    expect(r2.available).toBe(true);
    if (!r2.available) return;
    expect(r2.snapshot.cpu.percent).toBe(25);
    expect(r2.snapshot.cpu.cores).toBe(2);
    expect(r2.snapshot.cpu.perCore).toEqual([30, 20]);
    expect(r2.snapshot.net).toEqual({ rxBps: 100_000, txBps: 50_000 });
    expect(r2.snapshot.diskio.sda.readBps).toBeCloseTo((4096 * 512) / 10, 0);
    expect(r2.snapshot.diskio.sda1).toBeUndefined();
    expect(r2.snapshot.processes).toEqual([
      { pid: 101, name: 'jellyfin', cpu: 20, memPercent: 10 },
      { pid: 202, name: 'node (vigiarr)', cpu: 5, memPercent: 5 },
    ]);
  });
});
