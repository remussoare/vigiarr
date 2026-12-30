import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { SettingsRoutes } from '../src/pages/settings/SettingsLayout';
import { setTestLanguage } from './i18n-helpers';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };
const family: PublicUser = { ...admin, id: 2, username: 'ana', role: 'family', totpEnabled: false };

const conns = ['seerr', 'radarr', 'sonarr', 'cleanuparr', 'jellyfin', 'plex', 'glances', 'docker', 'homeassistant'].map((service) => ({
  service, url: service === 'radarr' ? 'http://192.168.1.10:7878' : '', apiKeyHint: service === 'radarr' ? '••••1234' : null,
  lastStatus: 'unset', lastError: null, lastCheckedAt: null,
}));

function mockApi() {
  const calls: { key: string; body?: any }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (key === 'GET /api/admin/connections') return json(conns);
    if (key === 'GET /api/admin/settings') return json({ mediaServer: 'jellyfin', defaultTheme: 'auto', defaultMenu: 'abierto', defaultContainersView: 'filas', serverLanHost: '' });
    if (key === 'PUT /api/admin/settings') return json({ mediaServer: 'jellyfin', defaultTheme: 'auto', defaultMenu: 'abierto', defaultContainersView: 'filas', serverLanHost: '', ...body });
    if (key === 'PUT /api/admin/connections/radarr') return json({ ...conns[1], url: body.url });
    if (key === 'PATCH /api/admin/users/1') return json({ ...admin, theme: body.theme });
    if (key === 'GET /api/me') return json(admin);
    if (key === 'GET /api/admin/users') return json([{ id: 2, username: 'ana', role: 'family', theme: 'auto', totpEnabled: false, seerrUserId: null }]);
    if (key === 'GET /api/admin/users/2/sessions') return json([{ id: 'abc', current: false, userAgent: 'iPhone Safari/1', ip: '192.168.1.7', lastSeenAt: 0 }]);
    if (key === 'DELETE /api/admin/sessions/abc') return new Response(null, { status: 204 });
    if (key === 'POST /api/admin/connections/radarr/test') return json({ ok: false, detail: 'HTTP 401' });
    return json({ error: 'not_found' }, 404);
  });
  return calls;
}

function renderAt(path: string, user: PublicUser) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<div>Inicio</div>} />
          <Route path="/ajustes/*" element={<SettingsRoutes user={user} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('Settings in Spanish', () => {
  it('Connections comes out in Spanish with the panel language', async () => {
    await setTestLanguage('es');
    mockApi();
    renderAt('/ajustes/conexiones', admin);
    expect(await screen.findByRole('heading', { name: 'Ajustes' })).toBeInTheDocument();
    const card = await screen.findByRole('region', { name: 'Radarr' });
    await userEvent.click(within(card).getByRole('button', { name: 'Radarr' }));
    expect(within(card).getByRole('button', { name: 'Probar conexión' })).toBeInTheDocument();
    expect(screen.getByText(/sin configurar/i, { selector: '.s-pill' })).toBeInTheDocument();
  });
});

describe('Settings', () => {
  it('family is redirected to Home', async () => {
    mockApi();
    renderAt('/ajustes/conexiones', family);
    expect(await screen.findByText('Inicio')).toBeInTheDocument();
  });
  it('editing the Radarr URL without touching the key does not send apiKey', async () => {
    const calls = mockApi();
    renderAt('/ajustes/conexiones', admin);
    const card = await screen.findByRole('region', { name: 'Radarr' });
    await userEvent.click(within(card).getByRole('button', { name: 'Radarr' }));
    const url = within(card).getByLabelText('URL');
    await userEvent.clear(url);
    await userEvent.type(url, 'http://192.168.1.10:7879');
    await userEvent.click(within(card).getByRole('button', { name: 'Save' }));
    const put = calls.find((c) => c.key === 'PUT /api/admin/connections/radarr')!;
    expect(put.body).toEqual({ url: 'http://192.168.1.10:7879' });
  });

  it('testing the connection shows the error', async () => {
    mockApi();
    renderAt('/ajustes/conexiones', admin);
    const card = await screen.findByRole('region', { name: 'Radarr' });
    await userEvent.click(within(card).getByRole('button', { name: 'Test' }));
    expect((await within(card).findAllByText('Error: HTTP 401')).length).toBeGreaterThan(0);
  });

  it('docker asks for no URL or key', async () => {
    mockApi();
    renderAt('/ajustes/conexiones', admin);
    const card = await screen.findByRole('region', { name: 'Docker' });
    await userEvent.click(within(card).getByRole('button', { name: 'Docker' }));
    expect(within(card).getByText(/Local socket/)).toBeInTheDocument();
    expect(within(card).queryByLabelText('URL')).toBeNull();
  });

  it('the admin sees and closes the sessions of another user', async () => {
    const calls = mockApi();
    renderAt('/ajustes/usuarios', admin);
    await userEvent.click(await screen.findByRole('button', { name: 'ana' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Sessions of ana' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Close session of 192.168.1.7' }));
    expect(calls.some((c) => c.key === 'DELETE /api/admin/sessions/abc')).toBe(true);
  });

  it('in Appearance, "Your theme" changes the theme of the admin and reloads their data', async () => {
    const calls = mockApi();
    renderAt('/ajustes/apariencia', admin);
    const mine = await screen.findByRole('radiogroup', { name: 'Your theme' });
    await userEvent.click(within(mine).getByRole('radio', { name: /^Night/ }));
    await waitFor(() => expect(calls.find((c) => c.key === 'PATCH /api/admin/users/1')?.body).toEqual({ theme: 'noche' }));
    await waitFor(() => expect(calls.some((c) => c.key === 'GET /api/me')).toBe(true));
  });

  it('Appearance shows the available themes with a preview', async () => {
    mockApi();
    renderAt('/ajustes/apariencia', admin);
    const mine = await screen.findByRole('radiogroup', { name: 'Your theme' });
    for (const name of ['Automatic', 'Nordic', 'Soft UI', 'Night', 'Amber', 'Tesla black', 'Graphite']) {
      expect(within(mine).getByRole('radio', { name })).toBeInTheDocument();
    }
    for (const name of ['Nordic', 'Soft UI', 'Night', 'Amber', 'Tesla black', 'Graphite']) {
      expect(within(mine).getByRole('img', { name: `Preview of ${name}` })).toBeInTheDocument();
    }
  });
  it('Connections: summary on top and “Test all” tests the configured ones', async () => {
    const calls = mockApi();
    renderAt('/ajustes/conexiones', admin);
    await screen.findByRole('region', { name: 'Radarr' });
    expect(screen.getByText(/not configured/i, { selector: '.s-pill' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Test all/ }));
    await waitFor(() => expect(calls.some((c) => c.key === 'POST /api/admin/connections/radarr/test')).toBe(true));
    expect(calls.some((c) => c.key === 'POST /api/admin/connections/seerr/test')).toBe(false);
  });
  it('Connections: the “Home Assistant” card asks for the long-lived access token (admin only)', async () => {
    mockApi();
    renderAt('/ajustes/conexiones', admin);
    const region = await screen.findByRole('region', { name: 'Home Assistant' });
    await userEvent.click(within(region).getByRole('button', { name: 'Home Assistant' }));
    expect(within(region).getByLabelText('Long-lived access token')).toBeInTheDocument();
  });
  it('Appearance: menu and containers view for new users', async () => {
    const calls = mockApi();
    renderAt('/ajustes/apariencia', admin);
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Side menu' }), 'plegado');
    await waitFor(() => expect(calls.find((c) => c.key === 'PUT /api/admin/settings')?.body).toEqual({ defaultMenu: 'plegado' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Containers view' }), 'baldosas');
    await waitFor(() => expect(calls.filter((c) => c.key === 'PUT /api/admin/settings').at(-1)?.body).toEqual({ defaultContainersView: 'baldosas' }));
  });
  it('Media: enable airings of the last days in the calendar', async () => {
    const calls = mockApi();
    renderAt('/ajustes/multimedia', admin);
    const sw = await screen.findByRole('switch', { name: 'Show recent broadcasts' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(sw);
    await waitFor(() =>
      expect(calls.filter((c) => c.key === 'PUT /api/admin/settings').at(-1)?.body).toEqual({
        calendarShowPastDays: true,
      }),
    );
  });
});

