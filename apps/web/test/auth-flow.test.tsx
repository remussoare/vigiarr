import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from '../src/App';

type Route = { status: number; body?: unknown };
function mockApi(routes: Record<string, Route | Route[]>) {
  const calls: { url: string; body?: unknown }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ url: key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    let r = routes[key];
    if (Array.isArray(r)) r = r.length > 1 ? r.shift()! : r[0];
    if (!r) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  });
  return calls;
}

function renderApp(path = '/') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></QueryClientProvider>);
}

afterEach(() => vi.unstubAllGlobals());

describe('sign-in', () => {
  it('with no users it shows “Create administrator”', async () => {
    mockApi({ 'GET /api/setup/status': { status: 200, body: { needsSetup: true } } });
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Create administrator' })).toBeInTheDocument();
  });

  it('after creating the administrator it moves on to setting up two-factor', async () => {
    mockApi({
      'GET /api/setup/status': [{ status: 200, body: { needsSetup: true } }, { status: 200, body: { needsSetup: false } }],
      'GET /api/me': { status: 403, body: { error: 'totp_required' } },
      'POST /api/setup': { status: 201, body: {} },
      'POST /api/auth/login': { status: 200, body: { next: 'totp_setup' } },
      'POST /api/auth/totp/setup': { status: 200, body: { otpauthUrl: 'otpauth://totp/Vigiarr:admin?secret=ABC&issuer=Vigiarr', qrDataUrl: 'data:image/png;base64,AAAA' } },
    });
    renderApp();
    await userEvent.type(await screen.findByLabelText('Username'), 'admin');
    await userEvent.type(screen.getByLabelText('Password'), 'contraseña-admin-1');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByAltText('QR code for the authenticator app')).toBeInTheDocument();
  });

  it('admin without two-factor: after login it shows the QR', async () => {
    mockApi({
      'GET /api/setup/status': { status: 200, body: { needsSetup: false } },
      'GET /api/me': { status: 401, body: { error: 'unauthenticated' } },
      'POST /api/auth/login': { status: 200, body: { next: 'totp_setup' } },
      'POST /api/auth/totp/setup': { status: 200, body: { otpauthUrl: 'otpauth://totp/Vigiarr:admin?secret=ABC&issuer=Vigiarr', qrDataUrl: 'data:image/png;base64,AAAA' } },
    });
    renderApp();
    await userEvent.type(await screen.findByLabelText('Username'), 'admin');
    await userEvent.type(screen.getByLabelText('Password'), 'contraseña-admin-1');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByAltText('QR code for the authenticator app')).toBeInTheDocument();
    expect(screen.getByText(/Scan it with your authenticator app/)).toBeInTheDocument();
  });

  it('wrong code shows the error', async () => {
    mockApi({
      'GET /api/setup/status': { status: 200, body: { needsSetup: false } },
      'GET /api/me': { status: 403, body: { error: 'totp_required' } },
      'POST /api/auth/totp/verify': { status: 401, body: { error: 'invalid_code' } },
    });
    renderApp();
    await userEvent.type(await screen.findByLabelText('6-digit code'), '000000');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByText('Wrong code')).toBeInTheDocument();
  });

  it('signed-in user sees the app', async () => {
    mockApi({
      'GET /api/setup/status': { status: 200, body: { needsSetup: false } },
      'GET /api/me': { status: 200, body: { id: 2, username: 'ana', role: 'family', theme: 'auto', totpEnabled: false, seerrUserId: null } },
    });
    renderApp();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Hello, Ana' })).toBeInTheDocument());
  });

  it('signing out in My account returns to the sign-in screen', async () => {
    const ana = { id: 2, username: 'ana', role: 'family', theme: 'auto', totpEnabled: false, seerrUserId: null };
    mockApi({
      'GET /api/setup/status': { status: 200, body: { needsSetup: false } },
      'GET /api/me': [{ status: 200, body: ana }, { status: 401, body: { error: 'unauthenticated' } }],
      'GET /api/account/sessions': { status: 200, body: [{ id: 's1', current: true, userAgent: null, ip: '192.168.1.5', lastSeenAt: 0 }] },
      'POST /api/auth/logout': { status: 204 },
    });
    renderApp('/cuenta');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out on this device' }));
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('on mobile, “More” leads to My account and, for the admin, to Settings', async () => {
    mockApi({
      'GET /api/setup/status': { status: 200, body: { needsSetup: false } },
      'GET /api/me': { status: 200, body: { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null } },
    });
    renderApp('/mas');
    const main = within(await screen.findByRole('main'));
    expect(await main.findByRole('link', { name: /My account/ })).toHaveAttribute('href', '/cuenta');
    expect(main.getByRole('link', { name: /Settings/ })).toHaveAttribute('href', '/ajustes');
    expect(main.getByRole('button', { name: /Sign out/ })).toBeInTheDocument();
  });
});
