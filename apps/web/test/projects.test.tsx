import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { ProjectsRoutes } from '../src/pages/projects/ProjectsLayout';
import { extractErrorLines } from '../src/pages/projects/ProjectDetail';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };

const list = {
  missing: false,
  projects: [
    { name: 'media', composeFile: 'compose.yaml', ambiguousCompose: [], hasDockerfile: false, hasEnv: true, fileCount: 3, mtime: 1, createdAt: 1, containers: { total: 4, running: 4, stopped: 0 }, drift: false, status: 'running', unverified: 0 },
    { name: 'fotos', composeFile: 'docker-compose.yml', ambiguousCompose: [], hasDockerfile: true, hasEnv: false, fileCount: 5, mtime: 1, createdAt: 1, containers: { total: 3, running: 2, stopped: 1 }, drift: true, status: 'partial', unverified: 0 },
  ],
};
const detail = {
  ...list.projects[1],
  candidates: [],
  tree: [{ path: 'docker-compose.yml', dir: false, size: 10, mtime: 1 }, { path: '.env', dir: false, size: 4, mtime: 2 }],
  truncated: false,
  services: [
    { name: 'web', image: 'x:1', build: false },
    { name: 'db', image: 'postgres:16', build: false },
  ],
  valid: true,
  errors: [],
  linkedContainers: [
    { id: 'c1', name: 'fotos-web-1', state: 'running', status: 'Up 2 hours', service: 'web' },
    { id: 'c2', name: 'fotos-db-1', state: 'exited', status: 'Exited (0) 10m ago', service: 'db' },
  ],
};

const detailNoEnv = {
  name: 'no-env',
  composeFile: 'docker-compose.yml',
  ambiguousCompose: [],
  hasDockerfile: false,
  hasEnv: false,
  fileCount: 1,
  mtime: 1,
  createdAt: 1,
  containers: { total: 1, running: 1, stopped: 0 },
  drift: false,
  status: 'running',
  unverified: 0,
  candidates: [],
  tree: [{ path: 'docker-compose.yml', dir: false, size: 10, mtime: 1 }],
  services: [{ name: 'web', image: 'x:1', build: false }],
  valid: true,
  errors: [],
  linkedContainers: [],
};

function mockFetch(onCall?: (method: string, url: string, body?: any) => void) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    if (onCall) {
      let parsedBody;
      try { parsedBody = init?.body ? JSON.parse(init.body as string) : undefined; } catch {}
      onCall(method, url, parsedBody);
    }
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url === '/api/admin/projects') return json(list);
    if (url === '/api/admin/projects/fotos') return json(detail);
    if (url === '/api/admin/projects/fotos/files?path=docker-compose.yml') return json({ content: 'services: {}', mtime: 1, size: 12 });
    if (url === '/api/admin/projects/fotos/files?path=Dockerfile') return json({ content: 'FROM alpine:latest', mtime: 1, size: 18 });
    if (url === '/api/admin/projects/fotos/env?reveal=1') return json({ missing: true });
    if (url === '/api/admin/projects/fotos/validate') return json({ ok: true, errors: [], warnings: [] });
    if (url === '/api/admin/projects/fotos/deploy') return json({ runId: 101 });
    if (url.startsWith('/api/admin/projects/fotos/logs')) return json({ logs: 'fotos-web-1 | Listening on 8080\nfotos-db-1 | Ready' });
    if (url === '/api/admin/projects/no-env') return json(detailNoEnv);
    if (url === '/api/admin/projects/no-env/files?path=docker-compose.yml') return json({ content: 'services: {}', mtime: 1, size: 12 });
    if (url === '/api/admin/projects/no-env/validate') return json({ ok: true, errors: [], warnings: [] });
    return new Response(null, { status: 204 });
  });
  return calls;
}

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><Routes><Route path="/proyectos/*" element={<ProjectsRoutes user={admin} />} /></Routes></MemoryRouter></QueryClientProvider>);
}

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

describe('Projects', () => {
  it('list in Tiles and Rows with the pills on top', async () => {
    mockFetch();
    renderAt('/proyectos');
    await screen.findByRole('article', { name: 'media' });
    expect(screen.getByText('1 partial')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Tiles' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(screen.getByRole('radio', { name: 'Rows' }));
    expect(screen.getByText('docker-compose.yml')).toBeInTheDocument();
    expect(screen.getByText('Created')).toBeInTheDocument();
  });

  it('detail: double editor, Save on the right and Deploy on top', async () => {
    const calls = mockFetch();
    renderAt('/proyectos/fotos');
    await screen.findByRole('heading', { name: 'fotos' });
    // Explorer hidden by default, switch visible.
    expect(screen.getByLabelText('Explorer')).not.toBeChecked();
    // Save on the right exists and Deploy only at the top.
    expect(screen.getByRole('button', { name: /Save/ })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Deploy/ })).toHaveLength(1);
    // Typing marks as unsaved and Save does a PUT of only what was modified.
    const area = await screen.findByLabelText('docker-compose.yml');
    await userEvent.type(area, 'x');
    expect((await screen.findAllByText('● unsaved')).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(calls.some((c) => c.startsWith('PUT /api/admin/projects/fotos/files'))).toBe(true));
    expect(calls.some((c) => c.includes('/env') && c.startsWith('PUT'))).toBe(false);
  });

  it('detail: service buttons on top with icons, states labelled and a resizable 65/35 divider', async () => {
    mockFetch();
    renderAt('/proyectos/fotos');
    await screen.findByRole('heading', { name: 'fotos' });

    // Deploy button with the rocket_launch icon
    const deployBtn = screen.getByRole('button', { name: /Deploy/ });
    expect(deployBtn.textContent).toContain('rocket_launch');

    // Service buttons moved to the top next to Deploy, with icons
    // photos is active (running: 2/3), so it shows Stop and not Start
    const stopBtn = screen.getByRole('button', { name: /Stop/ });
    expect(stopBtn).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Restart/ })).toBeInTheDocument();

    // Status pills with s-pill style (30.75px) identical to /servidor/discos
    expect(screen.getByText(/Partial 2\/3/).closest('.s-pill')).toBeInTheDocument();

    // Linked Docker modal and links to server
    const dockerBtn = screen.getByRole('button', { name: /Linked Docker/ });
    expect(dockerBtn).toBeInTheDocument();
    await userEvent.click(dockerBtn);
    const webLink = await screen.findByRole('link', { name: /fotos-web-1/ });
    expect(webLink).toHaveAttribute('href', '/docker/contenedores/fotos-web-1');
    expect(screen.getByText(/Running/)).toBeInTheDocument();
    expect(screen.getByText(/Stopped/)).toBeInTheDocument();

    // View logs in the integrated terminal inside the popup
    const logsBtn = screen.getByRole('button', { name: /Logs/ });
    await userEvent.click(logsBtn);
    expect(await screen.findByText('Project logs')).toBeInTheDocument();
    expect(screen.getByText(/2 lines/)).toBeInTheDocument();
    expect(screen.getByText(/docker compose logs/)).toBeInTheDocument();
    expect(screen.getByText(/Listening on 8080/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByText('Project logs')).toBeNull();

    await userEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]);

    // Interactive divider when .env is visible
    expect(screen.getByRole('separator')).toBeInTheDocument();

    // Buttons with rounded-full style identical to /servidor/discos
    expect(stopBtn.className).toContain('rounded-full');
    expect(deployBtn.className).toContain('rounded-full');
  });

  it('detail: terminals with a single group/split button and closable tabs', async () => {
    mockFetch();
    renderAt('/proyectos/fotos');
    await screen.findByRole('heading', { name: 'fotos' });

    // By default it starts in split view with a divider and a single "Group" button
    expect(screen.getByRole('separator')).toBeInTheDocument();
    const toggleBtn = screen.getByRole('button', { name: /Group/ });
    expect(toggleBtn).toBeInTheDocument();

    // Switch to grouped terminals with the single button
    await userEvent.click(toggleBtn);
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.getByRole('button', { name: /Split/ })).toBeInTheDocument();

    // Tabs to switch between files in full screen
    const envTab = screen.getByRole('button', { name: /lock/ });
    await userEvent.click(envTab);
    expect(screen.getByText('.env (new)')).toBeInTheDocument();

    // Back to split view
    await userEvent.click(screen.getByRole('button', { name: /Split/ }));
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('pressing New opens a popup dialog with a form, cancel and create', async () => {
    const calls = mockFetch();
    renderAt('/proyectos');
    await screen.findByRole('article', { name: 'media' });
    expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'New' }));
    const dlg = screen.getByRole('dialog', { name: 'New project' });
    expect(dlg).toBeInTheDocument();
    expect(within(dlg).getByLabelText('Project name')).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'New' }));
    const dlg2 = screen.getByRole('dialog', { name: 'New project' });
    await userEvent.type(within(dlg2).getByLabelText('Project name'), 'app-nueva');
    await userEvent.click(within(dlg2).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(calls.some((c) => c.startsWith('POST /api/admin/projects'))).toBe(true));
  });

  it('extractErrorLines extracts the row numbers with validation errors', () => {
    const errors = [
      'yaml: line 4: mapping values are not allowed in this context',
      'services.web: invalid port format on line 12: 8080',
      'error at :25: unknown keyword',
    ];
    const lines = extractErrorLines(errors);
    expect(lines.has(4)).toBe(true);
    expect(lines.has(12)).toBe(true);
    expect(lines.has(25)).toBe(true);
    expect(lines.has(1)).toBe(false);

    // Maps Compose schema paths (without explicit "line N") to exact line numbers in YAML content
    const yaml = [
      'services:',
      '  web:',
      '    image: nginx',
      '    ports:',
      '      - "8080:80"',
      '    bad_prop: 123',
    ].join('\n');
    const schemaLines = extractErrorLines(
      [
        'validating /opt/stacks/app/compose.yaml: services.web Additional property bad_prop is not allowed',
        'services.web.ports.0 must be a valid port mapping',
      ],
      yaml,
    );
    expect(schemaLines.has(6)).toBe(true);
    expect(schemaLines.has(5)).toBe(true);
  });

  it('detail: empty file shows no syntax errors', async () => {
    mockFetch();
    renderAt('/proyectos/fotos');
    await screen.findByRole('heading', { name: 'fotos' });

    const area = await screen.findByLabelText('docker-compose.yml');
    await userEvent.clear(area);
    expect((await screen.findAllByText('Empty file')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/error\(s\)/)).toBeNull();
  });

  it('detail: close terminal tabs with the close button and open only the active files', async () => {
    mockFetch();
    renderAt('/proyectos/fotos');
    await screen.findByLabelText('docker-compose.yml');

    // By default in split view docker-compose.yml and .env are shown
    const composeTab = await screen.findByRole('button', { name: /^description.*docker-compose\.yml/ });
    expect(composeTab).toBeInTheDocument();
    const envTab = await screen.findByRole('button', { name: /^lock.*\.env/ });
    expect(envTab).toBeInTheDocument();

    // Close the .env tab with its close button
    const closeEnv = screen.getByRole('button', { name: 'Close .env' });
    await userEvent.click(closeEnv);
    expect(screen.queryByRole('button', { name: 'Close .env' })).toBeNull();

    // Only docker-compose.yml remains open
    expect(screen.getByRole('button', { name: /^description.*docker-compose\.yml/ })).toBeInTheDocument();
  });

  it('detail: project without .env shows neither split view nor .env tab', async () => {
    mockFetch();
    renderAt('/proyectos/no-env');
    await screen.findByRole('heading', { name: 'no-env' });

    // There must be no split-view divider
    expect(screen.queryByRole('separator')).toBeNull();
    // There must be no group or split 65/35 button
    expect(screen.queryByRole('button', { name: /Group/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Split/ })).toBeNull();
    // There must be no .env tab
    expect(screen.queryByRole('button', { name: /^lock.*\.env/ })).toBeNull();
    // The docker-compose.yml tab must be open
    expect(screen.getByRole('button', { name: /^description.*docker-compose\.yml/ })).toBeInTheDocument();
  });

  it('deploy: modal allows ticking pull and forcing recreate', async () => {
    let deployPayload: any;
    mockFetch((method, url, body) => {
      if (url.includes('/deploy') && method === 'POST') {
        deployPayload = body;
      }
    });
    renderAt('/proyectos/fotos');
    await screen.findByRole('heading', { name: 'fotos' });

    // Pressing Deploy opens the modal
    const deployBtn = screen.getByRole('button', { name: /Deploy/ });
    await userEvent.click(deployBtn);

    const modal = screen.getByRole('dialog', { name: /Redeploy|Deploy/ });
    expect(modal).toBeInTheDocument();

    // Pull and recreate checkbox
    const checkbox = within(modal).getByRole('checkbox');
    expect(checkbox).not.toBeChecked();
    await userEvent.click(checkbox);
    expect(checkbox).toBeChecked();

    // Confirm in the modal
    const confirmBtn = within(modal).getByRole('button', { name: /(?:Re)?deploy/i });
    await userEvent.click(confirmBtn);

    await waitFor(() => expect(deployPayload).toBeDefined());
    expect(deployPayload.pull).toBe(true);
    expect(deployPayload.recreate).toBe(true);
  });

  it('delete project: requires typing the name to confirm, allows ticking volumes and calls DELETE', async () => {
    let deleteCalledUrl = '';
    mockFetch((method, url) => {
      if (method === 'DELETE' && url.includes('/projects/fotos')) {
        deleteCalledUrl = url;
      }
    });
    renderAt('/proyectos/fotos');
    await screen.findByRole('heading', { name: 'fotos' });

    // Delete button in the project header
    const deleteBtn = screen.getByRole('button', { name: /Delete/ });
    expect(deleteBtn).toBeInTheDocument();
    await userEvent.click(deleteBtn);

    // Confirmation modal dialog
    const modal = screen.getByRole('dialog', { name: /Delete project fotos/ });
    expect(modal).toBeInTheDocument();

    const confirmBtn = within(modal).getByRole('button', { name: /Delete project/ });
    expect(confirmBtn).toBeDisabled();

    // Volumes checkbox
    const volumesCheckbox = within(modal).getByLabelText(/Also delete the data volumes/);
    expect(volumesCheckbox).not.toBeChecked();
    await userEvent.click(volumesCheckbox);
    expect(volumesCheckbox).toBeChecked();

    // Typing an incorrect name does not enable it
    const input = within(modal).getByRole('textbox', { name: /Type the project name to confirm/ });
    await userEvent.type(input, 'otro');
    expect(confirmBtn).toBeDisabled();

    // Typing the correct name enables the button
    await userEvent.clear(input);
    await userEvent.type(input, 'fotos');
    expect(confirmBtn).not.toBeDisabled();

    // Confirm deletion
    await userEvent.click(confirmBtn);
    await waitFor(() => expect(deleteCalledUrl).toContain('/api/admin/projects/fotos?volumes=1'));
  });
});



