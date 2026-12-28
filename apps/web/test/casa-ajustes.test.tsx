import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { SettingsRoutes } from '../src/pages/settings/SettingsLayout';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';
import casaState from './fixtures/casa-state.json';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'grafito', totpEnabled: true, seerrUserId: null };
const family: PublicUser = { ...admin, id: 2, username: 'ana', role: 'family', totpEnabled: false };

const zones = [
  { id: 'salon', haName: 'Salón', name: 'Salón', floor: 'planta_baja', mergedInto: null, hidden: false, icon: 'weekend', devices: 9 },
  { id: 'cocina', haName: 'Cocina', name: 'Cocina', floor: 'planta_baja', mergedInto: null, hidden: false, icon: 'skillet', devices: 4 },
  { id: 'bano', haName: 'Baño', name: 'Baño', floor: 'planta_alta', mergedInto: 'dormitorio', hidden: false, icon: 'meeting_room', devices: 0 },
];
function mockApi() {
  const calls: { method: string; url: string; body?: any }[] = [];
  let added = false;
  const devices = () => [
    { id: 'switch.luz_centro_salon', found: true, name: 'Centro', kind: 'light', zone: 'salon', zoneName: 'Salón', visible: true, hidden: null, isNew: !added, state: 'off' },
    { id: 'switch.luz_comedor', found: true, name: 'Comedor', kind: 'light', zone: 'cocina', zoneName: 'Cocina', visible: true, hidden: null, isNew: !added, state: 'on' },
    { id: 'camera.camara_jardin_2_sd', found: true, name: 'Jardín 2 SD', kind: 'camera', zone: null, zoneName: 'Jardín', visible: false, hidden: null, isNew: false, state: 'idle' },
    { id: 'media_player.safari_iphone', found: true, name: 'Safari iPhone', kind: null, zone: null, zoneName: null, visible: false, hidden: null, isNew: false, state: 'unavailable' },
    { id: 'light.borrada', found: false, name: 'Vieja', kind: null, zone: null, zoneName: null, visible: false, hidden: null, isNew: false, state: 'no encontrado' },
  ];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url === '/api/admin/casa/devices') return json({ status: 'connected', devices: devices() });
    if (url === '/api/admin/casa/zones') return json({ floors: [{ id: 'planta_baja', name: 'Planta Baja', outdoor: false }, { id: 'planta_alta', name: 'Planta Alta', outdoor: false }, { id: 'exterior', name: 'Exterior', outdoor: true }], zones });
    if (url === '/api/admin/casa/sensors') return json({ sensors: [{ id: 'sensor.solarman_battery_soc', name: 'Battery SOC', unit: '%', deviceClass: 'battery' }], defaults: { batSoc: 'sensor.solarman_battery_soc' }, fields: ['batSoc', 'evW'], defaultPrice: 0.4 });
    if (url === '/api/admin/settings' && method === 'GET') return json({ casaQuick: ['lights-off'], casaEnergy: {}, mediaServer: 'jellyfin' });
    if (url === '/api/admin/settings') return json({ ok: true, ...body });
    if (url === '/api/admin/casa/entity/add-all-new') { added = true; return json({ added: 2 }); }
    if (url.startsWith('/api/admin/casa/')) return json({ ok: true });
    if (url === '/api/casa') return json(casaState);
    if (url.startsWith('/api/casa/camera/')) return new Response('', { status: 404 });
    return json({ error: 'not_found' }, 404);
  });
  return calls;
}
function renderAt(path: string, user: PublicUser, el?: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<div>Inicio</div>} />
          <Route path="/ajustes/*" element={<SettingsRoutes user={user} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  MockWS.instances = [];
  vi.stubGlobal('WebSocket', MockWS);
});
afterEach(() => {
  resetLive();
  vi.unstubAllGlobals();
});

describe('Settings › Home', () => {
  it('family does not see /ajustes/casa: “Not found”', () => {
    mockApi();
    renderAt('/ajustes/casa', family);
    expect(screen.getByRole('heading', { name: 'Not found' })).toBeInTheDocument();
    expect(screen.queryByText('Devices')).toBeNull();
  });

  it('admin: devices by zone, new on top, hidden and orphans “not found”', async () => {
    mockApi();
    renderAt('/ajustes/casa', admin);
    const nuevos = (await screen.findByText('New')).closest('div')!.parentElement!;
    expect(within(nuevos).getByText('Centro')).toBeInTheDocument();
    expect(screen.getByText('not found')).toBeInTheDocument();
    expect(screen.queryByText('Jardín 2 SD')).toBeNull();
    await userEvent.click(screen.getByLabelText('Show hidden'));
    expect(screen.getByText('Jardín 2 SD')).toBeInTheDocument();
  });

  it('“Add all” removes the “new” labels', async () => {
    const calls = mockApi();
    renderAt('/ajustes/casa', admin);
    await screen.findByText('New');
    expect(screen.getAllByText('new').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: 'Add all' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/admin/casa/entity/add-all-new' && c.method === 'POST')).toBe(true));
    await waitFor(() => expect(screen.queryAllByText('new')).toHaveLength(0));
    expect(screen.queryByText('New')).toBeNull();
  });

  it('changing the zone, the name or the type of a device saves the setting', async () => {
    const calls = mockApi();
    renderAt('/ajustes/casa', admin);
    await userEvent.click(await screen.findByRole('button', { name: /^Centro/ }));
    await userEvent.selectOptions(screen.getByLabelText('Zone of switch.luz_centro_salon'), 'cocina');
    const name = screen.getByLabelText('Name of switch.luz_centro_salon');
    await userEvent.clear(name);
    await userEvent.type(name, 'Techo');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH' && c.url === '/api/admin/casa/entity/switch.luz_centro_salon')?.body).toEqual({ name: 'Techo', zone: 'cocina', kind: 'light' }));
  });

  it('without the “⋯” button: the name opens and closes the card', async () => {
    mockApi();
    renderAt('/ajustes/casa', admin);
    const btn = await screen.findByRole('button', { name: /^Centro/ });
    expect(screen.queryByRole('button', { name: /More options/ })).toBeNull();
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Name of switch.luz_centro_salon')).toBeInTheDocument();
    await userEvent.click(btn);
    expect(screen.queryByLabelText('Name of switch.luz_centro_salon')).toBeNull();
  });

  it('search: also finds hidden ones and those without a type, and they are added by choosing type and zone (by floor)', async () => {
    const calls = mockApi();
    renderAt('/ajustes/casa', admin);
    const search = await screen.findByRole('searchbox', { name: 'Search device' });
    await userEvent.type(search, 'safari');
    expect(screen.queryByText('Centro')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Safari iPhone/ }));
    const zona = screen.getByLabelText('Zone of media_player.safari_iphone');
    // Zones are grouped by floor.
    expect([...zona.querySelectorAll('optgroup')].map((g) => g.getAttribute('label'))).toEqual(['Planta Baja']);
    const add = screen.getByRole('button', { name: 'Add to home' });
    expect(add).toBeDisabled(); // the type is missing
    await userEvent.selectOptions(screen.getByLabelText('Type of media_player.safari_iphone'), 'media');
    await userEvent.selectOptions(zona, 'salon');
    await userEvent.click(add);
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH' && c.url === '/api/admin/casa/entity/media_player.safari_iphone')?.body).toEqual({ name: 'Safari iPhone', zone: 'salon', kind: 'media', hidden: 0 }));
  });

  it('hide a device', async () => {
    const calls = mockApi();
    renderAt('/ajustes/casa', admin);
    await userEvent.click(await screen.findByRole('button', { name: /^Centro/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ hidden: 1 }));
  });

  it('zones: name, floor, merge and hide', async () => {
    const calls = mockApi();
    renderAt('/ajustes/casa', admin);
    await userEvent.click(await screen.findByRole('tab', { name: 'Zones' }));
    await userEvent.selectOptions(await screen.findByLabelText('Floor of Cocina'), 'planta_alta');
    await waitFor(() => expect(calls.find((c) => c.url === '/api/admin/casa/zone/cocina')?.body).toEqual({ floor: 'planta_alta' }));
    await userEvent.selectOptions(screen.getByLabelText('Merge Cocina with'), 'salon');
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/admin/casa/zone/cocina').at(-1)?.body).toEqual({ zoneId: 'salon' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Zone Salón' })).getByLabelText('Hide'));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/admin/casa/zone/salon').at(-1)?.body).toEqual({ hidden: 1 }));
  });

  it('floors: those from Home Assistant appear and which are outdoor is marked', async () => {
    const calls = mockApi();
    renderAt('/ajustes/casa', admin);
    await userEvent.click(await screen.findByRole('tab', { name: 'Zones' }));
    const sel = await screen.findByLabelText('Floor of Cocina');
    expect([...(sel as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['Planta Baja', 'Planta Alta', 'Exterior']);
    expect(screen.getByLabelText('Exterior is outdoors')).toBeChecked();
    await userEvent.click(screen.getByLabelText('Planta Baja is outdoors'));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/admin/settings')?.body).toEqual({ casaOutdoor: ['exterior', 'planta_baja'] }));
  });

  it('quick access: ticked on the card of any device (besides its type)', async () => {
    const calls = mockApi();
    renderAt('/ajustes/casa', admin);
    await userEvent.click(await screen.findByRole('button', { name: /^Centro/ }));
    await userEvent.click(screen.getByLabelText('Quick access on Home'));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/admin/settings')?.body).toEqual({ casaQuick: ['lights-off', 'switch.luz_centro_salon'] }));
  });

  it('Home tab: quick access, rooms view and horizontal Server & Docker bar option', async () => {
    const calls = mockApi();
    renderAt('/ajustes/casa', admin);
    await userEvent.click(await screen.findByRole('tab', { name: 'Home' }));
    expect(await screen.findByText(/tick it in Devices/)).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText('Turn off lights'));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/admin/settings')?.body).toEqual({ casaQuick: [] }));
    await userEvent.click(screen.getByLabelText(/Horizontal bar/));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT' && c.url === '/api/admin/settings').at(-1)?.body).toEqual({ casaServerSummaryView: 'horizontal', casaShowServerSummary: true }));
  });

  it('energy: one field per sensor and the kWh price', async () => {
    const calls = mockApi();
    renderAt('/ajustes/casa', admin);
    await userEvent.click(await screen.findByRole('tab', { name: 'Energy' }));
    expect(await screen.findByPlaceholderText('sensor.solarman_battery_soc')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Car · charger power'), 'sensor.wallbox_power');
    await userEvent.type(screen.getByLabelText('Price per kWh'), '0,25');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/admin/settings')?.body).toEqual({ casaEnergy: { evW: 'sensor.wallbox_power' }, kwhPrice: 0.25 }));
  });
});

