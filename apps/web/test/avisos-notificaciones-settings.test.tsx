import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { PublicUser } from '@vigiarr/shared';
import { SettingsRoutes } from '../src/pages/settings/SettingsLayout';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };
const settings = {
  ntfy: { enabled: false, url: 'https://ntfy.sh', topic: 'vigiarr', minLevel: 'grave' },
  telegram: { enabled: false, botToken: '', chatId: '', minLevel: 'grave' },
  categories: { seguridadCasa: true, mantenimientoCasa: false, docker: true, servidor: true, actualizaciones: false, multimedia: false },
  overrides: { containers: {}, devices: {}, disks: {} },
  thresholds: { diskWarningPercent: 85, diskCriticalPercent: 95, batteryWarningPercent: 15, batteryCriticalPercent: 5, ramCriticalPercent: 95, cpuWarningPercent: 92 },
  gracePeriods: { containerDowntimeMinutes: 2, resourceSpikeMinutes: 3 },
  notifyResolution: true,
  quietHoursEnabled: false,
  quietHoursStart: '23:00',
  quietHoursEnd: '07:00',
  bypassQuietForCritical: true,
};

function renderAt(path: string) {
  const calls: { method: string; url: string; body?: any }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const json = (d: unknown) => new Response(JSON.stringify(d), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url === '/api/admin/notifications') return json(method === 'PUT' ? body : settings);
    if (url === '/api/server/containers') return json({ containers: [] });
    if (url === '/api/casa') return json({ devices: {} });
    if (url === '/api/server/now') return json({});
    if (url === '/api/admin/rules/capabilities') return json({ cleanuparr: true });
    return json({});
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/ajustes/*" element={<SettingsRoutes user={admin} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('Settings › Alerts and Notifications', () => {
  it('Alerts: thresholds (also RAM and CPU), grace and exceptions; no channels', async () => {
    renderAt('/ajustes/avisos');
    expect(await screen.findByLabelText('RAM (%)')).toHaveValue(95);
    expect(screen.getByLabelText('CPU (%)')).toHaveValue(92);
    expect(screen.getByText(/Priority exceptions/)).toBeInTheDocument();
    expect(screen.queryByText(/Telegram \(notification bot/)).toBeNull();
  });

  it('Notifications: channels and “What is sent”; no thresholds', async () => {
    renderAt('/ajustes/notificaciones');
    expect(await screen.findByText(/Telegram \(notification bot/)).toBeInTheDocument();
    expect(screen.getByText('What is sent')).toBeInTheDocument();
    expect(screen.queryByLabelText('RAM (%)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
  });

  it('saves by itself when a value changes, without a button', async () => {
    const calls = renderAt('/ajustes/avisos');
    const cpu = await screen.findByLabelText('CPU (%)');
    await userEvent.clear(cpu);
    await userEvent.type(cpu, '88');
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').at(-1)?.body.thresholds.cpuWarningPercent).toBe(88), { timeout: 3000 });
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('Notifications: Cleanuparr alerts and downloads with their switch and level (factory values) and they save by themselves', async () => {
    const calls = renderAt('/ajustes/notificaciones');
    const group = await screen.findByRole('region', { name: 'Cleanuparr and downloads alerts' });
    expect(await screen.findByText('Cleanuparr connected')).toBeInTheDocument();
    const level = (title: string) => within(within(group).getByRole('radiogroup', { name: `Level of ${title}` })).getAllByRole('radio').find((r) => r.getAttribute('aria-checked') === 'true')!.textContent;
    expect(level('Removed downloads')).toBe('Standard');
    expect(level('Cleaned downloads')).toBe('Muted');
    expect(level('Strikes')).toBe('Muted');
    expect(level('Failed download')).toBe('Vital');
    expect(level('Client or Arr not responding')).toBe('Vital');
    expect(level('Failed Cleanuparr job')).toBe('Standard');
    expect(level('Orphan files')).toBe('Standard');
    expect(within(group).getAllByRole('switch').every((sw) => sw.getAttribute('aria-checked') === 'true')).toBe(true);
    await userEvent.click(within(group).getByRole('switch', { name: 'Alert about: Strikes' }));
    await userEvent.click(within(within(group).getByRole('radiogroup', { name: 'Level of Removed downloads' })).getByRole('radio', { name: 'Muted' }));
    await waitFor(() => {
      const body = calls.filter((c) => c.method === 'PUT').at(-1)?.body;
      expect(body?.mediaAlerts.strikes.enabled).toBe(false);
      expect(body?.mediaAlerts.removed.level).toBe('silenciado');
      expect(body?.mediaAlerts.failed).toEqual({ enabled: true, level: 'vital' });
    }, { timeout: 3000 });
  });
});
