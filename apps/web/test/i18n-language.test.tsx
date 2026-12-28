import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { PublicUser } from '@vigiarr/shared';
import { App } from '../src/App';
import { Appearance } from '../src/pages/settings/Appearance';
import { Rail } from '../src/layout/Rail';
import { LanguageProvider } from '../src/i18n/LanguageProvider';
import { useFormat } from '../src/i18n/useFormat';
import i18n from '../src/i18n';
import { setTestLanguage } from './i18n-helpers';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };

function mockFetch(opts: { language: 'en' | 'es'; needsSetup?: boolean; me?: unknown }) {
  const calls: { key: string; body?: any }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (key === 'GET /api/setup/status') return json({ needsSetup: opts.needsSetup ?? false, language: opts.language });
    if (key === 'GET /api/me') return opts.me ? json(opts.me) : json({ error: 'unauthenticated' }, 401);
    if (key === 'GET /api/admin/settings') return json({ language: opts.language, defaultTheme: 'auto', defaultMenu: 'abierto', defaultContainersView: 'filas' });
    if (key === 'PUT /api/admin/settings') return json({ ...body });
    return json({ error: 'not_found' }, 404);
  });
  return calls;
}
const qcNew = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

afterEach(() => vi.unstubAllGlobals());

describe('panel language', () => {
  it('the sign-in screen comes out directly in the language of /setup/status (without going through English)', async () => {
    mockFetch({ language: 'es' });
    render(<QueryClientProvider client={qcNew()}><MemoryRouter><App /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByRole('button', { name: 'Entrar' })).toBeInTheDocument();
    expect(screen.queryByText('Sign in')).toBeNull();
  });

  it("with language “en” the sign-in comes out in English", async () => {
    mockFetch({ language: 'en' });
    render(<QueryClientProvider client={qcNew()}><MemoryRouter><App /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('the test helper allows rendering a component in Spanish', async () => {
    await setTestLanguage('es');
    render(<QueryClientProvider client={qcNew()}><MemoryRouter><Rail user={admin} /></MemoryRouter></QueryClientProvider>);
    expect(screen.getByRole('navigation', { name: 'Menú principal' })).toBeInTheDocument();
    expect(screen.getByLabelText('Ajustes')).toBeInTheDocument();
  });

  it('Settings > Appearance: the “Language” selector saves the setting and changes the whole web app instantly', async () => {
    const calls = mockFetch({ language: 'en', me: admin });
    render(
      <QueryClientProvider client={qcNew()}>
        <MemoryRouter>
          <LanguageProvider>
            <Rail user={admin} />
            <Appearance me={admin} />
          </LanguageProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const select = await screen.findByRole('combobox', { name: 'Idioma / Language' });
    expect(within(select).getByRole('option', { name: 'English' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Español' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Your theme' })).toBeInTheDocument();
    await userEvent.selectOptions(select, 'es');
    await waitFor(() => expect(calls.find((c) => c.key === 'PUT /api/admin/settings')?.body).toEqual({ language: 'es' }));
    expect(await screen.findByRole('radiogroup', { name: 'Tu tema' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Menú principal' })).toBeInTheDocument();
    expect(i18n.language).toBe('es');
  });
});

describe('useFormat', () => {
  it('formats according to the active language', async () => {
    const d = Date.UTC(2026, 9, 22, 12, 0);
    const en = renderHook(() => useFormat()).result.current;
    expect(en.number(1234.5)).toBe('1,234.5');
    expect(en.dateWith(d, { month: 'long', timeZone: 'UTC' })).toBe('October');
    await setTestLanguage('es');
    const es = renderHook(() => useFormat()).result.current;
    expect(es.number(1234.5)).toBe('1234,5');
    expect(es.dateWith(d, { month: 'long', timeZone: 'UTC' })).toBe('octubre');
    expect(es.lang).toBe('es');
  });
});
