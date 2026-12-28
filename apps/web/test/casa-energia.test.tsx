import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { Energia } from '../src/pages/casa/Energia';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';
import casaState from './fixtures/casa-state.json';
import energyNow from './fixtures/energy-now.json';
import energyDay from './fixtures/energy-day.json';
import energyWeek from './fixtures/energy-week.json';
import energyBattery from './fixtures/energy-battery.json';
import energyTemps from './fixtures/energy-temps.json';

const family: PublicUser = { id: 2, username: 'ana', role: 'family', theme: 'grafito', totpEnabled: false, seerrUserId: null };

function mockApi(over: { now?: unknown; ev?: unknown; day?: unknown; state?: unknown } = {}) {
  vi.stubGlobal('fetch', async (url: string) => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url === '/api/casa') return json(over.state ?? casaState);
    if (url === '/api/casa/energy/now') return json(over.now ?? energyNow);
    if (url === '/api/casa/energy/day') return json(over.day ?? energyDay);
    if (url === '/api/casa/energy/week') return json(energyWeek);
    if (url === '/api/casa/energy/battery') return json(energyBattery);
    if (url === '/api/casa/energy/temps') return json(energyTemps);
    if (url.startsWith('/api/casa/energy/ev')) return json(over.ev ?? { configured: false });
    return new Response('{}', { status: 404 });
  });
}
const renderEnergia = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><Energia user={family} /></MemoryRouter>
    </QueryClientProvider>,
  );
const flow = (c: HTMLElement, id: string) => [...c.querySelectorAll(`path[data-flow="${id}"]`)];

const NOW = energyNow as Record<string, any>;
const chargingNow = () => ({
  ...NOW,
  batW: -3225,
  flows: { ...NOW.flows, batToInv: 0, invToBat: 3225, pvToInv: 4400 },
  active: { ...NOW.active, batToInv: false, invToBat: true, pvToInv: true },
});

beforeEach(() => {
  MockWS.instances = [];
  vi.stubGlobal('WebSocket', MockWS);
});
afterEach(() => {
  resetLive();
  vi.unstubAllGlobals();
});

describe('Energy page', () => {
  it('negative batW: the battery→inverter flow is not active and the inverter→battery one is', async () => {
    mockApi({ now: chargingNow() });
    const { container } = renderEnergia();
    await screen.findByText('Solar status');
    await screen.findByText(/3\.2\d kW · charging/);
    expect(flow(container, 'batToInv').every((p) => !p.classList.contains('on'))).toBe(true);
    expect(flow(container, 'invToBat').every((p) => p.classList.contains('on'))).toBe(true);
    expect(flow(container, 'pvToInv').every((p) => p.classList.contains('on'))).toBe(true);
    expect(flow(container, 'gridToInv').some((p) => p.classList.contains('on'))).toBe(false);
  });

  it('with the battery delivering, it is battery→inverter that moves (and house receives)', async () => {
    mockApi();
    const { container } = renderEnergia();
    await screen.findByText('2.77 kW · discharging');
    expect(flow(container, 'batToInv').every((p) => p.classList.contains('on'))).toBe(true);
    expect(flow(container, 'invToBat').some((p) => p.classList.contains('on'))).toBe(false);
    expect(flow(container, 'invToHome').every((p) => p.classList.contains('on'))).toBe(true);
    expect(flow(container, 'invToEv').some((p) => p.classList.contains('on'))).toBe(false);
  });

  it('Solar, Home, Grid, Battery and Car labels with their values', async () => {
    mockApi();
    const { container } = renderEnergia();
    await screen.findByText('2.77 kW · discharging');
    const label = (k: string) => [...container.querySelectorAll('.hl')].find((e) => e.querySelector('.k')?.textContent === k)!;
    expect(label('Solar')).toHaveTextContent('0 W');
    expect(label('Home')).toHaveTextContent('2.59 kW');
    expect(label('Grid')).toHaveTextContent('0 W');
    expect(label('Battery')).toHaveTextContent('58%');
    expect(label('Battery')).toHaveTextContent('2.77 kW · discharging');
    expect(label('Car')).toHaveTextContent('no charger');
  });

  it('the blocks appear in the sketch order', async () => {
    mockApi();
    renderEnergia();
    await screen.findByText('2.77 kW · discharging');
    const order = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'));
    expect(order).toEqual(['Solar status', 'Where the energy came from today', 'Last 7 days', 'Today', 'Using now', 'Battery today', 'Temperatures', 'Car charging']);
    const hoy = screen.getByRole('region', { name: 'Today' });
    expect(within(hoy).getByText('Production').closest('tr')).toHaveTextContent('14.2 kWh');
    expect(within(hoy).getByText('Bought from the grid').closest('tr')).toHaveTextContent('€2.24');
    expect(screen.getByRole('region', { name: 'Last 7 days' }).querySelectorAll('.bd')).toHaveLength(7);
  });

  it('car not configured: empty state that explains what to do', async () => {
    mockApi();
    renderEnergia();
    expect(await screen.findByText(/There is no charger yet\. Once you add it to Home Assistant, choose it in Settings › Home/)).toBeInTheDocument();
  });

  it('with charger: sessions, cost and savings', async () => {
    mockApi({ ev: { configured: true, range: 'month', sessions: [{ from: 1760400000000, to: 1760420000000, kwh: 14.6, solarPct: 100, cost: 0, saving: 5.8 }], total: { kwh: 14.6, cost: 0, saving: 5.8, solarPct: 100 } } });
    renderEnergia();
    const pane = await screen.findByRole('region', { name: 'Car charging' });
    expect(await within(pane).findByText('100% solar')).toBeInTheDocument();
    expect(within(pane).getByRole('button', { name: 'Year' })).toBeInTheDocument();
  });

  it('non-numeric values: “—”, never NaN or a false 0 or flows', async () => {
    const dead = {
      ...NOW, pv1W: null, pv2W: null, pvW: null, batSoc: null, batW: null, gridW: null, loadW: null, invW: null, restW: null, consumers: [],
      flows: { pvToInv: 0, batToInv: 0, invToBat: 0, gridToInv: 0, invToGrid: 0, invToHome: 0, invToEv: 0 },
      active: { pvToInv: false, batToInv: false, invToBat: false, gridToInv: false, invToGrid: false, invToHome: false, invToEv: false },
    };
    mockApi({ now: dead, day: { ...energyDay, production: null, pv1: null, pv2: null, consumption: null, bought: null, cost: null, sold: null, saving: null, batteryIn: null, batteryOut: null, inverterKwh: null, selfSufficiency: null, origin: null } });
    const { container } = renderEnergia();
    await screen.findByText('Solar status');
    await screen.findByText('No data for today yet.');
    const lab = (k: string) => [...container.querySelectorAll('.hl')].find((e) => e.querySelector('.k')?.textContent === k)!;
    for (const k of ['Solar', 'Home', 'Grid', 'Battery']) expect(lab(k).querySelector('b')).toHaveTextContent('—');
    expect(container.querySelectorAll('.hsvg .flow.on')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/NaN|undefined/);
    const hoy = screen.getByRole('region', { name: 'Today' });
    expect(within(hoy).getByText('Production').closest('tr')).toHaveTextContent('—');
  });
});
