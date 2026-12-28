import { render, screen, waitFor, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { ServerRoutes } from '../src/pages/server/ServerLayout';
import { DockerRoutes } from '../src/pages/docker/DockerLayout';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };
const snapshot = (cpu: number) => ({
  host: { hostname: 'nas', os: 'Ubuntu 24.04.1 LTS', kernel: '6.8.0-45-generic', cpuModel: 'Intel i5-12400', ip: '192.168.1.2' },
  gpus: [{ name: 'Intel UHD 730', percent: 12, memPercent: 14, tempC: 52 }], fans: [{ label: 'CPU', rpm: 1180 }],
  cpu: { percent: cpu, cores: 8, load: [1.2, 0.9, 0.8], perCore: [31, 12, 58, 9, 22, 77, 15, 40] }, mem: { percent: 61, usedBytes: 9.8e9, totalBytes: 16e9 }, swap: { percent: 0 }, uptimeSeconds: 1036800,
  net: { rxBps: 34e6, txBps: 2e6 }, temps: { cpu: 48, disks: { sda: 34, sdb: 36 } },
  fs: [{ mount: '/', device: 'nvme', usedBytes: 142e9, totalBytes: 476e9, percent: 30 }, { mount: '/mnt/datos', device: 'md0', usedBytes: 8.2e12, totalBytes: 10.5e12, percent: 78 }],
  diskio: { sda: { readBps: 42e6, writeBps: 8e6 }, sdb: { readBps: 41e6, writeBps: 8e6 }, sdc: { readBps: 0, writeBps: 0 }, sdd: { readBps: 0, writeBps: 0 }, sde: { readBps: 0, writeBps: 0 }, sdf: { readBps: 0, writeBps: 0 }, sdg: { readBps: 0, writeBps: 0 }, sdh: { readBps: 0, writeBps: 0 } }, processes: [{ pid: 1, name: 'jellyfin', cpu: 55.5, memPercent: 4 }], smartRaw: null, raidRaw: null,
});
const now = (over: Record<string, unknown> = {}) => ({
  at: 1, glances: { available: true, at: 1, snapshot: snapshot(23) },
  raid: [{ device: 'md0', level: 'raid1', state: 'correcto', progress: null, pattern: '[UU]', mismatchCount: 0, members: [{ name: 'sda1', ok: true }, { name: 'sdb1', ok: true }], lastCheckAt: null, lastCheckResult: null, mounts: ['/mnt/datos'] }],
  disks: [
    { device: 'sdb', model: 'WD Red', level: 'vigilar', reasons: ['8 sectores reasignados (antes 2)'], tempC: 36, powerOnHours: 21428, reallocated: 8, pending: 0, uncorrectable: 0, passed: true, mounts: [{ mount: '/mnt/datos', via: 'md0' }] },
    { device: 'nvme1n1', model: 'Samsung 990', level: 'ok', reasons: [], tempC: 44, powerOnHours: 10, reallocated: 0, pending: 0, uncorrectable: 0, passed: true, hasSmart: true, mounts: [{ mount: '/', via: null }] },
  ],
  smartAvailable: true, ...over,
});

const cbase = { health: null, startedAt: 1, restartCount: 0, lastExit: null, ports: [], url: null, links: [], icon: 'x.svg', isSelf: false, status: 'visible', important: false, restartPolicy: 'unless-stopped', update: 'up_to_date', stack: 'media', service: 's', image: 'i' };
const CONTAINERS = [
  { ...cbase, id: 'a', name: 'radarr', state: 'exited', lastExit: { code: 137, oom: true, at: 1 } },
  { ...cbase, id: 'b', name: 'sonarr', state: 'running', health: 'unhealthy', restartCount: 3 },
  { ...cbase, id: 'c', name: 'immich', state: 'restarting' },
  { ...cbase, id: 'd', name: 'jellyfin', state: 'running', update: 'available' },
];

function mockFetch(serverNow: unknown) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    calls.push(String(url));
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url === '/api/server/now') return json(serverNow);
    if (String(url).startsWith('/api/server/history')) return json([{ at: 1, values: { cpu: 10 } }, { at: 2, values: { cpu: 20 } }]);
    if (url === '/api/server/containers' || url === '/api/server/containers?all=1') return json({ available: true, containers: CONTAINERS });
    if (url === '/api/server/containers/health') return json({ jellyfin: { restarts24h: 0, restarts7d: 0, alerts: [{ kind: 'ram', severity: 'warn', title: 'RAM el doble de lo normal', detail: '1,9 GB (media de 7 días: 800 MB)' }] } });
    if (url === '/api/server/maintenance') return json({ schedule: { smartShort: 'daily', smartLong: 'weekly', raidCheck: 'off', hour: 3, weekday: 0 }, runs: [], toolsAvailable: true });
    if (url === '/api/server/growth') return json({ '/': { bytesPerMonth: 1e9, daysToFull: null }, '/mnt/datos': { bytesPerMonth: 3.1e11, daysToFull: 240 } });
    return new Response('{}', { status: 404 });
  });
  return calls;
}
function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><Routes><Route path="/servidor/*" element={<ServerRoutes user={admin} />} /><Route path="/docker/*" element={<DockerRoutes user={admin} />} /></Routes></MemoryRouter></QueryClientProvider>);
}

// Saved preferences (view, grouping, menu) cleared for each test: that way they do not depend on order.
const memStorage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() };
};
beforeEach(() => {
  vi.stubGlobal('localStorage', memStorage());
  MockWS.instances = [];
  vi.stubGlobal('WebSocket', MockWS);
  resetLive();
});
afterEach(() => vi.unstubAllGlobals());

describe('Server · Overview', () => {
  it('header with the machine, CPU per core, memory, GPU and network', async () => {
    mockFetch(now());
    renderAt('/servidor');
    expect(await screen.findByText(/nas · 192\.168\.1\.2 · Ubuntu 24\.04\.1 LTS/)).toBeInTheDocument();
    const cpu = screen.getByRole('region', { name: 'CPU' });
    expect(within(cpu).getByRole('meter', { name: 'CPU' })).toHaveAttribute('aria-valuenow', '23');
    expect(within(cpu).getAllByRole('meter', { name: /^Core/ })).toHaveLength(8);
    expect(within(cpu).queryByText(/48 °C/)).toBeNull(); // the temperature appears only under Temperatures
    expect(within(screen.getByRole('region', { name: 'Memory' })).getByRole('meter', { name: 'Memory' })).toHaveAttribute('aria-valuenow', '61');
    expect(screen.getByRole('region', { name: 'GPU' })).toHaveTextContent('Intel UHD 730');
    expect(screen.getByText('jellyfin', { selector: 'b' })).toBeInTheDocument();
  });
  it('without a GPU there is no GPU card', async () => {
    const n = now();
    (n.glances as any).snapshot.gpus = [];
    mockFetch(n);
    renderAt('/servidor');
    await screen.findByRole('region', { name: 'CPU' });
    expect(screen.queryByRole('region', { name: 'GPU' })).toBeNull();
  });
  it('the history always visible: dropdown to choose what to see and range', async () => {
    const calls = mockFetch(now());
    renderAt('/servidor');
    const h = await screen.findByRole('region', { name: 'History' });
    expect(within(h).getByRole('button', { name: /View: CPU/ })).toBeInTheDocument();
    await userEvent.click(within(h).getByRole('radio', { name: '7 days' }));
    await waitFor(() => expect(calls).toContain('/api/server/history?metric=cpu&range=7d'));
    await userEvent.click(within(h).getByRole('button', { name: /View: CPU/ }));
    await userEvent.click(screen.getByRole('option', { name: 'Memory' }));
    expect(within(h).getByRole('button', { name: /View: Memory/ })).toBeInTheDocument();
    await waitFor(() => expect(calls).toContain('/api/server/history?metric=mem&range=7d'));
  });
  it('no small charts in Memory, GPU and Network; CPU with a core bar', async () => {
    mockFetch(now());
    renderAt('/servidor');
    await screen.findByRole('region', { name: 'CPU' });
    for (const name of ['Memory', 'GPU', 'Network']) expect(within(screen.getByRole('region', { name })).queryByRole('img')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'CPU' })).getByText(/busiest: core 6 · 77 %/)).toBeInTheDocument();
  });
  it('read / write in its block: the most active ones and those with no activity', async () => {
    mockFetch(now());
    renderAt('/servidor');
    const io = await screen.findByRole('region', { name: 'Read / write' });
    expect(within(io).getByText('sda')).toBeInTheDocument();
    expect(within(io).getByText('6 disks idle: sdc, sdd, sde, sdf, sdg, sdh')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Space' })).queryByText(/Read/)).toBeNull();
  });
  it('the server overview has no containers card or its alerts (they are in Docker)', async () => {
    const calls = mockFetch(now());
    renderAt('/servidor');
    await screen.findByRole('region', { name: 'CPU' });
    expect(screen.queryByRole('region', { name: 'Containers' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Container alerts' })).toBeNull();
    expect(calls.filter((u) => u.startsWith('/api/server/containers'))).toEqual([]);
  });
  it('Docker › Containers: container alerts, the two most severe and “View all”', async () => {
    mockFetch(now());
    renderAt('/docker/contenedores');
    const av = await screen.findByRole('region', { name: 'Container alerts' });
    expect(within(av).getByText(/radarr: stopped/)).toBeInTheDocument();
    expect(within(av).getByText(/immich: restarting/)).toBeInTheDocument();
    expect(within(av).queryByText(/sonarr: unhealthy/)).toBeNull();
    await userEvent.click(within(av).getByRole('button', { name: /Show all \(4\)/ }));
    expect(within(av).getByText(/sonarr: unhealthy/)).toBeInTheDocument();
  });
  it('space with “fills up in…”, next maintenance and fans', async () => {
    mockFetch(now());
    renderAt('/servidor');
    expect(await screen.findByText(/full in ~8 months/)).toBeInTheDocument();
    expect(screen.getByText(/Short test: /)).toBeInTheDocument();
    expect(screen.getByText('1,180 rpm')).toBeInTheDocument();
  });
  it('Docker › Containers: health alerts (abnormal usage, logs) next to the state ones', async () => {
    mockFetch(now());
    renderAt('/docker/contenedores');
    const av = await screen.findByRole('region', { name: 'Container alerts' });
    await userEvent.click(within(av).getByRole('button', { name: /Show all/ }));
    expect(await within(av).findByText('jellyfin: RAM el doble de lo normal')).toBeInTheDocument();
  });
  it('Glances unavailable: a warning is shown without breaking the page', async () => {
    mockFetch(now({ glances: { available: false, reason: 'not_configured' } }));
    renderAt('/servidor');
    expect(await screen.findByText(/Glances not available/)).toBeInTheDocument();
    expect(screen.getByText(/Settings → Connections/)).toBeInTheDocument();
  });
  it('real time updates the CPU', async () => {
    mockFetch(now());
    renderAt('/servidor');
    await screen.findByRole('region', { name: 'CPU' });
    await waitFor(() => expect((MockWS.instances[0]?.sent as any[]).flatMap((m) => m.topics)).toContain('glances.now'));
    act(() => MockWS.instances[0].serverSend({ type: 'event', topic: 'glances.now', payload: { ...now(), glances: { available: true, at: 2, snapshot: snapshot(77) } } }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'CPU' })).getByRole('meter', { name: 'CPU' })).toHaveAttribute('aria-valuenow', '77'));
  });
});

describe('Server · Overview · disks', () => {
  it('disks and RAID in a list with their folder; disk temperature even if Glances does not provide it', async () => {
    mockFetch(now());
    renderAt('/servidor');
    const dr = await screen.findByRole('region', { name: 'Disks and RAID' });
    const raid = within(dr).getByText('md0 · RAID 1').closest('div.s-io')!;
    expect(raid).toHaveTextContent('datos');
    expect(raid).not.toHaveTextContent('/mnt/datos');
    const nvme = within(dr).getByText('nvme1n1').closest('div.s-io')!;
    expect(nvme).toHaveTextContent('system');
    expect(within(screen.getByRole('region', { name: 'Temperatures' })).getByText('nvme1n1')).toBeInTheDocument();
  });
  it('a known disk without activity data does not disappear: it is reported by name', async () => {
    // nvme1n1 is in `disks` but not in `snapshot.diskio`.
    mockFetch(now());
    renderAt('/servidor');
    const io = await screen.findByRole('region', { name: 'Read / write' });
    const aviso = within(io).getByText(/with no activity data/);
    expect(aviso).toHaveTextContent('nvme1n1');
  });
});

describe('Server · Disks & RAID', () => {
  it('degraded RAID and disk to watch with its reason', async () => {
    const n = now();
    (n.raid as any)[0].state = 'degradado';
    (n.raid as any)[0].pattern = '[U_]';
    mockFetch(n);
    renderAt('/servidor/discos');
    expect(await screen.findByText('Degraded')).toBeInTheDocument();
    expect(screen.getByText('[U_]')).toBeInTheDocument();
    expect(screen.getByText('Watch')).toBeInTheDocument();
    expect(screen.getByText('8 sectores reasignados (antes 2)')).toBeInTheDocument();
  });
  it('without SMART it explains how to enable it', async () => {
    mockFetch(now({ disks: [], smartAvailable: false }));
    renderAt('/servidor/discos');
    expect(await screen.findByText(/SMART not available/)).toBeInTheDocument();
  });
});
