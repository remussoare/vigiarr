import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { DockerRoutes } from '../src/pages/docker/DockerLayout';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };
const family: PublicUser = { ...admin, id: 2, username: 'ana', role: 'family', totpEnabled: false };
const base = { health: null, startedAt: 1, restartCount: 0, lastExit: null, ports: [], url: null, icon: 'x.svg', isSelf: false, status: 'visible' as const, important: false, restartPolicy: 'unless-stopped', update: 'up_to_date' as const };

const containers = [
  { ...base, id: 'a', name: 'sonarr', stack: 'media', service: 'sonarr', image: 'linuxserver/sonarr', state: 'running' as const },
  { ...base, id: 'c', name: 'standalone-app', stack: null, service: null, image: 'my-app:latest', state: 'running' as const },
];

const sheetStandalone = {
  name: 'standalone-app',
  image: 'my-app:latest',
  imageId: 'sha256:111',
  created: '',
  restartPolicy: 'unless-stopped',
  ports: [],
  mounts: [],
  networks: ['bridge'],
  env: [],
  labels: {},
};

const sheetCompose = {
  name: 'sonarr',
  image: 'linuxserver/sonarr',
  imageId: 'sha256:222',
  created: '',
  restartPolicy: 'unless-stopped',
  ports: [],
  mounts: [],
  networks: ['media_default'],
  env: [],
  labels: { 'com.docker.compose.project': 'media' },
};

function renderAt(path: string, user: PublicUser) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/docker/*" element={<DockerRoutes user={user} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  MockWS.instances = [];
  vi.stubGlobal('WebSocket', MockWS);
  resetLive();
});

afterEach(() => vi.unstubAllGlobals());

describe('Inline container rename (ContainerDetail)', () => {
  it('for a standalone container: shows edit pencil, activates input on click or double click and renames successfully', async () => {
    const calls: { method: string; url: string; body?: any }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url: u, body });
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

      if (u.startsWith('/api/server/containers/standalone-app/sheet')) return json(sheetStandalone);
      if (u.startsWith('/api/server/containers/renamed-app/sheet')) return json({ ...sheetStandalone, name: 'renamed-app' });
      if (u === '/api/server/containers' || u === '/api/server/containers?all=1') {
        return json({ available: true, containers });
      }
      if (u === '/api/admin/docker/containers/standalone-app/rename' && method === 'POST') {
        return json({ ok: true, name: 'renamed-app' });
      }
      return json({}, 200);
    });

    renderAt('/docker/contenedores/standalone-app', admin);

    // Find the rename button
    const renameBtn = await screen.findByRole('button', { name: 'Rename container' }, { timeout: 3000 });
    expect(renameBtn).toBeInTheDocument();

    // On click, it turns into an input
    await userEvent.click(renameBtn);
    const input = screen.getByRole('textbox', { name: 'New container name' });
    expect(input).toBeInTheDocument();
    expect(input).toHaveValue('standalone-app');

    // Change the name and press Enter
    await userEvent.clear(input);
    await userEvent.type(input, 'renamed-app{Enter}');

    await waitFor(() => {
      const renameCall = calls.find((c) => c.url.includes('/rename'));
      expect(renameCall).toBeDefined();
      expect(renameCall?.body).toEqual({ name: 'renamed-app' });
    });
  });

  it('allows canceling with Escape without calling the API', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
      if (url.startsWith('/api/server/containers/standalone-app/sheet')) return json(sheetStandalone);
      if (url === '/api/server/containers') return json({ available: true, containers });
      return json({});
    });

    renderAt('/docker/contenedores/standalone-app', admin);

    const renameBtn = await screen.findByRole('button', { name: 'Rename container' });
    await userEvent.click(renameBtn);

    const input = screen.getByRole('textbox', { name: 'New container name' });
    await userEvent.type(input, '-modificado{Escape}');

    expect(screen.queryByRole('textbox', { name: 'New container name' })).toBeNull();
    expect(screen.getByText('standalone-app')).toBeInTheDocument();
    expect(calls.some((c) => c.includes('/rename'))).toBe(false);
  });

  it('for a Compose-managed container: shows lock and badge, shows no pencil button and is not activated by double click', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
      if (url.startsWith('/api/server/containers/sonarr/sheet')) return json(sheetCompose);
      if (url === '/api/server/containers') return json({ available: true, containers });
      return json({});
    });

    renderAt('/docker/contenedores/sonarr', admin);

    await screen.findByRole('heading', { level: 2, name: 'sonarr' });

    // Must show the Compose lock / notice
    await screen.findByTitle(/Managed by Compose/i);

    // The rename pencil button must not exist
    expect(screen.queryByRole('button', { name: 'Rename container' })).toBeNull();

    // Double click on the title does not activate any input
    const heading = screen.getByRole('heading', { level: 2, name: 'sonarr' });
    await userEvent.dblClick(heading);
    expect(screen.queryByRole('textbox', { name: 'New container name' })).toBeNull();
  });
});
