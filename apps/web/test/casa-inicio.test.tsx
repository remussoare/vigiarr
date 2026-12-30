import { render, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { Inicio } from '../src/pages/casa/Inicio';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';
import { resetPatches } from '../src/pages/casa/store';
import casaState from './fixtures/casa-state.json';
import energyNow from './fixtures/energy-now.json';
import energyDay from './fixtures/energy-day.json';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'grafito', totpEnabled: true, seerrUserId: null };
const family: PublicUser = { ...admin, id: 2, username: 'ana', role: 'family', totpEnabled: false };

interface Call { method: string; url: string; body?: any }
function mockApi(opts: { state?: unknown; failAction?: boolean } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url === '/api/casa') return json(opts.state ?? casaState);
    if (url === '/api/casa/energy/now') return json(energyNow);
    if (url === '/api/casa/energy/day') return json(energyDay);
    if (method === 'POST' && url === '/api/casa/action') return opts.failAction ? json({ error: 'ha_unavailable' }, 502) : json({ ok: true });
    if (method === 'POST' && url.startsWith('/api/casa/')) return json({ ok: true });
    return json({ error: 'not_found' }, 404);
  });
  return calls;
}

function renderInicio(user: PublicUser = admin) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><Inicio user={user} /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  MockWS.instances = [];
  vi.stubGlobal('WebSocket', MockWS);
});
afterEach(() => {
  resetLive();
  resetPatches();
  vi.unstubAllGlobals();
});

describe('Home', () => {
  it('shows the three floors with their rooms', async () => {
    mockApi();
    renderInicio();
    const baja = await screen.findByRole('region', { name: 'Planta Baja' });
    expect(within(baja).getAllByRole('button').map((b) => b.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Salón'), expect.stringContaining('Cocina')]));
    expect(baja.querySelector('ul.rooms')).not.toBeNull();
    const alta = screen.getByRole('region', { name: 'Planta Alta' });
    for (const n of ['Dormitorio', 'Habitación Infantil', 'Ático']) expect(within(alta).getByText(n)).toBeInTheDocument();
    const ext = screen.getByRole('region', { name: 'Exterior' });
    for (const n of ['Entrada', 'Jardín']) expect(within(ext).getByText(n)).toBeInTheDocument();
  });

  it('hides rooms with nothing to control (Pasillo, Calle) and does not repeat in text what the icons already say', async () => {
    mockApi();
    renderInicio();
    await screen.findByRole('region', { name: 'Planta Baja' });
    expect(screen.queryByRole('button', { name: /^Pasillo/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Calle/ })).toBeNull();
    const salon = screen.getByRole('button', { name: /^Salón/ });
    expect(salon).not.toHaveTextContent(/luces|persianas|\d+ lights|\d+ blinds/);
  });

  it('clicking a camera opens it in a window', async () => {
    mockApi();
    renderInicio();
    await userEvent.click(await screen.findByRole('button', { name: /View Calle larger/ }));
    expect(await screen.findByRole('dialog', { name: 'Calle' })).toBeInTheDocument();
  });

  it('greeting, energy pill, presence, weather and quick access', async () => {
    mockApi();
    renderInicio();
    expect(await screen.findByRole('heading', { name: 'Hello, Admin' })).toBeInTheDocument();
    const pill = await screen.findByRole('link', { name: /Energy now/ });
    expect(pill).toHaveAttribute('href', '/energia');
    expect(pill.getAttribute('aria-label')).toMatch(/battery 58% supplying 2\.77 kW, home 2\.59 kW/);
    expect(screen.getByTitle(/Ana Ejemplo · at home/)).toBeInTheDocument();
    expect(screen.getByTitle(/Luis Ejemplo/)).toBeInTheDocument();
    expect(screen.getAllByText('18.7°').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Clear · feels like 17\.3° · 57% · 7 km\/h/).length).toBeGreaterThan(0);
    const quick = screen.getByRole('group', { name: 'Quick actions' });
    const off = within(quick).getByRole('button', { name: /Turn off lights/ });
    expect(off).toHaveTextContent(/^lightbulb\s*1\s*Turn off$/);
    // Names come from Home Assistant (or Settings): nothing renamed in the code.
    expect(within(quick).getByRole('button', { name: /Shelly Puerta Entrada/ })).toBeInTheDocument();
    expect(within(quick).getByRole('button', { name: /activa ver película/ })).toBeInTheDocument();
    expect(within(quick).queryByText(/depuradora/i)).toBeNull(); // only those marked in Settings
  });

  it('Cocina is amber with “1” and the rest are not', async () => {
    mockApi();
    renderInicio();
    const cocina = await screen.findByRole('button', { name: /^Cocina/ });
    expect(cocina).toHaveClass('on');
    expect(cocina).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: /^Salón/ })).not.toHaveClass('on');
  });

  it('does not show “offline” notices on the tiles', async () => {
    mockApi();
    renderInicio();
    await screen.findByRole('button', { name: /^Cocina/ });
    expect(screen.queryByText(/offline/i)).toBeNull();
  });

  it('opening Salón shows its window with 4 lights and 2 blinds', async () => {
    mockApi();
    renderInicio();
    await userEvent.click(await screen.findByRole('button', { name: /^Salón/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Salón' });
    expect(within(dlg).getByRole('heading', { name: /Lights/ })).toHaveTextContent('0 of 4');
    expect(within(dlg).getAllByRole('button', { name: /: off$/ })).toHaveLength(4);
    // The state is already visible through color: no "Off" text on the tiles.
    expect(dlg.querySelector('.lts')!.textContent).not.toMatch(/Apagada|Encendida|\b(Off|On)\b/);
    expect(within(dlg).getByRole('heading', { name: /Blinds/ })).toHaveTextContent('2 open');
    expect(within(dlg).getAllByRole('button', { name: /^Raise (?!temperature of)(?!.* a little$)/ })).toHaveLength(2);
    expect(within(dlg).getByText('Calefacción')).toBeInTheDocument();
    expect(within(dlg).getByRole('button', { name: /Turn on TV Salón/ })).toBeInTheDocument();
    expect(within(dlg).getByRole('button', { name: /Activate activa ver película/ })).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Jardín: the devices (plugs) are tiles like the lights', async () => {
    const calls = mockApi();
    renderInicio();
    await userEvent.click(await screen.findByRole('button', { name: /^Jardín/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Jardín' });
    const tiles = within(dlg).getAllByRole('button', { pressed: false }).filter((b) => b.classList.contains('lt'));
    expect(tiles.length).toBeGreaterThanOrEqual(2);
    expect(within(dlg).queryByRole('switch')).toBeNull();
    await userEvent.click(within(dlg).getByRole('button', { name: /^Depuradora/ }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/casa/action' && c.body.action === 'on')).toBe(true));
  });

  it('Escape closes the window', async () => {
    mockApi();
    renderInicio();
    await userEvent.click(await screen.findByRole('button', { name: /^Salón/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Salón' });
    await userEvent.type(dlg, '{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('pressing Centro calls POST /api/casa/action with toggle and changes instantly', async () => {
    const calls = mockApi();
    renderInicio();
    await userEvent.click(await screen.findByRole('button', { name: /^Salón/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Salón' });
    const centro = within(dlg).getByRole('button', { name: /^Centro/ });
    await userEvent.click(centro);
    await waitFor(() => expect(calls.find((c) => c.url === '/api/casa/action')?.body).toEqual({ entityId: 'switch.luz_centro_salon', action: 'toggle' }));
  });

  it('the change is optimistic; if the API fails, it rolls back and warns “Could not turn on Centro”', async () => {
    mockApi({ failAction: true });
    renderInicio();
    await userEvent.click(await screen.findByRole('button', { name: /^Salón/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Salón' });
    await userEvent.click(within(dlg).getByRole('button', { name: /^Centro/ }));
    expect(await screen.findByText('Could not turn on Centro')).toBeInTheDocument();
    expect(within(dlg).getByRole('button', { name: /^Centro/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('the garage: a click or a half slide do not call the API; Enter completes it with confirm', async () => {
    const calls = mockApi();
    renderInicio();
    const quick = await screen.findByRole('group', { name: 'Quick actions' });
    const g = within(quick).getByRole('button', { name: /Shelly Puerta Entrada/ });
    await userEvent.click(g);
    const trk = g.querySelector('.trk')!;
    act(() => { trk.dispatchEvent(new Event('pointerdown', { bubbles: true })); trk.dispatchEvent(new Event('pointerup', { bubbles: true })); });
    expect(calls.some((c) => c.url.includes('garage'))).toBe(false);
    g.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(calls.find((c) => c.url === '/api/casa/quick/cover.puerta_garaje')).toBeTruthy());
    expect(calls.find((c) => c.url === '/api/casa/quick/cover.puerta_garaje')?.body).toEqual({ confirm: true });
  });

  it('a device marked as quick access (plug) turns on from Home', async () => {
    const calls = mockApi();
    renderInicio();
    const quick = await screen.findByRole('group', { name: 'Quick actions' });
    const termo = within(quick).getByRole('button', { name: /^Termo/ });
    expect(termo).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(termo);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/casa/quick/switch.termo')).toBe(true));
  });

  it('Turn off lights and Turn off floor call their endpoints', async () => {
    const calls = mockApi();
    renderInicio();
    await userEvent.click(await screen.findByRole('button', { name: /Turn off lights/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/casa/quick/lights-off')).toBe(true));
    await userEvent.click(within(screen.getByRole('region', { name: 'Planta Baja' })).getByRole('button', { name: 'Turn off floor' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/casa/floor/planta_baja/off')).toBe(true));
  });

  it('cameras: Security title; the motion icon appears when the sensor is active', async () => {
    const st = JSON.parse(JSON.stringify(casaState));
    st.devices['binary_sensor.calle_motion_alarm'].state = 'on';
    mockApi({ state: st });
    renderInicio();
    const cams = await screen.findByRole('region', { name: 'Cameras' });
    expect(within(cams).getByRole('heading', { name: 'Security' })).toBeInTheDocument();
    expect(cams.querySelectorAll('figure.cam').length).toBeGreaterThanOrEqual(4);
    expect(cams.querySelectorAll('.mv')).toHaveLength(1);
    expect(cams.querySelector('img')!.getAttribute('src')).toMatch(/^\/api\/casa\/camera\/camera\.[a-z0-9_]+\.jpg\?t=\d+$/);
  });

  it('Home Assistant down: “Home Assistant is not responding” with the last state dimmed', async () => {
    const st = JSON.parse(JSON.stringify(casaState));
    st.status = 'down';
    mockApi({ state: st });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { container } = renderInicio();
    expect(await screen.findByText(/Home Assistant is not responding/)).toBeInTheDocument();
    expect(container.querySelector('.stale')).not.toBeNull();
    expect(screen.getByRole('button', { name: /^Salón/ })).toBeInTheDocument();
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });

  it('in real time: casa.state updates the tiles', async () => {
    mockApi();
    renderInicio();
    await screen.findByRole('button', { name: /^Cocina/ });
    await waitFor(() => expect(MockWS.instances.length).toBeGreaterThan(0));
    const st = JSON.parse(JSON.stringify(casaState));
    st.devices['switch.luz_comedor'].state = 'off';
    act(() => MockWS.instances[0].serverSend({ type: 'event', topic: 'casa.state', payload: st }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Cocina/ })).not.toHaveClass('on'));
  });

  it.each([
    ['admin', admin, /Connect Home Assistant in Settings › Connections/],
    ['familia', family, /Ask the administrator to connect Home Assistant/],
  ])('not connected (%s): empty state', async (_n, user, text) => {
    mockApi({ state: { status: 'unset', floors: [], devices: {}, people: [], weather: null, quick: [] } });
    renderInicio(user as PublicUser);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Planta Baja' })).toBeNull();
    if (user === admin) expect(screen.getByRole('link', { name: /Connect Home Assistant/ })).toHaveAttribute('href', '/ajustes/conexiones');
  });

  it('homelab mode (unset): shows server summary and lets user dismiss EmptyCasa', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    mockApi({ state: { status: 'unset', floors: [], devices: {}, people: [], weather: null, quick: [] } });
    renderInicio(admin);
    expect(await screen.findByText(/No home connected yet/)).toBeInTheDocument();
    expect(screen.getByLabelText('Server and containers summary')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByText(/No home connected yet/)).toBeNull();
    expect(store.get('vigiarr.home.dismissEmptyCasa')).toBe('1');
  });
});
