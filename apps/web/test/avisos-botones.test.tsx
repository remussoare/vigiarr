import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AlertItem, AlertsSummary } from '@vigiarr/shared';
import { AvisosPage } from '../src/pages/avisos/AvisosPage';

afterEach(() => vi.unstubAllGlobals());

const base: AlertItem = { id: 'rule:event:timbre:1', level: 'aviso', source: 'casa', title: 'Llaman a la puerta', detail: 'Hay alguien', timestamp: Date.now() - 60_000, icon: 'doorbell' };
const summary = (a: Partial<AlertItem>): AlertsSummary => ({ total: 1, criticos: 0, graves: 0, avisos: 1, info: 0, alerts: [{ ...base, ...a }] });

function renderAvisos(s: AlertsSummary, buttonReply: { status: number; body: unknown } = { status: 200, body: { ok: true, text: '✅ Abierta por Carlos a las 18:03' } }, user?: { role: string }) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url === '/api/avisos') return new Response(JSON.stringify(s));
    if (url.startsWith('/api/avisos/boton/')) return new Response(JSON.stringify(buttonReply.body), { status: buttonReply.status });
    return new Response('{}', { status: 404 });
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><MemoryRouter><AvisosPage user={user} /></MemoryRouter></QueryClientProvider>);
  return calls;
}

describe('Alerts with photo and buttons', () => {
  it('shows the camera photo and the buttons; pressing calls the button API (family too)', async () => {
    const calls = renderAvisos(summary({ photoUrl: '/api/avisos/foto/abc', buttons: [{ id: 'b1', label: 'Abrir puerta' }, { id: 'b2', label: 'Cancelar' }], buttonsExpireAt: Date.now() + 5 * 60_000 }), undefined, { role: 'family' });
    expect(await screen.findByText('Llaman a la puerta')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Camera photo' })).toHaveAttribute('src', '/api/avisos/foto/abc');
    expect(screen.getByText(/Buttons expire in 5 min/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Abrir puerta' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/avisos/boton/b1')).toBe(true));
  });

  it('if the button fails, it says why and can be retried', async () => {
    renderAvisos(summary({ buttons: [{ id: 'b1', label: 'Abrir puerta' }] }), { status: 502, body: { error: 'failed', detail: '❌ No se pudo abrir: Home Assistant no ha respondido' } });
    await userEvent.click(await screen.findByRole('button', { name: 'Abrir puerta' }));
    expect(await screen.findByText(/No se pudo abrir: Home Assistant no ha respondido/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abrir puerta' })).toBeEnabled();
  });

  it('“Already done by X” when someone else got there first', async () => {
    renderAvisos(summary({ buttons: [{ id: 'b1', label: 'Abrir puerta' }] }), { status: 409, body: { error: 'already', detail: 'Ya lo hizo Lucía' } });
    await userEvent.click(await screen.findByRole('button', { name: 'Abrir puerta' }));
    expect(await screen.findByText('Ya lo hizo Lucía')).toBeInTheDocument();
  });

  it('after pressing it shows what was done and, on expiry, that the buttons expired', async () => {
    renderAvisos({ ...summary({ buttons: [{ id: 'b2', label: 'Cerrar puerta' }], buttonsNote: '✅ Abierta por Carlos a las 18:03' }) });
    const row = (await screen.findByText('Llaman a la puerta')).closest('li')!;
    expect(within(row).getByText('✅ Abierta por Carlos a las 18:03')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Cerrar puerta' })).toBeInTheDocument();
  });

  it('expired: no buttons and with the time', async () => {
    renderAvisos(summary({ buttonsNote: 'Los botones caducaron a las 18:12', buttonsExpired: true }));
    expect(await screen.findByText('Los botones caducaron a las 18:12')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Abrir/ })).toBeNull();
  });

  it('the alert links are links, not single-use buttons', async () => {
    renderAvisos(summary({ links: [{ label: 'Ver cámara', url: 'https://a.example/x' }] }));
    const a = await screen.findByRole('link', { name: /Ver cámara/ });
    expect(a).toHaveAttribute('href', 'https://a.example/x');
  });
});
