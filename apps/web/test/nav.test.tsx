import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter as Router } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
const MemoryRouter = ({ children, initialEntries }: { children: ReactNode; initialEntries?: string[] }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Router initialEntries={initialEntries}>{children}</Router></QueryClientProvider>
);
import type { PublicUser } from '@vigiarr/shared';
import { Rail } from '../src/layout/Rail';
import { MobileNav } from '../src/layout/MobileNav';
import { Shell } from '../src/layout/Shell';
import { More } from '../src/pages/More';

const user = (role: 'admin' | 'family'): PublicUser => ({ id: 1, username: 'x', role, theme: 'auto', totpEnabled: role === 'admin', seerrUserId: null });

describe('navigation', () => {
  it('family does not see Settings', () => {
    render(<MemoryRouter><Rail user={user('family')} /><MobileNav user={user('family')} /></MemoryRouter>);
    expect(screen.queryByLabelText('Settings')).toBeNull();
  });
  it('admin sees Settings in the side menu', () => {
    render(<MemoryRouter><Rail user={user('admin')} /></MemoryRouter>);
    expect(screen.getByLabelText('Settings')).toBeInTheDocument();
  });
  it('the mobile bar is Home · Energy · Security · Media · More and the active one shows its name', () => {
    render(<MemoryRouter initialEntries={['/multimedia']}><MobileNav user={user('admin')} /></MemoryRouter>);
    const nav = screen.getByRole('navigation', { name: 'Mobile navigation' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((l) => l.getAttribute('aria-label'))).toEqual(['Home', 'Energy', 'Security', 'Media', 'More']);
    expect(within(nav).getByText('Media')).toBeVisible();
    expect(within(nav).queryAllByText('Energy')).toHaveLength(0);
  });
  it('Docker in the side menu leads to /docker/contenedores', () => {
    render(<MemoryRouter><Rail user={user('admin')} /></MemoryRouter>);
    expect(screen.getByLabelText('Docker')).toHaveAttribute('href', '/docker/contenedores');
  });
  it('collapsed side menu keeps other main icons visible while Smart home submenus are open', async () => {
    const store = new Map<string, string>([['vigiarr.menu.desplegado', '0']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    render(<MemoryRouter initialEntries={['/multimedia']}><Rail user={user('admin')} /></MemoryRouter>);
    const nav = screen.getByRole('navigation', { name: 'Main menu' });
    expect(within(nav).getByRole('link', { name: 'Docker' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Lights' })).toBeNull();
    const casaBtn = within(nav).getByRole('button', { name: 'Smart home' });
    await userEvent.click(casaBtn);
    expect(within(nav).getByRole('link', { name: 'Docker' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Lights' })).toBeInTheDocument();
    await userEvent.click(casaBtn);
    expect(within(nav).getByRole('link', { name: 'Docker' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Lights' })).toBeNull();
    vi.unstubAllGlobals();
  });
  it('side menu: no Cameras; “Home” group as an accordion (collapsed by default) with Energy, Lights, Blinds, Climate and Security; Settings below Activity', async () => {
    const store = new Map<string, string>([['vigiarr.menu.desplegado', '1']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    render(<MemoryRouter initialEntries={['/multimedia']}><Rail user={user('admin')} onOpenActivity={() => {}} /></MemoryRouter>);
    const nav = screen.getByRole('navigation', { name: 'Main menu' });
    const links = () => within(nav).getAllByRole('link').map((l) => l.getAttribute('aria-label') ?? '').filter(Boolean);
    expect(links()).not.toContain('Cámaras');
    const casa = within(nav).getByRole('button', { name: 'Smart home' });
    expect(casa).toHaveAttribute('aria-expanded', 'false');
    expect(links()).not.toContain('Lights');
    await userEvent.click(casa);
    expect(casa).toHaveAttribute('aria-expanded', 'true');
    const grupo = ['Energy', 'Lights', 'Blinds', 'Climate', 'Security'];
    expect(links().filter((l) => grupo.includes(l))).toEqual(grupo);
    expect(within(nav).getByRole('link', { name: 'Lights' })).toHaveAttribute('href', '/casa/luces');
    // Settings goes last, after Activity.
    const order = [...nav.querySelectorAll('a,button')].map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim());
    expect(order.indexOf('Settings')).toBeGreaterThan(order.findIndex((t) => t?.includes('Activity')));
    vi.unstubAllGlobals();
  });
  it('the Home group opens by itself if you are on one of its pages', () => {
    const store = new Map<string, string>([['vigiarr.menu.desplegado', '1']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    render(<MemoryRouter initialEntries={['/casa/energia']}><Rail user={user('family')} /></MemoryRouter>);
    const nav = screen.getByRole('navigation', { name: 'Main menu' });
    expect(within(nav).getByRole('button', { name: 'Smart home' })).toHaveAttribute('aria-expanded', 'true');
    expect(within(nav).getByRole('link', { name: 'Energy' })).toHaveAttribute('aria-current', 'page');
    vi.unstubAllGlobals();
  });
  it('More contains Server and Docker and Home by type', () => {
    const { container } = render(<MemoryRouter><More user={user('family')} onLoggedOut={() => undefined} /></MemoryRouter>);
    const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(expect.arrayContaining(['/servidor', '/docker/contenedores', '/avisos', '/casa/luces', '/casa/persianas', '/casa/clima', '/casa/seguridad']));
  });
  it('expandable side menu: names, sub-sections of the current section and collapse', async () => {
    const store = new Map<string, string>();
    store.set('vigiarr.menu.desplegado', '1');
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    render(<MemoryRouter initialEntries={['/docker/contenedores']}><Rail user={{ ...user('admin'), username: 'admin', theme: 'nordic' }} /></MemoryRouter>);
    const nav = screen.getByRole('navigation', { name: 'Main menu' });
    expect(within(nav).getAllByText('Docker').length).toBeGreaterThan(0);
    expect(within(nav).getByRole('link', { name: 'Containers' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(within(nav).getByRole('button', { name: 'Collapse menu' }));
    expect(within(nav).queryAllByText('Docker')).toHaveLength(0);
    expect(within(nav).getByRole('link', { name: 'Docker' })).toBeInTheDocument();
    expect(store.get('vigiarr.menu.desplegado')).toBe('0');
    vi.unstubAllGlobals();
  });
  it('Docker has Containers, Projects, Space and Networks; Server only Overview and Disks & RAID', () => {
    const store = new Map<string, string>();
    store.set('vigiarr.menu.desplegado', '1');
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    const subs = (path: string) => {
      const { unmount } = render(<MemoryRouter initialEntries={[path]}><Rail user={{ ...user('admin'), theme: 'nordic' }} /></MemoryRouter>);
      const nav = screen.getByRole('navigation', { name: 'Main menu' });
      const labels = within(nav).getAllByRole('link').map((l) => (l.textContent || l.getAttribute('aria-label') || '').trim());
      unmount();
      return labels;
    };
    const d = subs('/docker/proyectos');
    const found = d.flatMap((l) => ['Containers', 'Projects', 'Space', 'Networks'].filter((n) => l.endsWith(n)));
    expect(found).toEqual(['Containers', 'Projects', 'Space', 'Networks']);
    expect(d.some((l) => l.includes('Disks & RAID'))).toBe(false);
    const s2 = subs('/servidor');
    expect(s2.some((l) => l.includes('Overview'))).toBe(true);
    expect(s2.some((l) => l.includes('Disks & RAID'))).toBe(true);
    expect(s2.some((l) => l.includes('Containers'))).toBe(false);
    vi.unstubAllGlobals();
  });
  it('family in Docker only sees Containers', () => {
    const store = new Map<string, string>();
    store.set('vigiarr.menu.desplegado', '1');
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    render(<MemoryRouter initialEntries={['/docker/contenedores']}><Rail user={{ ...user('family'), theme: 'nordic' }} /></MemoryRouter>);
    const nav = screen.getByRole('navigation', { name: 'Main menu' });
    expect(within(nav).getByRole('link', { name: 'Containers' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Projects' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Space' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Networks' })).toBeNull();
    vi.unstubAllGlobals();
  });
  it('More has access to Alerts', () => {
    render(<MemoryRouter><More user={user('admin')} onLoggedOut={() => undefined} /></MemoryRouter>);
    expect(screen.getByRole('link', { name: /Alerts/ })).toHaveAttribute('href', '/avisos');
  });
  it('media appears as a sub-section inside settings after connections', () => {
    const store = new Map<string, string>();
    store.set('vigiarr.menu.desplegado', '1');
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    render(<MemoryRouter initialEntries={['/ajustes/multimedia']}><Rail user={{ ...user('admin'), theme: 'nordic' }} /></MemoryRouter>);
    const nav = screen.getByRole('navigation', { name: 'Main menu' });
    const sublinks = within(nav).getAllByRole('link');
    const labels = sublinks.map((l) => l.textContent || l.getAttribute('aria-label') || '');
    expect(labels.some((l) => l.includes('Media'))).toBe(true);
    const conexionesIdx = labels.findIndex((l: string) => l.includes('Connections'));
    const multimediaIdx = labels.length - 1 - [...labels].reverse().findIndex((l: string) => l.includes('Media'));
    expect(multimediaIdx).toBe(conexionesIdx + 1);
    vi.unstubAllGlobals();
  });
  it('the filters panel does not exist in the menu or in the layout', () => {
    const store = new Map<string, string>();
    store.set('vigiarr.menu.desplegado', '1');
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    render(<MemoryRouter initialEntries={['/servidor']}><Shell user={user('admin')} /></MemoryRouter>);
    expect(screen.queryByText('Panel de filtros')).toBeNull();
    expect(screen.queryByLabelText('Mostrar u ocultar panel')).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
    vi.unstubAllGlobals();
  });
});

