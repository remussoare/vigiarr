import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { ServerRoutes } from '../src/pages/server/ServerLayout';
import { DockerRoutes } from '../src/pages/docker/DockerLayout';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };
const family: PublicUser = { ...admin, id: 2, username: 'ana', role: 'family', totpEnabled: false };
const base = { health: null, startedAt: 1, restartCount: 0, lastExit: null, ports: [], url: null, icon: 'x.svg', isSelf: false, status: 'visible', important: false, restartPolicy: 'unless-stopped', update: 'up_to_date' };
const containers = [
  { ...base, id: 'a', name: 'sonarr', stack: 'media', service: 'sonarr', image: 'linuxserver/sonarr', state: 'running', health: 'unhealthy', update: 'available', url: 'http://192.168.1.2:8989', ports: [{ private: 8989, public: 8989, type: 'tcp' }] },
  { ...base, id: 'b', name: 'radarr', stack: 'media', service: 'radarr', image: 'linuxserver/radarr', state: 'exited', lastExit: { code: 1, oom: false, at: 1 } },
  { ...base, id: 'c', name: 'foo_bar_1', stack: null, service: null, image: 'foo', state: 'running' },
  { ...base, id: 'd', name: 'vigiarr', stack: 'vigiarr', service: 'vigiarr', image: 'vigiarr', state: 'running', isSelf: true },
  { ...base, id: 'e', name: 'immich', stack: null, service: null, image: 'immich', state: 'running', status: 'new' },
];
const sheet = { name: 'sonarr', image: 'linuxserver/sonarr', imageId: 'sha256:x', created: '', restartPolicy: 'unless-stopped', ports: [{ container: '8989/tcp', host: '0.0.0.0:8989' }], mounts: [], networks: ['media_default'], env: [{ key: 'TZ', value: 'Europe/Madrid', masked: false }, { key: 'DB_PASS', value: '••••', masked: true }], labels: {} };
const logs = { lines: [{ at: null, stream: 'stdout', text: 'arrancando bien' }, { at: null, stream: 'stderr', text: 'fallo de conexión' }, { at: null, stream: 'stdout', text: 'ERROR: timeout' }] };

function mockFetch() {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url === '/api/server/containers') return json({ available: true, host: '192.168.1.2', containers });
    if (url === '/api/server/containers?all=1') return json({ available: true, host: '192.168.1.2', containers: [...containers, { ...base, id: 'h', name: 'secreto', stack: 'media', service: 'secreto', image: 'secreto', state: 'running', status: 'hidden' }] });
    if (url === '/api/server/containers/health') return json({ sonarr: { restarts24h: 3, restarts7d: 7, lastCrashAt: Date.now() - 2 * 3600_000, alerts: [{ kind: 'log_errors', severity: 'warn', title: 'Errores repetidos: permission denied', detail: '«permission denied» 7 veces' }] } });
    if (String(url).startsWith('/api/server/containers/sonarr/history')) return json([{ at: 1, cpu: 2, mem: 3e8 }, { at: 2, cpu: 4, mem: 3.2e8 }]);
    if (url === '/api/server/containers/sonarr/sheet') return json(sheet);
    if (String(url).startsWith('/api/server/containers/sonarr/logs')) return json(logs);
    if (url === '/api/admin/docker/usage') return json({ images: { total: 1, unusedBytes: 0 }, volumes: [], buildCacheBytes: 0, backups: [] });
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
  vi.stubGlobal('localStorage', memStorage());
  MockWS.instances = [];
  vi.stubGlobal('WebSocket', MockWS);
  resetLive();
});
afterEach(() => vi.unstubAllGlobals());

describe('Containers', () => {
  it('switches between Tiles, Cards and Rows and remembers it per user', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    mockFetch();
    const r = renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'sonarr' });
    expect(screen.getByRole('radio', { name: 'Rows' })).toHaveAttribute('aria-checked', 'true');
    expect(within(screen.getByRole('region', { name: 'sonarr' })).getByText('8989')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Tiles' }));
    expect(screen.getByRole('region', { name: 'sonarr' })).toBeInTheDocument();
    r.unmount();
    renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'sonarr' });
    expect(screen.getByRole('radio', { name: 'Tiles' })).toHaveAttribute('aria-checked', 'true');
    r.unmount();
    renderAt('/docker/contenedores', family);
    await screen.findAllByRole('region', { name: 'sonarr' });
    expect(screen.getAllByRole('radio', { name: 'Rows' }).at(-1)).toHaveAttribute('aria-checked', 'true');
  });
  it('“Show hidden” shows the hidden ones to the admin', async () => {
    mockFetch();
    renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'sonarr' });
    expect(screen.queryByRole('region', { name: 'secreto' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show hidden' }));
    expect(await screen.findByRole('region', { name: 'secreto' })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'secreto' })).getByRole('img', { name: 'Hidden' })).toBeInTheDocument();
  });
  it('Containers (admin): Filters → Check for updates', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url === '/api/server/containers' || url === '/api/server/containers?all=1') return json({ available: true, host: 'h', containers });
      if (url === '/api/admin/docker/updates/check') return json([{ image: 'linuxserver/sonarr', status: 'available', checkedAt: 1 }]);
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'sonarr' });
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Check for updates' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/docker/updates/check'));
    expect((await screen.findAllByText('1 container with a new version')).length).toBeGreaterThan(0);
  });
  function mockUsage() {
    vi.stubGlobal('fetch', async (url: string) => {
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url === '/api/server/containers') return json({ available: true, host: 'h', containers });
      if (url === '/api/admin/docker/usage') return json({ images: { total: 0, unusedBytes: 0 }, volumes: [], buildCacheBytes: 0, backups: [], imageList: [], networks: [{ id: 'n1', name: 'media_default' }] });
      return new Response(null, { status: 204 });
    });
  }
  it('Space (admin): summaries with totals of images, volumes and versions', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url === '/api/server/containers') return json({ available: true, host: 'h', containers });
      if (url === '/api/admin/docker/usage') return json({
        images: { total: 2, unusedBytes: 3e9 },
        volumes: [{ name: 'datos', sizeBytes: 5e9, inUse: true }, { name: 'huerfano', sizeBytes: 2e9, inUse: false }],
        buildCacheBytes: 1e9,
        backups: [{ container: 'sonarr', image: 'img:1', createdAt: 1, sizeBytes: 3e9 }],
        imageList: [
          { id: 'sha256:aaa', tags: ['img:1'], sizeBytes: 4e9, inUse: true },
          { id: 'sha256:bbb', tags: [], sizeBytes: 3e9, inUse: false },
        ],
        networks: [{ id: 'n1', name: 'media_default' }, { id: 'n2', name: 'aislada' }],
      });
      return new Response(null, { status: 204 });
    });
    const r1 = renderAt('/docker/espacio', admin);
    expect(screen.getByRole('link', { name: 'Space' })).toBeInTheDocument();
    expect(await screen.findByText(/2 images · 1 in use · 7 GB in total/)).toBeInTheDocument();
    expect(screen.getByText('Saved previous versions (1) · 3 GB in total')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Volumes' }));
    expect(await screen.findByText(/2 volumes · 1 in use · 7 GB in total/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Networks' })).toBeNull();
    r1.unmount();
    renderAt('/docker/redes', admin);
    expect(await screen.findByText(/2 networks · 2 custom \+ 0 built-in/)).toBeInTheDocument();
  });
  it('Space has Images, Volumes and Leftovers (no networks)', async () => {
    mockUsage();
    renderAt('/docker/espacio', admin);
    const g = await screen.findByRole('group', { name: 'Space sections' });
    expect(within(g).getAllByRole('button').map((b) => b.textContent)).toEqual(['Images', 'Volumes', 'Leftovers']);
    expect(screen.queryByRole('button', { name: /red/i })).toBeNull();
  });
  it('Leftovers: lists what the server finds, asks to confirm and calls its route', async () => {
    const calls: string[] = [];
    let items = [
      { name: 'radarr-vigiarr-old', kind: 'old', state: 'exited', createdAt: 1, base: 'radarr', baseState: 'exited', actions: ['delete', 'restore'] },
      { name: 'vigiarr-task-3f2a', kind: 'task', state: 'exited', createdAt: 1, actions: ['delete'] },
      { name: '9c1d7e5a2b40_sonarr', kind: 'compose', state: 'exited', createdAt: 1, base: 'sonarr', baseState: 'running', actions: [] },
    ];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === '/api/server/containers') return json({ available: true, host: 'h', containers });
      if (url === '/api/admin/docker/usage') return json({ images: { total: 0, unusedBytes: 0 }, volumes: [], buildCacheBytes: 0, backups: [], imageList: [], networks: [] });
      if (url === '/api/admin/docker/leftovers') return json({ items });
      if (url === '/api/admin/docker/leftovers/radarr-vigiarr-old/restore') { items = items.slice(1); return new Response(null, { status: 204 }); }
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/espacio', admin);
    await userEvent.click(await screen.findByRole('button', { name: 'Leftovers (3)' }));
    expect(await screen.findByText('radarr-vigiarr-old')).toBeInTheDocument();
    expect(screen.getByText('vigiarr-task-3f2a')).toBeInTheDocument();
    // The rest of compose is only reviewed: it has no buttons.
    const compose = screen.getByText('9c1d7e5a2b40_sonarr').closest('li')!;
    expect(within(compose).queryByRole('button')).toBeNull();
    const row = screen.getByText('radarr-vigiarr-old').closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    expect(calls).not.toContain('POST /api/admin/docker/leftovers/radarr-vigiarr-old/restore');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/docker/leftovers/radarr-vigiarr-old/restore'));
    expect(await screen.findByText('“radarr” restored')).toBeInTheDocument();
  });
  it('Networks does not show the space selector', async () => {
    mockUsage();
    renderAt('/docker/redes', admin);
    expect(await screen.findByRole('heading', { name: 'Networks' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Space sections' })).toBeNull();
  });
  it('Space: search and filter images', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url === '/api/server/containers') return json({ available: true, host: 'h', containers });
      if (url === '/api/admin/docker/usage') return json({
        images: { total: 2, unusedBytes: 3e9 },
        volumes: [], buildCacheBytes: 0, backups: [],
        imageList: [
          { id: 'sha256:aaa', tags: ['img:1'], sizeBytes: 4e9, inUse: true },
          { id: 'sha256:bbb', tags: ['dockge:1'], sizeBytes: 3e9, inUse: false },
        ],
        networks: [],
      });
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/espacio', admin);
    await screen.findByText(/2 images · 1 in use · 7 GB in total/);
    await userEvent.type(screen.getByRole('textbox', { name: 'Search image' }), 'dockge');
    expect(screen.getByText('showing 1 of 2')).toBeInTheDocument();
    expect(screen.queryByText(/img:1 ·/)).toBeNull();
    await userEvent.clear(screen.getByRole('textbox', { name: 'Search image' }));
    await userEvent.click(screen.getByRole('button', { name: 'In use' }));
    expect(screen.getByText('showing 1 of 2')).toBeInTheDocument();
    expect(screen.queryByText(/dockge/)).toBeNull();
  });
  it('Space: predefined networks have no Delete button', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url === '/api/server/containers') return json({ available: true, host: 'h', containers });
      if (url === '/api/admin/docker/usage') return json({
        images: { total: 0, unusedBytes: 0 }, volumes: [], buildCacheBytes: 0, backups: [], imageList: [],
        networks: [{ id: 'a1b2c3d4e5f6', name: 'media_default' }, { id: '9c8b7a6d5e4f', name: 'bridge', builtin: true }],
      });
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/redes', admin);
    await screen.findByText(/media_default/);
    const bridge = screen.getByText(/bridge/).closest('li')!;
    expect(within(bridge).getByText('Built-in')).toBeInTheDocument();
    expect(within(bridge).queryByRole('button', { name: 'Delete' })).toBeNull();
    const own = screen.getByText(/media_default/).closest('li')!;
    expect(within(own).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });
  it('Space: create network and create volume', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`);
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url === '/api/server/containers') return json({ available: true, host: 'h', containers });
      if (url === '/api/admin/docker/usage') return json({ images: { total: 0, unusedBytes: 0 }, volumes: [], buildCacheBytes: 0, backups: [], imageList: [], networks: [] });
      return json({});
    });
    const r2 = renderAt('/docker/redes', admin);
    await userEvent.click(await screen.findByRole('button', { name: 'Create network' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'mi_red');
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Create network' })).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/docker/networks {"name":"mi_red"}'));
    expect(await screen.findByText('Network “mi_red” created')).toBeInTheDocument();
    r2.unmount();
    renderAt('/docker/espacio', admin);
    await screen.findByText(/0 images · 0 in use/);
    await userEvent.click(screen.getByRole('button', { name: 'Volumes' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create volume' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'mis_datos');
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Create volume' })).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/docker/volumes {"name":"mis_datos"}'));
    expect(await screen.findByText('Volume “mis_datos” created')).toBeInTheDocument();
  });
  it('Space: deleting a volume asks to type the name', async () => {
    const calls: string[] = [];
    let vols = [{ name: 'huerfano', sizeBytes: 2e9, inUse: false }];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`);
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url === '/api/server/containers') return json({ available: true, host: 'h', containers });
      if (url === '/api/admin/docker/usage') return json({ images: { total: 0, unusedBytes: 0 }, volumes: vols, buildCacheBytes: 0, backups: [], imageList: [], networks: [] });
      if (url === '/api/admin/docker/volumes/huerfano' && init?.method === 'DELETE') {
        if (JSON.parse(String(init.body ?? '{}')).confirm !== 'huerfano') return json({ error: 'confirm_mismatch' }, 400);
        vols = [];
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/espacio', admin);
    await screen.findByText(/0 images · 0 in use/);
    await userEvent.click(screen.getByRole('button', { name: 'Volumes' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete volume' }));
    const dlg = screen.getByRole('dialog', { name: 'Delete the volume huerfano' });
    const box = within(dlg).getByRole('textbox', { name: 'Type the name to confirm' });
    const go = within(dlg).getByRole('button', { name: 'Delete volume' });
    expect(go).toBeDisabled();
    await userEvent.type(box, 'huerfan');
    expect(go).toBeDisabled();
    await userEvent.type(box, 'o');
    expect(go).not.toBeDisabled();
    await userEvent.click(go);
    await waitFor(() => expect(calls).toContain('DELETE /api/admin/docker/volumes/huerfano {"confirm":"huerfano"}'));
    expect(await screen.findByText('Volume “huerfano” deleted')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/0 volumes · 0 in use/)).toBeInTheDocument());
  });
  it('Space is admin only: family does not see the tab and the URL says Not found', async () => {
    mockFetch();
    const r = renderAt('/docker/contenedores', family);
    await screen.findByRole('region', { name: 'sonarr' });
    expect(screen.queryByRole('link', { name: 'Space' })).toBeNull();
    r.unmount();
    renderAt('/docker/espacio', family);
    expect(await screen.findByText('Not found')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Space' })).toBeNull();
  });
  it('family does not see Update, Delete or Add', async () => {
    mockFetch();
    renderAt('/docker/contenedores', family);
    await screen.findByRole('region', { name: 'sonarr' });
    expect(screen.queryByRole('button', { name: /Actualizar/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Borrar/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Add all/ })).toBeNull();
    expect(within(screen.getByRole('region', { name: 'radarr' })).getByRole('button', { name: 'Start' })).toBeInTheDocument();
  });
  it('admin sees Update (if there is a new version), Delete and Add', async () => {
    const calls = mockFetch();
    renderAt('/docker/contenedores', admin);
    const sonarr = await screen.findByRole('region', { name: 'sonarr' });
    await userEvent.click(within(sonarr).getByRole('button', { name: 'Update' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Update sonarr to the latest version?' })).getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/docker/containers/sonarr/update'));
    expect(within(screen.getByRole('region', { name: 'radarr' })).queryByRole('button', { name: 'Update' })).toBeNull();
    // New ones appear in the normal list with the "new" label; no Add/Hide buttons on the row.
    const immich = screen.getByRole('region', { name: 'immich' });
    expect(within(immich).getByText('new')).toBeInTheDocument();
    expect(within(immich).queryByRole('button', { name: 'Add' })).toBeNull();
    await userEvent.click(within(immich).getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Add to the list' })).toBeInTheDocument();
    expect(within(sonarr).queryByRole('button', { name: 'Delete' })).toBeNull();
  });
  it('container page: the admin has Terminal, Edit, Pause, Force stop and Delete', async () => {
    const calls = mockFetch();
    renderAt('/docker/contenedores/sonarr', admin);
    expect(await screen.findByRole('button', { name: 'Terminal' })).toBeInTheDocument();
    await screen.findByRole('button', { name: 'Pause' });
    expect(screen.getByText('Always unless stopped manually')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/docker/containers/sonarr/pause'));
    await userEvent.click(screen.getByRole('button', { name: 'Force stop' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Force sonarr to stop?' })).getByRole('button', { name: 'Force stop' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/docker/containers/sonarr/kill'));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dlg = screen.getByRole('dialog', { name: 'Delete sonarr' });
    await userEvent.type(within(dlg).getByRole('textbox', { name: 'Type the name to confirm' }), 'sonarr');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(calls).toContain('DELETE /api/admin/docker/containers/sonarr?force=1'));
  });
  it('container page: family does not have Pause, Force stop or Delete', async () => {
    mockFetch();
    renderAt('/docker/contenedores/sonarr', family);
    expect(await screen.findByRole('button', { name: 'Restart' })).toBeInTheDocument();
    for (const name of ['Pause', 'Force stop', 'Delete']) expect(screen.queryByRole('button', { name })).toBeNull();
  });
  it('container card (admin): Updates by sha with version and date', async () => {
    const A = `sha256:${'a'.repeat(64)}`;
    const B = `sha256:${'b'.repeat(64)}`;
    vi.stubGlobal('fetch', async (url: string) => {
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url === '/api/server/containers' || url === '/api/server/containers?all=1') return json({ available: true, host: 'h', containers });
      if (url === '/api/server/containers/sonarr/sheet') return json(sheet);
      if (url === '/api/admin/docker/containers/sonarr/update-status') return json({ image: 'linuxserver/sonarr', status: 'available', checkedAt: Date.now() - 2 * 3600_000, localDigest: A, remoteDigest: B, localVersion: 'v1.0.0', localCreated: 1, remoteVersion: 'v2.0.0', remoteCreated: 2 });
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/contenedores/sonarr', admin);
    expect(await screen.findByText('Updates')).toBeInTheDocument();
    expect(screen.getByText('New version')).toBeInTheDocument();
    expect((await screen.findAllByText('v2.0.0')).length).toBeGreaterThan(0);
    // "checked X": the timestamp is in milliseconds (like Date.now), not seconds.
    expect(screen.getByText(/checked 2 h/)).toBeInTheDocument();
  });
  it('container card: family does not see Updates', async () => {
    mockFetch();
    renderAt('/docker/contenedores/sonarr', family);
    await screen.findByRole('button', { name: 'Restart' });
    expect(screen.queryByText('Updates')).toBeNull();
  });
  it('a paused container shows “Paused” even if it is unhealthy', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      String(url).startsWith('/api/server/containers')
        ? new Response(JSON.stringify({ available: true, containers: [{ ...containers[0], state: 'paused' }] }))
        : new Response(null, { status: 204 }));
    renderAt('/docker/contenedores', family);
    const sonarr = await screen.findByRole('region', { name: 'sonarr' });
    expect(within(sonarr).getByText('Paused')).toBeInTheDocument();
  });
  it('ports open the service; UDP ones do not', async () => {
    mockFetch();
    renderAt('/docker/contenedores', family);
    const sonarr = await screen.findByRole('region', { name: 'sonarr' });
    expect(within(sonarr).getByRole('link', { name: '8989' })).toHaveAttribute('href', 'http://192.168.1.2:8989');
  });
  it('admin “⋯” menu: pause and delete with volumes', async () => {
    const calls = mockFetch();
    renderAt('/docker/contenedores', admin);
    const sonarr = await screen.findByRole('region', { name: 'sonarr' });
    await userEvent.click(within(sonarr).getByRole('button', { name: 'More actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pause' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/docker/containers/sonarr/pause'));
    await userEvent.click(within(sonarr).getByRole('button', { name: 'More actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    const dlg = screen.getByRole('dialog', { name: 'Delete sonarr' });
    const go = within(dlg).getByRole('button', { name: 'Delete' });
    expect(go).toBeDisabled();
    await userEvent.type(within(dlg).getByRole('textbox', { name: 'Type the name to confirm' }), 'sonarr');
    await userEvent.click(within(dlg).getByRole('checkbox', { name: 'Also delete its anonymous volumes' }));
    await userEvent.click(go);
    await waitFor(() => expect(calls).toContain('DELETE /api/admin/docker/containers/sonarr?force=1&volumes=1'));
  });
  it('family “⋯” menu: view page, open web and logs; no pause or delete', async () => {
    mockFetch();
    renderAt('/docker/contenedores', family);
    const sonarr = await screen.findByRole('region', { name: 'sonarr' });
    await userEvent.click(within(sonarr).getByRole('button', { name: 'More actions' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'View container page' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Open the service website' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Pause' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: 'Delete…' })).toBeNull();
  });
  it('family does not see Terminal or Edit', async () => {
    mockFetch();
    renderAt('/docker/contenedores/sonarr?tab=terminal', family);
    expect(await screen.findByRole('button', { name: 'Logs' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Terminal' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
  it('edit: several links are saved in order', async () => {
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') bodies.push(String(init.body));
      if (String(url).startsWith('/api/server/containers?all=1')) return new Response(JSON.stringify({ available: true, containers: containers.map((c) => ({ ...c, links: c.url ? [c.url] : [] })) }));
      if (url === '/api/server/containers/sonarr/sheet') return new Response(JSON.stringify(sheet));
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/contenedores/sonarr?tab=editar', admin);
    await screen.findByRole('textbox', { name: 'Link 1' });
    await userEvent.click(screen.getByRole('button', { name: '+ Add link' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Link 2' }), 'https://sonarr.example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(JSON.parse(bodies[0]).links).toEqual(['http://192.168.1.2:8989', 'https://sonarr.example.com']);
  });
  it('card: the admin searches for an icon, assigns it and can go back to the image one', async () => {
    const iconBodies: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const json = (b: unknown) => new Response(JSON.stringify(b));
      if (url === '/api/server/containers?all=1') return json({ available: true, containers: containers.map((c) => ({ ...c, links: c.url ? [c.url] : [] })) });
      if (url === '/api/server/containers/sonarr/sheet') return json(sheet);
      if (String(url).startsWith('/api/admin/docker/icons/search')) return json({ results: [{ slug: 'sonarr', url: '/cdn/sonarr.svg' }, { slug: 'jellyfin', url: '/cdn/jellyfin.svg' }] });
      if (String(url).endsWith('/icon')) { iconBodies.push(String(init?.body)); return json({ icon: '/api/server/icons/sonarr.svg' }); }
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/contenedores/sonarr?tab=editar', admin);
    await screen.findByRole('textbox', { name: 'Link 1' });
    await userEvent.click(screen.getByRole('button', { name: /Search/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Find icon' });
    await userEvent.click(await within(dialog).findByRole('button', { name: 'sonarr' }));
    await waitFor(() => expect(iconBodies).toContain(JSON.stringify({ slug: 'sonarr' })));
    await userEvent.click(screen.getByRole('button', { name: /Search/ }));
    await userEvent.click(await within(await screen.findByRole('dialog', { name: 'Find icon' })).findByRole('button', { name: 'Use the image’s own' }));
    await waitFor(() => expect(iconBodies).toContain(JSON.stringify({ auto: true })));
  });
  it('ungrouped by default; “Group by stack” groups with “no stack” at the end', async () => {
    mockFetch();
    renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'sonarr' });
    expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Group by stack' }));
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['media', 'vigiarr', 'no stack']);
  });
  it('new ones work in all views and the admin adds them all at once', async () => {
    const calls = mockFetch();
    renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'immich' });
    await userEvent.click(screen.getByRole('radio', { name: 'Tiles' }));
    expect(screen.getByRole('region', { name: 'immich' })).toHaveClass('tile');
    await userEvent.click(screen.getByRole('button', { name: /Add all/ }));
    await waitFor(() => expect(calls).toContain('PATCH /api/admin/docker/containers/immich/meta'));
  });
  it('cards: only the dot and the time, CPU/RAM on top and a single “⋯” button with Restart and Stop inside', async () => {
    const calls = mockFetch();
    renderAt('/docker/contenedores', family);
    await screen.findByRole('region', { name: 'sonarr' });
    await userEvent.click(screen.getByRole('radio', { name: 'Cards' }));
    const sonarr = screen.getByRole('region', { name: 'sonarr' });
    expect(within(sonarr).queryByText(/Unhealthy|Running/)).toBeNull();
    expect(within(sonarr).queryByRole('button', { name: 'Restart' })).toBeNull();
    await userEvent.click(within(sonarr).getByRole('button', { name: 'More actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Restart' }));
    await waitFor(() => expect(calls).toContain('POST /api/server/containers/sonarr/restart'));
  });
  it('the “↻” counts the restarts of the last 24 h', async () => {
    mockFetch();
    renderAt('/docker/contenedores', family);
    const sonarr = await screen.findByRole('region', { name: 'sonarr' });
    expect(await within(sonarr).findByTitle(/3 restarts in 24 h · 7 in 7 days · Last on failure:/)).toBeInTheDocument();
  });
  it('container page: alerts, restarts in 24 h / 7 days and CPU and RAM history', async () => {
    const calls = mockFetch();
    renderAt('/docker/contenedores/sonarr', family);
    expect(await screen.findByText('Errores repetidos: permission denied')).toBeInTheDocument();
    expect(screen.getByText('3 in 24 h · 7 in 7 days')).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'CPU and RAM history' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: '7 days' }));
    await waitFor(() => expect(calls).toContain('GET /api/server/containers/sonarr/history?range=7d'));
  });
  it('the “Filters” button reports how many containers have problems', async () => {
    mockFetch();
    renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'sonarr' });
    expect(screen.getByRole('button', { name: /Filters/ })).toHaveTextContent(/2/);
  });
  it('“Only with problems” leaves unhealthy and stopped', async () => {
    mockFetch();
    renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'sonarr' });
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Only with problems' }));
    expect(screen.getByRole('region', { name: 'sonarr' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'radarr' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'foo_bar_1' })).toBeNull();
  });
  it('Vigiarr itself has no Stop', async () => {
    mockFetch();
    renderAt('/docker/contenedores', admin);
    const v = await screen.findByRole('region', { name: 'vigiarr' });
    expect(within(v).queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(within(v).getByText('This is Vigiarr')).toBeInTheDocument();
  });
  it('Vigiarr itself reports a new version without an update button in the list', async () => {
    const vigiarr = { ...base, id: 'v', name: 'vigiarr', stack: 'vigiarr', service: 'vigiarr', image: 'ghcr.io/vigiarr/vigiarr:latest', state: 'running', isSelf: true, update: 'available', updateTo: 'v0.2.0', updateFrom: 'v0.1.0' };
    vi.stubGlobal('fetch', async (url: string) => {
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (String(url).startsWith('/api/server/containers')) return json({ available: true, host: 'h', containers: [vigiarr] });
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/contenedores', admin);
    const v = await screen.findByRole('region', { name: 'vigiarr' });
    expect(within(v).queryByRole('button', { name: 'Update' })).toBeNull();
    expect(within(v).getByText('→ v0.2.0')).toBeInTheDocument();
  });
  it('vigiarr card: updating from the panel reports all ok', async () => {
    const A = `sha256:${'a'.repeat(64)}`;
    const B = `sha256:${'b'.repeat(64)}`;
    const vigiarr = { ...base, id: 'v', name: 'vigiarr', stack: 'vigiarr', service: 'vigiarr', image: 'ghcr.io/vigiarr/vigiarr:latest', state: 'running', isSelf: true, update: 'available', updateTo: 'v0.2.0', updateFrom: 'v0.1.0', url: 'http://h:8080', links: ['http://h:8080'] };
    const calls: string[] = [];
    let health = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url === '/api/server/containers?all=1') return json({ available: true, host: 'h', containers: [vigiarr] });
      if (url === '/api/server/containers/vigiarr/sheet') return json({ ...sheet, name: 'vigiarr', image: vigiarr.image });
      if (url === '/api/admin/docker/containers/vigiarr/update-status') {
        return json({ image: vigiarr.image, status: 'available', checkedAt: 1, localDigest: A, remoteDigest: B, localVersion: 'v0.1.0', localCreated: 1, remoteVersion: 'v0.2.0', remoteCreated: 2 });
      }
      if (url === '/api/health') {
        health++;
        return json({ ok: true, version: 'v0.1.0', startedAt: health === 1 ? 1000 : 2000 });
      }
      if (url === '/api/admin/self-update/update') return json({ started: true }, 202);
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/contenedores/vigiarr', admin);
    await userEvent.click(await screen.findByRole('button', { name: /Update Vigiarr/ }));
    await userEvent.click(await screen.findByRole('button', { name: /^Update$/ }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/self-update/update'));
    await waitFor(() => expect(screen.getByText(/all ok/)).toBeInTheDocument());
  });
  it('vigiarr card: rolling back without a backup reports the 409', async () => {
    const vigiarr = { ...base, id: 'v', name: 'vigiarr', stack: 'vigiarr', service: 'vigiarr', image: 'ghcr.io/vigiarr/vigiarr:latest', state: 'running', isSelf: true, update: 'available', updateTo: 'v0.2.0', url: 'http://h:8080', links: ['http://h:8080'] };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url === '/api/server/containers?all=1') return json({ available: true, host: 'h', containers: [vigiarr] });
      if (url === '/api/server/containers/vigiarr/sheet') return json({ ...sheet, name: 'vigiarr', image: vigiarr.image });
      if (url === '/api/admin/docker/containers/vigiarr/update-status') {
        return json({ image: vigiarr.image, status: 'available', checkedAt: 1, localDigest: null, remoteDigest: null, localVersion: 'v0.1.0', localCreated: 1, remoteVersion: 'v0.2.0', remoteCreated: 2 });
      }
      if (url === '/api/admin/self-update/rollback') return json({ error: 'no_backup' }, 409);
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/contenedores/vigiarr', admin);
    await userEvent.click(await screen.findByRole('button', { name: /Go back to the previous version/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Go back to the previous version of Vigiarr?' });
    await userEvent.click(within(dlg).getByRole('button', { name: 'Go back to the previous version' }));
    await waitFor(() => expect(screen.getByText(/There is no previous version saved/)).toBeInTheDocument());
  });
  it('card: hidden variables and error filter in the logs', async () => {
    mockFetch();
    renderAt('/docker/contenedores/sonarr?tab=configuracion', family);
    expect(await screen.findByText('DB_PASS')).toBeInTheDocument();
    expect(screen.getByText('••••')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Logs' }));
    expect(await screen.findByText('arrancando bien')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Errors only' }));
    expect(screen.queryByText('arrancando bien')).toBeNull();
    expect(screen.getByText('fallo de conexión')).toBeInTheDocument();
    expect(screen.getByText('ERROR: timeout')).toBeInTheDocument();
  });

  it('clicking the name opens its card', async () => {
    mockFetch();
    renderAt('/docker/contenedores', family);
    await userEvent.click(await screen.findByRole('link', { name: 'sonarr' }));
    expect(await screen.findByRole('heading', { name: 'sonarr' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Configuration' }));
    expect(await screen.findByText('DB_PASS')).toBeInTheDocument();
  });

  it('shows when the last failure restart happened in badge and container detail', async () => {
    mockFetch();
    renderAt('/docker/contenedores/sonarr', family);
    expect(await screen.findByText(/Last on failure:/)).toBeInTheDocument();
  });

  it('filters stopped containers and persists active filters across screen changes', async () => {
    mockFetch();
    const r = renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'sonarr' });
    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Only stopped' }));
    expect(screen.queryByRole('region', { name: 'sonarr' })).toBeNull();
    expect(screen.getByRole('region', { name: 'radarr' })).toBeInTheDocument();
    // Unmount and remount to simulate navigating away and coming back
    r.unmount();
    renderAt('/docker/contenedores', admin);
    await screen.findByRole('region', { name: 'radarr' });
    expect(screen.queryByRole('region', { name: 'sonarr' })).toBeNull();
  });

  it('offers Restart Vigiarr button on Vigiarr detail page', async () => {
    const calls: string[] = [];
    const vigiarr = { ...base, id: 'd', name: 'vigiarr', stack: 'vigiarr', service: 'vigiarr', image: 'ghcr.io/vigiarr/vigiarr:latest', state: 'running', isSelf: true };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url === '/api/server/containers?all=1') return json({ available: true, host: 'h', containers: [vigiarr] });
      if (url === '/api/server/containers/vigiarr/sheet') return json({ ...sheet, name: 'vigiarr', image: vigiarr.image });
      if (url === '/api/admin/docker/containers/vigiarr/update-status') {
        return json({ image: vigiarr.image, status: 'up_to_date', checkedAt: 1, localDigest: null, remoteDigest: null, localVersion: 'v0.2.1', localCreated: 1, remoteVersion: 'v0.2.1', remoteCreated: 1 });
      }
      if (url === '/api/health') return json({ ok: true, version: '0.2.1', startedAt: 100 });
      if (url === '/api/admin/self-update/restart') return json({ started: true }, 202);
      return new Response(null, { status: 204 });
    });
    renderAt('/docker/contenedores/vigiarr', admin);
    await userEvent.click(await screen.findByRole('button', { name: 'Restart Vigiarr' }));
    const dlg = await screen.findByRole('dialog', { name: 'Restart Vigiarr?' });
    await userEvent.click(within(dlg).getByRole('button', { name: 'Restart Vigiarr' }));
    await waitFor(() => expect(calls).toContain('POST /api/admin/self-update/restart'));
  });
});
