import { render, screen, within, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { ServerRoutes } from '../src/pages/server/ServerLayout';
import { DockerRoutes } from '../src/pages/docker/DockerLayout';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };
const family: PublicUser = { ...admin, id: 2, role: 'family', totpEnabled: false };
const base = { health: null, startedAt: Date.now() - 2 * 86400_000, restartCount: 0, lastExit: null, ports: [], url: null, icon: 'x.svg', isSelf: false, status: 'visible', important: false, restartPolicy: 'unless-stopped', update: 'up_to_date' };
const containers = [
  { ...base, id: 'a', name: 'sonarr', stack: 'media', service: 's', image: 'img', state: 'restarting', restartCount: 5, lastExit: { code: 137, oom: true, at: 1 } },
  { ...base, id: 'b', name: 'escondido', stack: null, service: null, image: 'img', state: 'running', status: 'hidden' },
  { ...base, id: 'c', name: 'radarr', stack: 'media', service: 'r', image: 'img', state: 'running', update: 'available' },
];

function mockFetch(over: Record<string, () => Response> = {}) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push(key);
    if (over[key]) return over[key]();
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url === '/api/server/containers' || url === '/api/server/containers?all=1') return json({ available: true, containers });
    if (url === '/api/admin/docker/usage') return json({ images: { total: 1, unusedBytes: 0 }, volumes: [], buildCacheBytes: 0, backups: [], imageList: [], networks: [] });
    return new Response(null, { status: 204 });
  });
  return calls;
}
function renderAt(path: string, user: PublicUser) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><Routes><Route path="/servidor/*" element={<ServerRoutes user={user} />} /><Route path="/docker/*" element={<DockerRoutes user={user} />} /></Routes></MemoryRouter></QueryClientProvider>);
}
// Saved preferences (view, grouping, menu) cleared for each test: that way they do not depend on order.
const memStorage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() };
};
beforeEach(() => {
  vi.stubGlobal('localStorage', memStorage()); MockWS.instances = []; vi.stubGlobal('WebSocket', MockWS); resetLive(); });
afterEach(() => vi.unstubAllGlobals());

describe('final review of Plan 2 (web)', () => {
  it('I2: hidden ones are not shown; the admin can show them and restore them', async () => {
    const calls = mockFetch();
    renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'sonarr' });
    expect(screen.queryByRole('region', { name: 'escondido' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show hidden' }));
    const h = screen.getByRole('region', { name: 'escondido' });
    expect(within(h).queryByRole('button', { name: 'Show' })).toBeNull();
    await userEvent.click(within(h).getByRole('button', { name: 'More actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Show' }));
    await waitFor(() => expect(calls).toContain('PATCH /api/admin/docker/containers/escondido/meta'));
  });
  it('I2: family does not have “Show hidden”', async () => {
    mockFetch();
    renderAt('/docker/contenedores', family);
    await screen.findByRole('region', { name: 'sonarr' });
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    expect(screen.queryByRole('checkbox', { name: 'Show hidden' })).toBeNull();
  });
  it('I5: restarts, last exit and new version visible to everyone', async () => {
    mockFetch();
    renderAt('/docker/contenedores', family);
    const s = await screen.findByRole('region', { name: 'sonarr' });
    expect(within(s).getByTitle('5 restarts')).toBeInTheDocument();
    expect(within(s).getByText(/code 137 · out of memory/)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'radarr' })).getByRole('img', { name: 'New version available' })).toBeInTheDocument();
  });
  it('I6: a failure when restarting the stack is shown', async () => {
    mockFetch({ 'POST /api/server/stacks/media/restart': () => new Response(JSON.stringify({ error: 'busy' }), { status: 409 }) });
    renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'sonarr' });
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Group by stack' }));
    await userEvent.click(screen.getByRole('button', { name: 'Restart stack' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: /Restart all containers in the stack/ })).getByRole('button', { name: 'Restart' }));
    expect(await screen.findByText('Another operation is in progress')).toBeInTheDocument();
  });
  it('I6: card of a container that does not exist', async () => {
    mockFetch({
      'GET /api/server/containers/nada/sheet': () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }),
      'GET /api/server/containers/nada/logs?tail=300': () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }),
    });
    renderAt('/docker/contenedores/nada', family);
    expect(await screen.findByText('This container cannot be found')).toBeInTheDocument();
  });
  it('I6: if the server state does not load, it says so', async () => {
    mockFetch({ 'GET /api/server/now': () => new Response('{}', { status: 503 }) });
    renderAt('/servidor', family);
    expect(await screen.findByText(/Could not load the server status/)).toBeInTheDocument();
  });
  it('I4: live logs warn if they are cut and reconnect', async () => {
    mockFetch({
      'GET /api/server/containers/sonarr/sheet': () => new Response(JSON.stringify({ name: 'sonarr', image: 'i', restartPolicy: null, ports: [], mounts: [], networks: [], env: [] }), { status: 200 }),
      'GET /api/server/containers/sonarr/logs?tail=300': () => new Response(JSON.stringify({ lines: [] }), { status: 200 }),
    });
    renderAt('/docker/contenedores/sonarr?tab=logs', family);
    await waitFor(() => expect(MockWS.instances.some((w) => w.url.includes('/api/ws/logs/sonarr'))).toBe(true));
    const ws = MockWS.instances.find((w) => w.url.includes('/api/ws/logs/sonarr'))!;
    act(() => ws.close());
    expect(await screen.findByText(/Reconnecting/)).toBeInTheDocument();
  });
});
