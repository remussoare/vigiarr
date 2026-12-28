import { t } from '../i18n/index.js';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeHa, type FakeHa } from '../casa/fake-ha.js';
import { FakeDocker } from './docker/fake.js';
import { setMeta } from './docker/meta.js';

/**
 * Demo mode (VIGIARR_FAKE_DOCKER=1, never in production): simulated Docker, Glances and RAID,
 * to try the panel without a server (on the Mac or in the end-to-end test).
 */
export function demoDocker(): FakeDocker {
  const compose = (p: string, s: string) => ({ 'com.docker.compose.project': p, 'com.docker.compose.service': s });
  const d = new FakeDocker([
    { id: 'aaa111aaa111', name: 'jellyfin', image: 'jellyfin/jellyfin:10.10', labels: compose('media', 'jellyfin'), ports: [{ private: 8096, public: 8096 }], env: ['TZ=Europe/Madrid', 'JELLYFIN_API_KEY=demo-secreto'], networks: ['media_default'] },
    { id: 'bbb222bbb222', name: 'sonarr', image: 'linuxserver/sonarr:latest', labels: compose('media', 'sonarr'), ports: [{ private: 8989, public: 8989 }], health: 'unhealthy', env: ['PUID=1000', 'DB_PASS=demo-secreto'] },
    { id: 'ccc333ccc333', name: 'radarr', image: 'linuxserver/radarr:latest', labels: compose('media', 'radarr'), ports: [{ private: 7878, public: 7878 }], state: 'exited', exitCode: 1 },
    { id: 'ddd444ddd444', name: 'homeassistant', image: 'ghcr.io/home-assistant/home-assistant:stable', labels: compose('casa', 'homeassistant'), ports: [{ private: 8123, public: 8123 }] },
    { id: 'eee555eee555', name: 'vigiarr', image: 'ghcr.io/vigiarr/vigiarr:latest', labels: { ...compose('vigiarr', 'vigiarr'), 'vigiarr.self': 'true' }, ports: [{ private: 8080, public: 8080 }] },
  ]);
  // Leftovers for Docker › Space › Leftovers: two "-vigiarr-old", a forgotten task and a compose leftover.
  const ago = (min: number) => Math.floor(Date.now() / 1000) - min * 60;
  d.add({ id: 'f01f01f01f01', name: 'jellyfin-vigiarr-old', image: 'jellyfin/jellyfin:10.9', state: 'exited', labels: compose('media', 'jellyfin'), createdAt: ago(60 * 26) });
  d.add({ id: 'f02f02f02f02', name: 'radarr-vigiarr-old', image: 'linuxserver/radarr:latest', state: 'exited', labels: compose('media', 'radarr'), createdAt: ago(60 * 50) });
  d.add({ id: 'f03f03f03f03', name: 'vigiarr-task-3f2a', image: 'ghcr.io/vigiarr/vigiarr:latest', state: 'exited', labels: { 'vigiarr.task': 'true' }, createdAt: ago(45) });
  d.add({ id: 'f04f04f04f04', name: '9c1d7e5a2b40_homeassistant', image: 'ghcr.io/home-assistant/home-assistant:stable', state: 'exited', labels: compose('casa', 'homeassistant'), createdAt: ago(60 * 5) });
  const base: Record<string, [number, number, number, number]> = {
    jellyfin: [6, 640e6, 9e6, 3e5],
    sonarr: [1.5, 295e6, 2e3, 1e3],
    homeassistant: [3, 820e6, 3e4, 1.2e4],
    vigiarr: [0.8, 120e6, 5e3, 8e3],
  };
  const j = (n: number) => Math.max(0, n * (0.6 + Math.random() * 0.8));
  d.statsFor = (c) => {
    const [cpu, mem, rx, tx] = base[c.name] ?? [1, 100e6, 1e3, 1e3];
    return { cpuPercent: Math.round(j(cpu) * 10) / 10, memBytes: Math.round(j(mem)), memLimit: 16e9, rxBps: Math.round(j(rx)), txBps: Math.round(j(tx)) };
  };
  d.oneShot = (spec) => ({ exitCode: 0, output: JSON.stringify({ model_name: spec.Entrypoint?.at(-1) === '/dev/nvme0n1' ? 'Samsung SSD 980 1TB' : 'WD Red Plus 12TB', smart_status: { passed: true }, temperature: { current: 34 }, power_on_time: { hours: 21430 }, ata_smart_attributes: { table: [{ id: 5, raw: { value: spec.Entrypoint?.at(-1) === '/dev/sdb' ? 8 : 0 } }] }, ata_smart_data: { self_test: { status: { value: 0 } } } }) });
  // Space: an unused image (tagged and untagged), volumes (in use and orphaned), own networks and build cache.
  d.images.set('sha256:9f2c00000000', { Id: 'sha256:9f2c00000000', RepoTags: [], RepoDigests: [], Size: 1.1e9, Created: 0 });
  d.images.set('sha256:41ab00000000', { Id: 'sha256:41ab00000000', RepoTags: ['louislam/dockge:1'], RepoDigests: [], Size: 300e6, Created: 0 });
  d.volumes.set('media_datos', { Name: 'media_datos', UsageData: { Size: 8e9, RefCount: 1 } });
  d.volumes.set('jellyfin_config', { Name: 'jellyfin_config', UsageData: { Size: 2e9, RefCount: 1 } });
  d.volumes.set('postgres_data', { Name: 'postgres_data', UsageData: { Size: 2e9, RefCount: 1 } });
  d.volumes.set('respaldo_antiguo_2024', { Name: 'respaldo_antiguo_2024', UsageData: { Size: 1.5e9, RefCount: 0 } });
  d.networks.set('media_default', { Id: 'a1b2c3d4e5f6123456789abcdef01234', Name: 'media_default' });
  d.networks.set('vigiarr-edge', { Id: 'f7e8d9c0b1a29876543210fedcba9876', Name: 'vigiarr-edge' });
  d.buildCache = 800e6;
  return d;
}

const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

/** Simulated catalog and icons from dashboard-icons (without going to the network): one-color SVG per name. */
const DEMO_ICONS = ['jellyfin', 'sonarr', 'radarr', 'homeassistant', 'vigiarr', 'nginx', 'plex', 'nextcloud', 'pihole', 'adguard-home', 'qbittorrent', 'grafana', 'portainer', 'immich', 'vaultwarden'];
export const demoIconsFetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.endsWith('/tree.json')) return ok({ svg: DEMO_ICONS.map((n) => `${n}.svg`) });
  if (url.endsWith('/metadata.json')) return ok({ sonarr: { aliases: ['Sonarr'], categories: ['media'] }, jellyfin: { aliases: ['Jellyfin'], categories: ['media'] } });
  const m = /\/svg\/([a-z0-9._-]+)\.svg$/.exec(url);
  if (m) {
    const name = m[1];
    const hue = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><rect width="64" height="64" rx="14" fill="hsl(${hue} 70% 45%)"/><text x="32" y="33" font-family="sans-serif" font-size="30" font-weight="bold" fill="#fff" text-anchor="middle" dominant-baseline="central">${name[0].toUpperCase()}</text></svg>`;
    return new Response(svg, { status: 200, headers: { 'content-type': 'image/svg+xml' } });
  }
  return new Response('{}', { status: 404 });
}) as unknown as typeof fetch;
/** Simulated Glances (answers /api/4/<plugin>). */
export const demoGlancesFetch = (async (url: string) => {
  const plugin = String(url).split('/api/4/')[1];
  const jitter = (n: number) => Math.round((n + (Math.random() - 0.5) * n * 0.4) * 10) / 10;
  switch (plugin) {
    case 'cpu': return ok({ total: jitter(23), cpucore: 8 });
    case 'load': return ok({ min1: 1.2, min5: 0.9, min15: 0.8, cpucore: 8 });
    case 'mem': return ok({ total: 16e9, used: 9.8e9, percent: 61.2 });
    case 'memswap': return ok({ percent: 0 });
    case 'uptime': return ok('12 days, 3:04:05');
    case 'sensors': return ok([{ label: 'Package id 0', value: 48, type: 'temperature_core' }, { label: 'sda', value: 34, type: 'temperature_hdd' }, { label: 'sdb', value: 36, type: 'temperature_hdd' }, { label: 'CPU', value: Math.round(jitter(1180)), unit: 'R', type: 'fan_speed' }, { label: 'Caja', value: Math.round(jitter(820)), unit: 'R', type: 'fan_speed' }]);
    case 'system': return ok({ os_name: 'Linux', hostname: 'nas', linux_distro: 'Ubuntu 24.04.1 LTS', os_version: '6.8.0-45-generic' });
    case 'quicklook': return ok({ cpu_name: '12th Gen Intel(R) Core(TM) i5-12400' });
    case 'ip': return ok({ address: '192.168.1.2' });
    case 'percpu': return ok([31, 12, 58, 9, 22, 77, 15, 40].map((v, i) => ({ cpu_number: i, total: Math.min(100, jitter(v)) })));
    case 'gpu': return ok([{ gpu_id: 'intel0', name: 'Intel UHD Graphics 730', proc: jitter(12), mem: 14, temperature: 52 }]);
    case 'fs': return ok([{ device_name: '/dev/nvme0n1p2', fs_type: 'ext4', mnt_point: '/', size: 511e9, used: 152e9, percent: 29.8 }, { device_name: '/dev/md0', fs_type: 'ext4', mnt_point: '/mnt/datos', size: 11.5e12, used: 9e12, percent: 78.1 }]);
    case 'diskio': return ok([{ disk_name: 'sda', read_bytes_rate_per_sec: 1e6, write_bytes_rate_per_sec: 5e5 }]);
    case 'network': return ok([{ interface_name: 'eth0', bytes_recv_rate_per_sec: jitter(34e6), bytes_sent_rate_per_sec: 2e6 }]);
    case 'processlist': return ok([{ pid: 1, name: 'jellyfin', cpu_percent: 55.5, memory_percent: 4 }, { pid: 2, name: 'sonarr', cpu_percent: 3.1, memory_percent: 2 }]);
    default: return new Response('{}', { status: 404 });
  }
}) as unknown as typeof fetch;

/** Simulated /proc and /sys tree with a healthy RAID 1 and three disks. */
export function demoHost(): { proc: string; sys: string } {
  const root = mkdtempSync(join(tmpdir(), 'vigiarr-demo-'));
  mkdirSync(join(root, 'proc'), { recursive: true });
  writeFileSync(join(root, 'proc/mdstat'), 'Personalities : [raid1]\nmd0 : active raid1 sdb1[1] sda1[0]\n      11718752256 blocks super 1.2 [2/2] [UU]\n\nunused devices: <none>\n');
  const disks: [string, string, number, string][] = [
    ['sda', 'WDC WD120EFBX', 23437770752, '1'],
    ['sdb', 'WDC WD120EFBX', 23437770752, '1'],
    ['nvme0n1', 'Samsung SSD 980 1TB', 1953525168, '0'],
  ];
  for (const [b, model, sectors, rot] of disks) {
    mkdirSync(join(root, 'sys/block', b, 'device'), { recursive: true });
    mkdirSync(join(root, 'sys/block', b, 'queue'), { recursive: true });
    writeFileSync(join(root, 'sys/block', b, 'device/model'), `${model}\n`);
    writeFileSync(join(root, 'sys/block', b, 'size'), `${sectors}\n`);
    writeFileSync(join(root, 'sys/block', b, 'queue/rotational'), `${rot}\n`);
  }
  mkdirSync(join(root, 'sys/block/md0/md'), { recursive: true });
  for (const [f, v] of [['sync_action', 'idle'], ['mismatch_cnt', '0'], ['degraded', '0']]) writeFileSync(join(root, 'sys/block/md0/md', f), `${v}\n`);
  return { proc: join(root, 'proc'), sys: join(root, 'sys') };
}

/** Initial demo-mode data: an image with a new version to see the notice in the list. */
export function seedDemo(db: import('../db/index.js').Db, now: number): void {
  db.$client
    .prepare("insert or replace into image_updates (image, local_digest, remote_digest, status, checked_at) values (?, 'sha256:a', 'sha256:b', 'available', ?)")
    .run('jellyfin/jellyfin:10.10', now);
  // Vigiarr itself also with a new version (to see its update card).
  db.$client
    .prepare("insert or replace into image_updates (image, local_digest, remote_digest, status, checked_at, local_version, remote_version) values (?, 'sha256:c', 'sha256:d', 'available', ?, 'v0.1.0', 'v0.2.0')")
    .run('ghcr.io/vigiarr/vigiarr:latest', now);
  // 10 days of space history to see "fills up in…".
  const ins = db.$client.prepare("insert into metrics_samples (at, res, data) values (?, '5m', ?)");
  const has = db.$client.prepare("select count(*) n from metrics_samples where res = '5m'").get() as { n: number };
  if (has.n === 0) for (let d = 10; d >= 1; d--) ins.run(now - d * 86_400_000, JSON.stringify({ cpu: 20, mem: 60, 'fs./': 29.8 - d * 0.01, 'fs./mnt/datos': 78.1 - d * 0.27 }));
  // Container health: 3 sonarr crashes today and 2 days of CPU/RAM for each one (immich with RAM spiking at the end).
  const died = db.$client.prepare("select count(*) n from system_events where type = 'container.died'").get() as { n: number };
  if (died.n === 0) {
    const ev = db.$client.prepare("insert into system_events (type, target, severity, details, at) values ('container.died', 'sonarr', 'warning', '{}', ?)");
    for (const h of [1, 4, 9]) ev.run(now - h * 3_600_000);
  }
  const cs = db.$client.prepare('select count(*) n from container_samples').get() as { n: number };
  if (cs.n === 0) {
    const put = db.$client.prepare('insert into container_samples (name, at, cpu, mem) values (?, ?, ?, ?)');
    const base: Record<string, [number, number]> = { jellyfin: [6, 640e6], sonarr: [1.5, 295e6], homeassistant: [3, 820e6], vigiarr: [0.8, 120e6] };
    for (let i = 576; i >= 1; i--) {
      const at = now - i * 5 * 60_000;
      const wave = 1 + 0.5 * Math.sin(i / 20);
      for (const [n, [cpu, mem]] of Object.entries(base)) put.run(n, at, Math.round(cpu * wave * 10) / 10, Math.round(mem * (0.9 + 0.2 * Math.sin(i / 50))));
    }
  }
  // Visible demo containers, except one hidden to see the "hidden" notice in Containers.
  for (const name of ['jellyfin', 'sonarr', 'radarr', 'vigiarr']) setMeta(db, name, { status: 'visible' }, now);
  setMeta(db, 'homeassistant', { status: 'hidden' }, now);
  // Activity center: a past update, a failed one and a scheduled test (only the first time).
  const step = (label: string, at: number, ok: boolean | null) => ({ label, at, ok });
  if ((db.$client.prepare('select count(*) n from activity_runs').get() as { n: number }).n === 0) {
    const ins = db.$client.prepare('insert into activity_runs (kind, target, status, by, started_at, finished_at, error, steps) values (?, ?, ?, ?, ?, ?, ?, ?)');
    const t0 = now - 20 * 60_000;
    ins.run('update', 'container:jellyfin', 'passed', 'admin', t0, t0 + 95_000, null, JSON.stringify([
      step(t('activity.step.pullNew'), t0, true), step(t('activity.step.backupOld'), t0 + 12_000, true),
      step(t('activity.step.stop', { name: 'jellyfin' }), t0 + 14_000, true), step(t('activity.step.renameOld'), t0 + 17_000, true),
      step(t('activity.step.createNew'), t0 + 18_000, true), step(t('activity.step.start'), t0 + 60_000, true),
      step(t('activity.step.deleteOldContainer'), t0 + 80_000, true), step(t('activity.step.checkVersion'), t0 + 90_000, true),
    ]));
    const t1 = now - 2 * 3600_000;
    ins.run('update', 'container:radarr', 'failed', 'admin', t1, t1 + 21_000, t('activity.error.nameInUse'), JSON.stringify([
      step(t('activity.step.pullNew'), t1, true), step(t('activity.step.backupOld'), t1 + 14_000, true),
      step(t('activity.step.stop', { name: 'radarr' }), t1 + 16_000, true), step(t('activity.step.renameOld'), t1 + 18_000, true),
      step(t('activity.step.createNew'), t1 + 19_000, false),
    ]));
  }
  if ((db.$client.prepare('select count(*) n from maintenance_runs').get() as { n: number }).n === 0) {
    const day = new Date(now);
    day.setHours(3, 0, 0, 0);
    if (day.getTime() > now) day.setDate(day.getDate() - 1);
    db.$client.prepare("insert into maintenance_runs (task, target, started_at, finished_at, status, details) values ('smart_short', 'sda', ?, ?, 'passed', ?)")
      .run(day.getTime(), day.getTime() + 130_000, JSON.stringify({ by: 'programado' }));
  }
}

/**
 * Simulated Home Assistant with the real data from the 10/16/2026 snapshot (apps/server/test/fixtures).
 * The demo never connects to a real Home Assistant. Every 30 s the energy sensors and the
 * street motion sensor move, to see real time.
 */
export function demoHa(): { ha: FakeHa; stop: () => void } {
  const path = process.env.VIGIARR_HA_FIXTURE ?? join(dirname(fileURLToPath(import.meta.url)), '../../test/fixtures/ha-2026-10-16.json');
  const ha = createFakeHa(JSON.parse(readFileSync(path, 'utf8')));
  const timer = setInterval(() => ha.tick(), 30_000);
  timer.unref();
  return { ha, stop: () => clearInterval(timer) };
}
