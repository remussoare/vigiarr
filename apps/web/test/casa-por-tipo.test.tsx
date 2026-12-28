import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PorTipo, type PorTipoId } from '../src/pages/casa/PorTipo';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';
import casaState from './fixtures/casa-state.json';

interface Call { method: string; url: string; body?: any }
function mockApi(state: unknown = casaState) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === '/api/casa') return new Response(JSON.stringify(state), { status: 200 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  return calls;
}
const renderTipo = (type: PorTipoId) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><PorTipo type={type} /></MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  MockWS.instances = [];
  vi.stubGlobal('WebSocket', MockWS);
});
afterEach(() => {
  resetLive();
  vi.unstubAllGlobals();
});

describe('views by type', () => {
  it('Lights: tiles by floor, without repeating the ones that are on; on top only the icon with how many there are', async () => {
    const calls = mockApi();
    renderTipo('luces');
    await screen.findByRole('heading', { name: 'Lights' });
    const sections = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'));
    expect(sections).toEqual(['Planta Baja', 'Planta Alta', 'Exterior']);
    expect(screen.getByLabelText('1 light on')).toHaveTextContent('1');
    const baja = screen.getByRole('region', { name: 'Planta Baja' });
    expect(within(baja).getAllByRole('button').length).toBe(6); // Salón 4 + Cocina 2
    expect(within(baja).getAllByRole('button').every((b) => b.classList.contains('tile'))).toBe(true);
    expect(screen.getAllByRole('button', { name: /Comedor/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: /Turn off all/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/casa/lights/off')).toBe(true));
  });

  it('Blinds: by floor, with Lower all / Raise all; the garage is not here (it goes in Security)', async () => {
    const calls = mockApi();
    renderTipo('persianas');
    await screen.findByRole('heading', { name: 'Blinds' });
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Planta Baja', 'Planta Alta']);
    expect(screen.queryByText(/gar(aje|age)/i)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Lower all/ }));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/casa/action' && c.body.action === 'close')).toHaveLength(Object.values(casaState.devices).filter((d) => d.kind === 'blind').length));
    expect(calls.find((c) => c.url === '/api/casa/action')?.body.entityId).toMatch(/^cover\./);
  });

  it('Climate: all the climates', async () => {
    mockApi();
    renderTipo('clima');
    await screen.findByRole('heading', { name: 'Climate' });
    const names = Object.values(casaState.devices).filter((d) => d.kind === 'climate').map((d) => d.name).sort();
    expect(names.length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label')).sort()).toEqual(names);
    expect(screen.getAllByRole('button', { name: /Raise temperature/ }).length).toBe(Object.values(casaState.devices).filter((d) => d.kind === 'climate').length);
  });

  it('Security: only what detects something; the motion of a camera goes over its image and the rest on top with the garage', async () => {
    const st = structuredClone(casaState) as any;
    st.devices['binary_sensor.calle_motion_alarm'].state = 'on';
    st.devices['binary_sensor.salon'] = { ...st.devices['binary_sensor.salon'], available: true, state: 'on' };
    mockApi(st);
    renderTipo('seguridad');
    await screen.findByRole('heading', { name: 'Security' });
    const top = screen.getByRole('region', { name: 'Now' });
    expect(within(top).getByRole('button', { name: /Shelly Puerta Entrada/ })).toBeInTheDocument();
    expect(within(top).getByText(/Movimiento Salón/)).toBeInTheDocument();
    expect(within(top).queryByText(/Calle/)).toBeNull();
    expect(screen.queryByText('sin conexión')).toBeNull();
    expect(screen.queryByText(/Sin movimiento/)).toBeNull();
    const cams = screen.getByRole('region', { name: 'Cameras' });
    const calle = within(cams).getByRole('button', { name: /View Calle larger/ }).closest('figure')!;
    expect(within(calle as HTMLElement).getByTitle('Motion')).toBeInTheDocument();
    await userEvent.click(within(cams).getByRole('button', { name: /View Calle larger/ }));
    expect(await screen.findByRole('dialog', { name: 'Calle' })).toBeInTheDocument();
  });

  it('with no floors marked as outdoor there is no Outdoor/Indoor filter', async () => {
    const st = structuredClone(casaState) as any;
    for (const f of st.floors) f.outdoor = false;
    mockApi(st);
    renderTipo('seguridad');
    await screen.findByRole('heading', { name: 'Security' });
    expect(screen.queryByRole('tab', { name: 'Exterior' })).toBeNull();
  });

  it('Security with nothing detecting: only the garage on top', async () => {
    mockApi();
    renderTipo('seguridad');
    await screen.findByRole('heading', { name: 'Security' });
    const top = screen.getByRole('region', { name: 'Now' });
    expect(within(top).getAllByRole('button').length).toBe(1);
    expect(within(top).getByText(/Nothing detecting/)).toBeInTheDocument();
  });
});
