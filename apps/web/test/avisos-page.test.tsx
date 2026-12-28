import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setTestLanguage } from './i18n-helpers';
import { AvisosPage } from '../src/pages/avisos/AvisosPage';
import type { AlertsSummary } from '@vigiarr/shared';

const mockSummary: AlertsSummary = {
  total: 3,
  criticos: 1,
  graves: 1,
  avisos: 1,
  info: 0,
  alerts: [
    {
      id: 'casa-moisture-kitchen',
      level: 'critico',
      source: 'casa',
      title: '¡Fuga de agua detectada!',
      detail: 'El sensor "Fuga Cocina" ha detectado humedad o inundación.',
      timestamp: Date.now() - 60_000,
      icon: 'water_damage',
      href: '/casa/seguridad',
      actionLabel: 'Ver seguridad',
    },
    {
      id: 'server-disk-root',
      level: 'grave',
      source: 'servidor',
      title: 'Disco / casi lleno',
      detail: 'El disco raíz está al 92% de capacidad.',
      timestamp: Date.now() - 120_000,
      icon: 'storage',
      href: '/servidor/discos',
      actionLabel: 'Ver discos',
    },
    {
      id: 'docker-exit-test',
      level: 'aviso',
      source: 'docker',
      title: 'Contenedor caído',
      detail: 'El contenedor "plex" se detuvo inesperadamente con código 1.',
      timestamp: Date.now() - 180_000,
      icon: 'error',
      href: '/docker/contenedores',
      actionLabel: 'Ver contenedor',
    },
  ],
};

function renderAvisos(summary: AlertsSummary = mockSummary, user?: { role: string }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const calls: { url: string; method: string; body?: any }[] = [];

  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });

    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

    if (url === '/api/avisos') return json(summary);
    if (url === '/api/avisos/dismiss') return json({ ok: true });
    if (url === '/api/avisos/reset') return json({ ok: true });
    return json({ error: 'not_found' }, 404);
  });

  const utils = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AvisosPage user={user} />
      </MemoryRouter>
    </QueryClientProvider>
  );

  return { ...utils, calls, qc };
}

describe('AlertsPage', () => {
  it('is shown in Spanish when the language is es', async () => {
    await setTestLanguage('es');
    renderAvisos();
    await screen.findByText('¡Fuga de agua detectada!');
    expect(screen.getByRole('heading', { name: 'Avisos' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Críticos 1/ })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Descartar:/ })).toHaveLength(3);
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the alerts and how many there are of each severity', async () => {
    renderAvisos();
    expect(await screen.findByText('¡Fuga de agua detectada!')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Alerts' })).toBeInTheDocument();
    expect(screen.getByText('Disco / casi lleno')).toBeInTheDocument();
    expect(screen.getByText('Contenedor caído')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Critical 1/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Severe 1/ })).toBeInTheDocument();
  });

  it('filters by severity', async () => {
    const user = userEvent.setup();
    renderAvisos();
    await screen.findByText('¡Fuga de agua detectada!');
    await user.click(screen.getByRole('radio', { name: /Critical/ }));
    expect(screen.getByText('¡Fuga de agua detectada!')).toBeInTheDocument();
    expect(screen.queryByText('Disco / casi lleno')).not.toBeInTheDocument();
    expect(screen.queryByText('Contenedor caído')).not.toBeInTheDocument();
  });

  it('filters by source', async () => {
    const user = userEvent.setup();
    renderAvisos();
    await screen.findByText('¡Fuga de agua detectada!');
    await user.click(screen.getByRole('button', { name: /Docker/ }));
    expect(screen.getByText('Contenedor caído')).toBeInTheDocument();
    expect(screen.queryByText('¡Fuga de agua detectada!')).not.toBeInTheDocument();
  });

  it('dismissing an alert calls the API', async () => {
    const user = userEvent.setup();
    const { calls } = renderAvisos();
    await screen.findByText('¡Fuga de agua detectada!');
    const btns = screen.getAllByRole('button', { name: /^Dismiss:/ });
    expect(btns).toHaveLength(3);
    await user.click(btns[0]);
    await waitFor(() => expect(calls.find((c) => c.url === '/api/avisos/dismiss')?.body).toEqual({ id: 'casa-moisture-kitchen' }));
  });

  it('no alerts: all in order', async () => {
    renderAvisos({ total: 0, criticos: 0, graves: 0, avisos: 0, info: 0, alerts: [] });
    expect(await screen.findByText('All clear')).toBeInTheDocument();
  });

  it('groups the disconnected devices into an expandable row', async () => {
    const user = userEvent.setup();
    const off = (n: string) => ({ id: `casa:unavailable:sensor.${n}`, level: 'aviso' as const, source: 'casa' as const, title: `Dispositivo desconectado: ${n}`, subject: n, detail: 'd', timestamp: Date.now(), icon: 'x' });
    renderAvisos({ total: 4, criticos: 0, graves: 0, avisos: 4, info: 0, alerts: [off('Porche'), off('Plantas'), off('Salón'), off('Pasillo')] });
    const group = await screen.findByRole('button', { name: /4 disconnected devices/ });
    expect(screen.queryByText('Dispositivo desconectado: Porche')).toBeNull();
    expect(group).toHaveTextContent('Porche, Plantas, Salón, Pasillo');
    await user.click(group);
    expect(screen.getByText('Dispositivo desconectado: Porche')).toBeInTheDocument();
  });

  it('if a quick action fails, the error is translated (English by default)', async () => {
    const user = userEvent.setup();
    const withAction: AlertsSummary = { ...mockSummary, alerts: [{ ...mockSummary.alerts[2], quickAction: { label: 'Iniciar contenedor', endpoint: '/server/containers/plex/start', method: 'POST' } }] };
    renderAvisos(withAction, { role: 'admin' });
    await user.click(await screen.findByRole('button', { name: /Iniciar contenedor/ }));
    expect(await screen.findByText('It no longer exists')).toBeInTheDocument();
  });

  it('family does not see the admin quick actions', async () => {
    const withAction: AlertsSummary = {
      ...mockSummary,
      alerts: [{ ...mockSummary.alerts[2], quickAction: { label: 'Iniciar contenedor', icon: 'play_arrow', endpoint: '/server/containers/plex/start', method: 'POST' } }],
    };
    const { unmount } = renderAvisos(withAction, { role: 'admin' });
    expect(await screen.findByRole('button', { name: /Iniciar contenedor/ })).toBeInTheDocument();
    unmount();
    renderAvisos(withAction, { role: 'familia' });
    expect(await screen.findByText('Contenedor caído')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Iniciar contenedor/ })).toBeNull();
    // Nor can they dismiss or restore (it would change what the administrator sees)
    expect(screen.queryByRole('button', { name: /^Dismiss:/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Restore dismissed/ })).toBeNull();
  });
});
