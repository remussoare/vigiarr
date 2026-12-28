import { render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser } from '@vigiarr/shared';
import { ActivityDrawer } from '../src/activity/ActivityDrawer';

afterEach(() => vi.unstubAllGlobals());
const admin: PublicUser = { id: 1, username: 'admin', role: 'admin', theme: 'nordic', totpEnabled: true, seerrUserId: null };
const NOW = Date.now();

describe('Activity: notification buttons', () => {
  it('each press states device · action, button, channel, user and rule; the send states the channel with buttons', async () => {
    const feed = {
      running: [], scheduled: [], more: false,
      history: [
        { id: 'a2', source: 'panel', kind: 'casa', title: 'Puerta del garaje · Activar', status: 'passed', by: 'Carlos', startedAt: NOW - 120_000, finishedAt: NOW - 119_000, error: null, steps: null, details: { boton: 'Cerrar puerta', canal: 'Telegram', regla: 'Llaman a la puerta' } },
        { id: 'a1', source: 'panel', kind: 'casa', title: 'Llaman a la puerta', status: 'passed', by: null, startedAt: NOW - 300_000, finishedAt: NOW - 299_000, error: null, steps: null, details: { sub: 'Telegram con foto y 2 botones · regla «Llaman a la puerta»', icon: 'send' } },
      ],
    };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(feed), { status: 200 }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><MemoryRouter><ActivityDrawer user={admin} onClose={() => undefined} /></MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(screen.getAllByTestId('activity-sub')).toHaveLength(2));
    const [press, sent] = screen.getAllByTestId('activity-sub');
    expect(press).toHaveTextContent('Button “Cerrar puerta” · Telegram · rule “Llaman a la puerta”');
    expect(press.closest('div')).toHaveTextContent('Carlos');
    expect(sent).toHaveTextContent('Telegram con foto y 2 botones · regla «Llaman a la puerta»');
    expect(within(sent.closest('div')!).getByText('send')).toBeInTheDocument();
  });
});
