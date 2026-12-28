import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { ServerRoutes } from '../src/pages/server/ServerLayout';
import { DockerRoutes } from '../src/pages/docker/DockerLayout';
import { Placeholder } from '../src/pages/Placeholder';
import { MockWS } from './live-mock';
import { resetLive } from '../src/live/useLive';

const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'auto', totpEnabled: true, seerrUserId: null };
const family: PublicUser = { ...admin, id: 2, role: 'family', totpEnabled: false };

function renderAt(path: string, user: PublicUser) {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ available: true, containers: [] }), { status: 200 }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/servidor/*" element={<ServerRoutes user={user} />} />
          <Route path="/docker/*" element={<DockerRoutes user={user} />} />
          <Route path="*" element={<Placeholder title="Not found" note="This page does not exist." />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => { MockWS.instances = []; vi.stubGlobal('WebSocket', MockWS); resetLive(); });
afterEach(() => vi.unstubAllGlobals());

describe('Docker routes', () => {
  it('/docker/contenedores shows the list with the Docker title', async () => {
    renderAt('/docker/contenedores', admin);
    expect(screen.getByRole('heading', { name: 'Docker' })).toBeInTheDocument();
    const tabs = screen.getByRole('navigation', { name: 'Docker sections' });
    expect(within(tabs).getByRole('link', { name: 'Containers' })).toHaveAttribute('aria-current', 'page');
  });
  it('the old Server routes (containers, projects and space) do not redirect and say Not found', () => {
    for (const p of ['contenedores', 'proyectos', 'espacio'].map((n) => `/servidor/${n}`)) {
      const r = renderAt(p, admin);
      expect(screen.getByText('Not found')).toBeInTheDocument();
      r.unmount();
    }
  });
  it('a bare /docker redirects to Containers', () => {
    renderAt('/docker', admin);
    expect(screen.getByRole('navigation', { name: 'Docker sections' })).toBeInTheDocument();
    expect(screen.queryByText('Not found')).toBeNull();
  });
  it('family on /docker/proyectos, /docker/despliegues, /docker/espacio and /docker/redes sees Not found and has no such tabs', () => {
    for (const p of ['/docker/proyectos', '/docker/despliegues', '/docker/espacio', '/docker/redes']) {
      const r = renderAt(p, family);
      expect(screen.getByText('Not found')).toBeInTheDocument();
      const tabs = screen.getByRole('navigation', { name: 'Docker sections' });
      expect(within(tabs).queryByRole('link', { name: 'Projects' })).toBeNull();
      expect(within(tabs).queryByRole('link', { name: 'Deploys' })).toBeNull();
      expect(within(tabs).queryByRole('link', { name: 'Space' })).toBeNull();
      expect(within(tabs).queryByRole('link', { name: 'Networks' })).toBeNull();
      r.unmount();
    }
  });
  const linkText = (el: HTMLElement) =>
    Array.from(el.childNodes)
      .filter((n) => !(n instanceof HTMLElement && n.getAttribute('aria-hidden') === 'true'))
      .map((n) => n.textContent)
      .join('')
      .trim();

  it('admin sees the Containers, Projects, Deploys, Space and Networks tabs', () => {
    renderAt('/docker/contenedores', admin);
    const tabs = screen.getByRole('navigation', { name: 'Docker sections' });
    expect(within(tabs).getAllByRole('link').map(linkText)).toEqual(['Containers', 'Projects', 'Deploys', 'Space', 'Networks']);
  });
  it('Server has the Summary, Disks and RAID and Monitors tabs', () => {
    renderAt('/servidor', admin);
    const tabs = screen.getByRole('navigation', { name: 'Server sections' });
    expect(within(tabs).getAllByRole('link').map(linkText)).toEqual(['Summary', 'Disks and RAID', 'Monitors']);
  });
});
