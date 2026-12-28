import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { ServerRoutes } from '../src/pages/server/ServerLayout';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };
const family: PublicUser = { ...admin, id: 2, role: 'family', totpEnabled: false };
const now = {
  at: 1, glances: { available: false, reason: 'not_configured' },
  raid: [{ device: 'md0', level: 'raid1', state: 'correcto', progress: null, pattern: '[UU]', mismatchCount: 0, members: [], lastCheckAt: null, lastCheckResult: null }],
  disks: [
    { device: 'sda', model: 'WD', level: 'ok', reasons: [], tempC: 34, powerOnHours: 1, reallocated: 0, pending: 0, uncorrectable: 0, sizeBytes: 12e12, rotational: true, hasSmart: true },
    { device: 'nvme0n1', model: 'Samsung 980', level: 'ok', reasons: [], tempC: null, powerOnHours: null, reallocated: null, pending: null, uncorrectable: null, sizeBytes: 1e12, rotational: false, hasSmart: false },
  ],
  smartAvailable: true,
};
const maint = { schedule: { smartShort: 'daily', smartLong: 'weekly', raidCheck: 'off', hour: 3, weekday: 0 }, runs: [{ id: 1, task: 'smart_long', target: 'sda', startedAt: 1, finishedAt: 2, status: 'failed', details: null }], toolsAvailable: true };

function mockFetch() {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url === '/api/server/now') return json(now);
    if (url === '/api/server/maintenance') return json(maint);
    return json({ id: 2 }, 202);
  });
  return calls;
}
function renderAt(user: PublicUser) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/servidor/discos']}><Routes><Route path="/servidor/*" element={<ServerRoutes user={user} />} /></Routes></MemoryRouter></QueryClientProvider>);
}
// Saved preferences (view, grouping, menu) cleared for each test: that way they do not depend on order.
const memStorage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() };
};
beforeEach(() => {
  vi.stubGlobal('localStorage', memStorage()); MockWS.instances = []; vi.stubGlobal('WebSocket', MockWS); resetLive(); });
afterEach(() => vi.unstubAllGlobals());

describe('Disk maintenance', () => {
  it('shows all the physical disks, also those that do not have a SMART reading yet', async () => {
    mockFetch();
    renderAt(family);
    const nvme = await screen.findByRole('region', { name: 'Disk nvme0n1' });
    expect(within(nvme).getByText('No SMART data')).toBeInTheDocument();
    expect(within(nvme).getAllByText(/SSD/).length).toBeGreaterThan(0);
    expect(within(screen.getByRole('region', { name: 'Disk sda' })).getAllByText(/HDD/).length).toBeGreaterThan(0);
  });
  it('family sees the results but not the buttons', async () => {
    mockFetch();
    renderAt(family);
    const hist = await screen.findByRole('region', { name: 'Test history' });
    const row = within(hist).getByText('Long test').closest('div')!;
    expect(row).toHaveTextContent('sda');
    expect(row).toHaveTextContent('With errors');
    expect(screen.queryByRole('button', { name: 'Long test' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
  });
  it('admin launches a long test and checks the RAID', async () => {
    const calls = mockFetch();
    renderAt(admin);
    const disk = await screen.findByRole('region', { name: 'Disk sda' });
    await userEvent.click(within(disk).getByRole('button', { name: 'sda' }));
    await userEvent.click(within(disk).getByRole('button', { name: 'Long test' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Start the long test?' })).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/disks/sda/smart-test {"type":"long"}'));
    await userEvent.click(within(screen.getByRole('region', { name: 'RAID md0' })).getByRole('button', { name: 'Check now' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Start the RAID check?' })).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(calls.some((c) => c.startsWith('POST /api/admin/disks/raid/md0/check'))).toBe(true));
  });
  it('schedule visible and “Test all” launches the short test on each disk', async () => {
    const calls = mockFetch();
    renderAt(admin);
    const sch = await screen.findByRole('region', { name: 'Scheduled maintenance' });
    expect(sch).toHaveTextContent('every day · 3:00');
    expect(sch).toHaveTextContent('every Sunday · 3:00');
    await userEvent.click(screen.getByRole('button', { name: /Test all/ }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Run the short test on all disks?' })).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/disks/sda/smart-test {"type":"short"}'));
    await waitFor(() => expect(calls).toContain('POST /api/admin/disks/nvme0n1/smart-test {"type":"short"}'));
  });
  it('family does not have “Test all” nor the test button on each row', async () => {
    mockFetch();
    renderAt(family);
    await screen.findByRole('region', { name: 'Disk sda' });
    expect(screen.queryByRole('button', { name: /Test all/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Short test' })).toBeNull();
  });
});
