import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AutomationRule, PublicUser } from '@vigiarr/shared';
import { SettingsRoutes } from '../src/pages/settings/SettingsLayout';
import casaState from './fixtures/casa-state.json';

export const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };

export const baseRule = (p: Partial<AutomationRule> & Pick<AutomationRule, 'id' | 'name'>): AutomationRule => ({
  description: '',
  category: 'casa',
  enabled: true,
  cooldownMinutes: 0,
  triggers: [{ domain: 'casa', event: 'everyone_left' }],
  conditions: [],
  actions: [],
  triggerCount: 0,
  createdAt: 0,
  updatedAt: 1,
  ...p,
});

export interface ApiCall { key: string; body?: any }

/** Fake editor API: rules, the fixture's Home catalog and containers. */
export function mockApi(opts: { rules?: AutomationRule[]; saveError?: { status: number; error: string }; containers?: string[]; cleanuparr?: boolean } = {}) {
  const calls: ApiCall[] = [];
  const rules = opts.rules ?? [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (key === 'GET /api/admin/rules') return json(rules);
    if (key === 'GET /api/admin/rules/templates') return json([]);
    if (key === 'GET /api/admin/rules/ai-status') return json({ activeProvider: 'offline', configured: false, model: '' });
    if (key === 'GET /api/casa') return json(casaState);
    if (key === 'GET /api/admin/casa/devices') return json({ devices: Object.values((casaState as any).devices).map((d: any) => ({ id: d.id, name: d.name })) });
    if (key === 'GET /api/admin/casa/sensors') return json({ sensors: [{ id: 'sensor.temp_salon', name: 'Temperatura salón', state: '21.5', unit: '°C' }, { id: 'sensor.puerta', name: 'Puerta', state: 'on', unit: null }] });
    if (key === 'GET /api/admin/rules/capabilities') return json({ cleanuparr: opts.cleanuparr === true });
    if (key === 'GET /api/server/containers') return json({ containers: (opts.containers ?? ['jellyfin', 'radarr']).map((name) => ({ name })) });
    if (key === 'POST /api/admin/rules/test') return json({ results: body.rule.actions.map((a: any) => ({ label: a.type === 'ntfy' ? 'Send via ntfy' : 'Send a Telegram message', ok: true, detail: 'Done' })) });
    if (key === 'POST /api/admin/rules') return opts.saveError ? json({ error: opts.saveError.error }, opts.saveError.status) : json(body.rule);
    if (key.startsWith('DELETE /api/admin/rules/')) return json({ ok: true });
    return json({ error: 'not_found' }, 404);
  });
  return calls;
}

export function renderAt(path: string, state?: unknown) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[{ pathname: path, state }]}>
        <Routes>
          <Route path="/" element={<div>Inicio</div>} />
          <Route path="/ajustes/*" element={<SettingsRoutes user={admin} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

export const casaDevices = (casaState as any).devices as Record<string, any>;
