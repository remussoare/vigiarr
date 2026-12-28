import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { ProjectsRoutes } from '../src/pages/projects/ProjectsLayout';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };

const runningProject = {
  id: 'uuid-running-123',
  name: 'running-app',
  displayName: 'running-app',
  path: '/opt/stacks/running-app',
  composeProjectName: 'running-compose',
  composeFile: 'docker-compose.yml',
  ambiguousCompose: [],
  hasDockerfile: false,
  hasEnv: false,
  fileCount: 2,
  mtime: 1,
  createdAt: 1,
  containers: { total: 2, running: 2, stopped: 0 },
  drift: false,
  status: 'running' as const,
  unverified: 0,
  candidates: [],
  tree: [{ path: 'docker-compose.yml', dir: false, size: 10, mtime: 1 }],
  services: [{ name: 'web', image: 'x:1', build: false }],
  valid: true,
  errors: [],
  linkedContainers: [{ id: 'c1', name: 'web-1', state: 'running', status: 'Up 1 hour', service: 'web' }],
};

const stoppedProject = {
  id: 'uuid-stopped-456',
  name: 'stopped-app',
  displayName: 'stopped-app',
  path: '/opt/stacks/stopped-app',
  composeProjectName: 'stopped-app',
  composeFile: 'docker-compose.yml',
  ambiguousCompose: [],
  hasDockerfile: false,
  hasEnv: false,
  fileCount: 2,
  mtime: 1,
  createdAt: 1,
  containers: { total: 1, running: 0, stopped: 1 },
  drift: false,
  status: 'stopped' as const,
  unverified: 0,
  candidates: [],
  tree: [{ path: 'docker-compose.yml', dir: false, size: 10, mtime: 1 }],
  services: [{ name: 'web', image: 'x:1', build: false }],
  valid: true,
  errors: [],
  linkedContainers: [{ id: 'c2', name: 'web-stopped', state: 'exited', status: 'Exited (0)', service: 'web' }],
};

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/docker/proyectos/*" element={<ProjectsRoutes user={admin} />} />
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

describe('Visual project rename (ProjectDetail RenameProjectDialog)', () => {
  it('allows visual rename even if the project has running containers', async () => {
    const calls: { method: string; url: string; body?: any }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url: u, body });
      const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });

      if (u === '/api/admin/projects/running-app') return json(runningProject);
      if (u === '/api/admin/projects/running-app/files?path=docker-compose.yml') return json({ content: 'services: {}', mtime: 1, size: 12 });
      if (u === '/api/admin/projects/running-app/validate') return json({ ok: true, errors: [], warnings: [] });
      if (u === '/api/admin/projects/running-app/rename' || u === '/api/admin/projects/uuid-running-123/rename') {
        return json({ ok: true, id: 'uuid-running-123', name: 'running-app', displayName: 'Mi App en Vivo' });
      }
      return json({});
    });

    renderAt('/docker/proyectos/running-app');

    const renameBtn = await screen.findByRole('button', { name: 'Rename project' });
    await userEvent.click(renameBtn);

    const dialog = screen.getByRole('dialog', { name: /Rename project/i });
    expect(dialog).toBeInTheDocument();

    // Reports that only the visible name in Vigiarr changes and that Docker and containers are not affected
    expect(within(dialog).getAllByText(/display name/i).length).toBeGreaterThanOrEqual(1);

    // Must not block the button because it is running
    const input = within(dialog).getByRole('textbox', { name: /display name/i });
    await userEvent.clear(input);
    await userEvent.type(input, 'Mi App en Vivo');

    const submitBtn = within(dialog).getByRole('button', { name: /Save name|Rename/i });
    expect(submitBtn).not.toBeDisabled();
    await userEvent.click(submitBtn);

    await waitFor(() => {
      const renameCall = calls.find((c) => c.url.includes('/rename'));
      expect(renameCall).toBeDefined();
      expect(renameCall?.body?.displayName).toBe('Mi App en Vivo');
    });
  });

  it('the dialog keeps the technical data and does not warn about docker compose down', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const u = String(url);
      const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
      if (u === '/api/admin/projects/stopped-app') return json(stoppedProject);
      if (u === '/api/admin/projects/stopped-app/files?path=docker-compose.yml') return json({ content: 'services: {}', mtime: 1, size: 12 });
      if (u === '/api/admin/projects/stopped-app/validate') return json({ ok: true, errors: [], warnings: [] });
      return json({});
    });

    renderAt('/docker/proyectos/stopped-app');

    const heading = await screen.findByRole('heading', { level: 2, name: 'stopped-app' });
    await userEvent.dblClick(heading);

    const dialog = screen.getByRole('dialog', { name: /Rename project/i });
    expect(dialog).toBeInTheDocument();

    // Must not mention docker compose down or stopping
    expect(within(dialog).queryByText(/docker compose down/i)).toBeNull();
    expect(within(dialog).queryByText(/Stop the project first/i)).toBeNull();

    // Shows the project's real folder on disk
    expect(within(dialog).getByText('/opt/stacks/stopped-app')).toBeInTheDocument();
  });

  it('allows canceling or closing the dialog without calling the API', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
      if (url === '/api/admin/projects/stopped-app') return json(stoppedProject);
      if (url === '/api/admin/projects/stopped-app/files?path=docker-compose.yml') return json({ content: 'services: {}', mtime: 1, size: 12 });
      if (url === '/api/admin/projects/stopped-app/validate') return json({ ok: true, errors: [], warnings: [] });
      return json({});
    });

    renderAt('/docker/proyectos/stopped-app');

    const renameBtn = await screen.findByRole('button', { name: 'Rename project' });
    await userEvent.click(renameBtn);

    const dialog = screen.getByRole('dialog', { name: /Rename project/i });
    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel' });
    await userEvent.click(cancelBtn);

    expect(screen.queryByRole('dialog', { name: /Rename project/i })).toBeNull();
    expect(calls.some((c) => c.includes('/rename'))).toBe(false);
  });
});
