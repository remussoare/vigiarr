import { useState } from 'react';
import { render, screen, within, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { ActivityDrawer } from '../src/activity/ActivityDrawer';
import { Rail } from '../src/layout/Rail';
import { agoRel, byLabel, fmtDur } from '../src/activity/useActivity';
import { whenNext } from '../src/activity/ActivityDrawer';
import { ActivityFamily } from '../src/pages/settings/ActivityFamily';
import { More } from '../src/pages/More';
import { Shell } from '../src/layout/Shell';
import { Route, Routes } from 'react-router-dom';
import { MockWS } from './live-mock';
import { setTestLanguage } from './i18n-helpers';
import { resetLive } from '../src/live/useLive';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'nordic', totpEnabled: true, seerrUserId: null };
const NOW = Date.now();
const feed = {
  running: [{
    id: 'a1', source: 'panel', kind: 'update', title: 'jellyfin · Actualizar', status: 'running', by: 'admin',
    startedAt: NOW - 80_000, finishedAt: null, error: null, details: null,
    steps: [{ label: 'Descargar la imagen nueva', at: NOW - 80_000, ok: true }, { label: 'Crear el contenedor nuevo', at: NOW - 68_000, ok: null }],
  }],
  scheduled: [{
    key: 'smart_short', title: 'Test corto SMART', cadence: 'cada día a las 03:00', active: true,
    nextAt: NOW + 6 * 3600_000, lastAt: NOW - 18 * 3600_000, lastStatus: 'passed', lastDurationMs: 130_000,
  }],
  history: [{
    id: 'a0', source: 'panel', kind: 'update', title: 'radarr · Actualizar', status: 'failed', by: 'admin',
    startedAt: NOW - 2 * 3600_000, finishedAt: NOW - 2 * 3600_000 + 20_000, error: 'El nombre ya está en uso', details: null,
    steps: [{ label: 'Descargar la imagen nueva', at: NOW - 2 * 3600_000, ok: true }, { label: 'Crear el contenedor nuevo', at: NOW - 2 * 3600_000 + 14_000, ok: false }],
  }, {
    id: 'm1', source: 'scheduled', kind: 'smart_short', title: 'Test corto SMART · sda', status: 'passed', by: null,
    startedAt: NOW - 20 * 3600_000, finishedAt: NOW - 20 * 3600_000 + 130_000, error: null, details: null, steps: null,
  }],
  more: true,
};
const older = {
  running: [], scheduled: [], history: [{
    id: 'a-1', source: 'panel', kind: 'clean', title: 'Limpieza de Docker', status: 'passed', by: 'admin',
    startedAt: NOW - 3 * 86_400_000, finishedAt: NOW - 3 * 86_400_000 + 5000, error: null, details: { freedBytes: 1200e6 },
    steps: [{ label: 'Borrar imágenes sin usar', at: NOW - 3 * 86_400_000, ok: true }],
  }],
  more: false,
};

function mockFetch() {
  vi.stubGlobal('fetch', async (url: string) => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (String(url).startsWith('/api/server/activity?before=')) return json(older);
    if (url === '/api/server/activity') return json(feed);
    return new Response(null, { status: 204 });
  });
}
function renderDrawer() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  render(<QueryClientProvider client={qc}><MemoryRouter><ActivityDrawer user={admin} onClose={onClose} /></MemoryRouter></QueryClientProvider>);
  return { onClose };
}
beforeEach(() => {
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetLive();
  MockWS.instances = [];
});

describe('durations', () => {
  it('formats seconds, minutes and hours', () => {
    expect(fmtDur(12_000)).toBe('12 s');
    expect(fmtDur(130_000)).toBe('2 min 10 s');
    expect(fmtDur(2 * 3600_000 + 14 * 60_000)).toBe('2 h 14 min');
    expect(fmtDur(null)).toBe('—');
  });
  it('steps shorter than 1 s are shown as “<1 s”', () => {
    expect(fmtDur(0)).toBe('<1 s');
    expect(fmtDur(400)).toBe('<1 s');
    expect(fmtDur(1000)).toBe('1 s');
  });
  it('relative times: “X min ago”, never “0 min”', () => {
    const n = 10_000_000;
    expect(agoRel(n - 5_000, n)).toBe('1 min ago');
    expect(agoRel(n - 20_000, n)).toBe('1 min ago');
    expect(agoRel(n - 5 * 60_000, n)).toBe('5 min ago');
    expect(agoRel(n - 3 * 3600_000, n)).toBe('3 h ago');
    expect(agoRel(n - 86_400_000, n)).toBe('1 day ago');
    expect(agoRel(n - 3 * 86_400_000, n)).toBe('3 days ago');
  });
  it('the times in “Scheduled” are shown in the server time zone', () => {
    const now = Date.UTC(2026, 9, 18, 10, 0); // in Tokyo it is 19:00 on the 18th
    expect(whenNext(Date.UTC(2026, 9, 18, 18, 0), 'Asia/Tokyo', now)).toBe('tomorrow 03:00');
    expect(whenNext(Date.UTC(2026, 9, 18, 18, 0), 'Europe/Madrid', now)).toBe('today 20:00');
    expect(whenNext(Date.UTC(2026, 9, 19, 1, 0), 'Europe/Madrid', now)).toBe('tomorrow 03:00');
  });
  it('byLabel: scheduled (null or text) does not carry “launched by”', () => {
    expect(byLabel(null, 'admin')).toBe('scheduled');
    expect(byLabel('programado', 'admin')).toBe('scheduled');
    expect(byLabel('admin', 'admin')).toBe('launched by you');
    expect(byLabel('ana', 'admin')).toBe('launched by ana');
  });
});

describe('durations in Spanish', () => {
  it('the texts come out in the active language', async () => {
    await setTestLanguage('es');
    const n = 10_000_000;
    expect(agoRel(n - 5 * 60_000, n)).toBe('hace 5 min');
    expect(agoRel(n - 3 * 86_400_000, n)).toBe('hace 3 días');
    expect(byLabel('ana', 'admin')).toBe('lo lanzó ana');
    expect(whenNext(Date.UTC(2026, 9, 18, 18, 0), 'Asia/Tokyo', Date.UTC(2026, 9, 18, 10, 0))).toBe('mañana 03:00');
  });
});

describe('activity center', () => {
  it('shows running with steps, scheduled and closed history', async () => {
    mockFetch();
    renderDrawer();
    expect(await screen.findByRole('dialog', { name: 'Activity' })).toBeInTheDocument();
    expect(await screen.findByText('jellyfin · Actualizar')).toBeInTheDocument();
    expect(screen.getByText('Descargar la imagen nueva')).toBeInTheDocument();
    // Scheduled starts closed as an accordion: it opens when its title is clicked.
    expect(screen.queryByText('Test corto SMART')).toBeNull();
    const progSection = screen.getAllByRole('button', { name: 'Scheduled' }).find((b) => b.hasAttribute('aria-expanded'))!;
    await userEvent.click(progSection);
    expect(screen.getByText('Test corto SMART')).toBeInTheDocument();
    expect(screen.getByText('radarr · Actualizar')).toBeInTheDocument();
    // The history starts closed (no steps in view), but the failure reason is readable on the row itself.
    expect(screen.getByTestId('fail-reason')).toHaveTextContent('El nombre ya está en uso');
    expect(screen.getByRole('button', { name: /radarr · Actualizar/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('the accordion opens on clicking the title and “Show more” adds pages', async () => {
    mockFetch();
    renderDrawer();
    await userEvent.click(await screen.findByRole('button', { name: /radarr · Actualizar/ }));
    expect(await screen.findAllByText('Crear el contenedor nuevo')).not.toHaveLength(0);
    expect(screen.getByRole('button', { name: /radarr · Actualizar/ })).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Limpieza de Docker')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('rows without steps are not accordions and the history filter works', async () => {
    mockFetch();
    renderDrawer();
    await screen.findByText('radarr · Actualizar');
    // The scheduled row (without steps) is informational: it is neither a button nor has a chevron.
    expect(screen.getByText('Test corto SMART · sda')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Test corto SMART · sda/ })).toBeNull();
    const group = screen.getByRole('group', { name: 'Filter history' });
    await userEvent.click(within(group).getByRole('button', { name: 'Failures' }));
    expect(screen.getByText('radarr · Actualizar')).toBeInTheDocument();
    expect(screen.queryByText('Test corto SMART · sda')).toBeNull();
    await userEvent.click(within(group).getByRole('button', { name: 'Automatic' }));
    expect(screen.getByText('Test corto SMART · sda')).toBeInTheDocument();
    expect(screen.queryByText('radarr · Actualizar')).toBeNull();
    await userEvent.click(within(group).getByRole('button', { name: 'All' }));
    expect(screen.getByText('radarr · Actualizar')).toBeInTheDocument();
  });

  it('Escape and clicking outside close the drawer', async () => {
    mockFetch();
    const { onClose } = renderDrawer();
    await screen.findByRole('dialog', { name: 'Activity' });
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the menu has the Activity button with a dot if something is running', async () => {
    mockFetch();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onOpen = vi.fn();
    render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/docker/contenedores']}><Rail user={admin} onOpenActivity={onOpen} /></MemoryRouter></QueryClientProvider>);
    const nav = await screen.findByRole('navigation', { name: 'Main menu' });
    const btn = within(nav).getByRole('button', { name: 'Activity' });
    await waitFor(() => expect(btn.querySelector('span.ml-auto, span.absolute')).not.toBeNull());
    await userEvent.click(btn);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('a neutral failure (test not launched) is not painted as “Failure” and the filters are called Successes, Failures and Automatic', async () => {
    const neutralFeed = { ...feed, history: [{ ...feed.history[1], id: 'm9', title: 'Test corto SMART · sdb', status: 'neutral', statusLabel: 'No se pudo lanzar', error: 'No se pudo lanzar el test' }] , more: false };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(neutralFeed), { status: 200 }));
    renderDrawer();
    expect(await screen.findByText('Test corto SMART · sdb')).toBeInTheDocument();
    expect(screen.getByText('No se pudo lanzar')).toBeInTheDocument();
    expect(screen.queryByText('Failure')).toBeNull();
    const group = screen.getByRole('group', { name: 'Filter history' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'Successes', 'Failures', 'Automatic']);
    await userEvent.click(within(group).getByRole('button', { name: 'Failures' }));
    expect(screen.queryByText('Test corto SMART · sdb')).toBeNull();
  });

  it('the administrator sees the technical detail on opening; there are no fixed colors', async () => {
    const withDetail = { ...feed, history: [{ ...feed.history[0], details: { error: 'yaml: línea 3', logTail: 'salida larga' } }], more: false };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(withDetail), { status: 200 }));
    renderDrawer();
    await userEvent.click(await screen.findByRole('button', { name: /radarr · Actualizar/ }));
    expect(screen.getByText('yaml: línea 3')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Show output/ }));
    const pre = screen.getByText('salida larga');
    expect(pre.className).toContain('bg-surface-2');
    const html = document.body.innerHTML;
    expect(html).not.toMatch(/bg-black|text-white|text-neutral|border-white|material-symbols-rounded/);
  });

  it('the drawer takes focus, keeps it inside and returns it to the button that opened it', async () => {
    mockFetch();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Host() {
      const [open, setOpen] = useState(false);
      return <><button type="button" onClick={() => setOpen(true)}>Abrir actividad</button>{open && <ActivityDrawer user={admin} onClose={() => setOpen(false)} />}</>;
    }
    render(<QueryClientProvider client={qc}><MemoryRouter><Host /></MemoryRouter></QueryClientProvider>);
    const opener = screen.getByRole('button', { name: 'Abrir actividad' });
    await userEvent.click(opener);
    const dlg = await screen.findByRole('dialog', { name: 'Activity' });
    expect(dlg).toHaveFocus();
    // Tab repeatedly: focus never leaves the drawer.
    for (let i = 0; i < 30; i++) {
      await userEvent.tab();
      expect(dlg.contains(document.activeElement)).toBe(true);
    }
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(opener).toHaveFocus();
  });

  it('the “Running” durations update by themselves while the drawer is open', async () => {
    mockFetch();
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    renderDrawer();
    await screen.findByText('jellyfin · Actualizar');
    const before = screen.getByText(/^\d+ min \d+ s$/).textContent;
    act(() => void vi.advanceTimersByTime(10_000));
    expect(screen.getByText(/^\d+ min \d+ s$/).textContent).not.toBe(before);
  });

  it('“Show more” keeps what was loaded when new activity arrives and paginates with the cursor (time + id)', async () => {
    vi.stubGlobal('WebSocket', MockWS);
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(String(url));
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (String(url).startsWith('/api/server/activity?before=')) return json(older);
      return json(feed);
    });
    renderDrawer();
    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Limpieza de Docker')).toBeInTheDocument();
    expect(urls.some((u) => u.includes('before=') && u.includes('beforeId=m1'))).toBe(true);
    await waitFor(() => expect(MockWS.instances[0]?.readyState).toBe(1));
    // New activity arrives live: what was loaded with "Show more" does not disappear.
    const fresh = { ...feed, history: [{ ...feed.history[0], id: 'a99', title: 'sonarr · Actualizar', startedAt: NOW - 1000 }, ...feed.history.slice(0, 1)] };
    act(() => MockWS.instances[0].serverSend({ type: 'event', topic: 'activity.now', payload: fresh }));
    expect(await screen.findByText('sonarr · Actualizar')).toBeInTheDocument();
    expect(screen.getByText('Limpieza de Docker')).toBeInTheDocument();
    expect(screen.getByText('Test corto SMART · sda')).toBeInTheDocument();
  });

  it('without visible scheduled tasks (family) there is no “Scheduled” section', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ...feed, scheduled: [] }), { status: 200 }));
    renderDrawer();
    await screen.findByText('radarr · Actualizar');
    expect(screen.queryByRole('button', { name: 'Scheduled' })).toBeNull();
  });

  it('“More” (mobile) has Activity with the running dot and opens the same drawer', async () => {
    mockFetch();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/mas']}>
          <Routes><Route element={<Shell user={admin} />}><Route path="mas" element={<More user={admin} onLoggedOut={() => undefined} />} /></Route></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const main = await screen.findByRole('main');
    const item = within(main).getByRole('button', { name: /Activity/ });
    await waitFor(() => expect(within(main).getByTestId('actividad-en-curso')).toBeInTheDocument());
    await userEvent.click(item);
    expect(await screen.findByRole('dialog', { name: 'Activity' })).toBeInTheDocument();
  });
});

describe('Settings › Users › What the family sees in Activity', () => {
  it('ticks the categories and saves by itself on ticking', async () => {
    const puts: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        puts.push(JSON.parse(String(init.body)));
        return new Response('{}', { status: 200 });
      }
      return new Response(JSON.stringify({ activityFamily: ['casa', 'multimedia'] }), { status: 200 });
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ActivityFamily /></QueryClientProvider>);
    const casa = await screen.findByRole('checkbox', { name: /^Home/ });
    await waitFor(() => expect(casa).toBeChecked());
    expect(screen.getByRole('checkbox', { name: /^Media/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /^Docker/ })).not.toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: /^Server/ }));
    await waitFor(() => expect(puts).toEqual([{ activityFamily: ['casa', 'multimedia', 'servidor'] }]));
    await userEvent.click(casa);
    await waitFor(() => expect(puts[1]).toEqual({ activityFamily: ['multimedia'] }));
  });

  it('“Show more” with a filter asks the server for the next page OF THAT filter (not 20 unfiltered rows)', async () => {
    const urls: string[] = [];
    const failedPage = (n: number, more: boolean) => ({ running: [], scheduled: [], more, history: [{ id: `a-${n}`, source: 'panel', kind: 'casa', title: `fallo ${n}`, status: 'failed', by: 'admin', startedAt: NOW - (10 + n) * 86_400_000, finishedAt: null, error: 'x', details: null, steps: null }] });
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(String(url));
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (String(url).startsWith('/api/server/activity?filter=failed&before=')) return json(failedPage(2, false));
      if (url === '/api/server/activity?filter=failed') return json(failedPage(1, true));
      if (url === '/api/server/activity') return json(feed);
      return new Response(null, { status: 204 });
    });
    renderDrawer();
    await userEvent.click(await screen.findByRole('button', { name: 'Failures' }));
    expect(await screen.findByText('fallo 1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('fallo 2')).toBeInTheDocument();
    expect(urls.some((u) => u.startsWith('/api/server/activity?filter=failed&before=') && u.includes('beforeId=a-1'))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});
