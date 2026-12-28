import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi } from 'vitest';
import { Connections } from '../src/pages/settings/Connections';

type Conn = { service: string; url: string; apiKeyHint: string | null; lastStatus: 'ok' | 'error' | 'unset'; lastError: string | null; lastCheckedAt: number | null };
const off = (service: string): Conn => ({ service, url: '', apiKeyHint: null, lastStatus: 'unset', lastError: null, lastCheckedAt: null });

function setup(opts: { claude?: Partial<Conn>; settings?: Record<string, unknown> } = {}) {
  const conns: Conn[] = [off('glances'), off('claude'), off('gemini'), off('openrouter'), off('opencode'), off('ollama'), off('openai')];
  if (opts.claude) Object.assign(conns[1], opts.claude);
  let settings: Record<string, unknown> = { mediaServer: 'jellyfin', aiProvider: 'auto', aiModel: '', ...opts.settings };
  const calls: { method: string; url: string; body?: any }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });
    if (url === '/api/admin/connections') return json(conns);
    if (url === '/api/admin/settings' && method === 'GET') return json(settings);
    if (url === '/api/admin/settings' && method === 'PUT') return json((settings = { ...settings, ...body }));
    if (url === '/api/admin/rules/ai-usage') return json({ month: '2026-10', providers: { claude: { tokens: 41200, generations: 5 }, openrouter: { tokens: 1500, generations: 1, costUsd: 0.0121 } } });
    if (url === '/api/admin/rules/ai-status') return json({ provider: settings.aiProvider, activeProvider: opts.claude?.lastStatus === 'ok' ? 'claude' : 'offline', customModel: settings.aiModel ?? '', model: '', defaultModel: '' });
    if (url === '/api/admin/connections/claude/models') return json({ ok: true, models: ['claude-sonnet-5-5', 'claude-haiku-5-5'], recommended: 'claude-haiku-5-5', source: 'api' });
    if (url === '/api/admin/connections/claude' && method === 'PUT') return json({ ...conns[1], url: body.url, apiKeyHint: '••••' + String(body.apiKey).slice(-4) });
    if (url === '/api/admin/connections/claude/test') return json({ ok: true, detail: 'Claude OK' });
    if (url === '/api/admin/connections/claude' && method === 'DELETE') return json(off('claude'));
    return json({ error: 'not_found' }, 404);
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <Connections />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls };
}

describe('Connections › Artificial intelligence', () => {
  it('each provider shows what it has spent this month (and the cost if there is one)', async () => {
    setup();
    const claude = await screen.findByRole('region', { name: /Anthropic Claude/ });
    expect(await within(claude).findByText(/this month: 41[,\s]200 tok · 5 generations/)).toBeInTheDocument();
    const or = screen.getByRole('region', { name: /OpenRouter/ });
    expect(within(or).getByText(/this month: 1[,\s]500 tok · 1 generation · 0\.0121 \$/)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: /Google Gemini/ })).queryByText(/this month/)).toBeNull();
  });

  it('the providers are in Connections and, with none connected, there are no models to choose', async () => {
    setup();
    const group = await screen.findByRole('region', { name: 'Artificial intelligence' });
    for (const name of ['Anthropic Claude', 'Google Gemini', 'OpenRouter', 'OpenCode Go', 'Ollama', 'OpenAI']) {
      expect(within(group).getByRole('region', { name: new RegExp(name) })).toBeInTheDocument();
    }
    expect(within(group).queryByRole('combobox', { name: 'Model' })).toBeNull();
    expect(within(group).getByText(/Connect a provider/)).toBeInTheDocument();
  });

  it('connect: the key is pasted and “Save and test” saves with the usual URL and tests', async () => {
    const { calls } = setup();
    const row = await screen.findByRole('region', { name: /Anthropic Claude/ });
    await userEvent.click(within(row).getByRole('button', { name: 'Anthropic Claude' }));
    await userEvent.type(within(row).getByLabelText('API key'), 'sk-ant-1234');
    await userEvent.click(within(row).getByRole('button', { name: 'Save and test' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/admin/connections/claude/test')).toBe(true));
    const put = calls.find((c) => c.method === 'PUT' && c.url === '/api/admin/connections/claude')!;
    expect(put.body).toEqual({ url: 'https://api.anthropic.com/v1', apiKey: 'sk-ant-1234' });
  });

  it('with Claude connected and in use, the model is chosen from the real list (with the recommended one by default)', async () => {
    const { calls } = setup({ claude: { url: 'https://api.anthropic.com/v1', apiKeyHint: '••••1234', lastStatus: 'ok' }, settings: { aiProvider: 'claude' } });
    const group = await screen.findByRole('region', { name: 'Artificial intelligence' });
    const model = await within(group).findByRole('combobox', { name: 'Model' });
    await waitFor(() => expect(within(model).getByRole('option', { name: /Recommended · claude-haiku-5-5/ })).toBeInTheDocument());
    await userEvent.selectOptions(model, 'claude-sonnet-5-5');
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/admin/settings')?.body).toEqual({ aiProvider: 'claude', aiModel: 'claude-sonnet-5-5' }));
  });

  it('“Use” only offers the connected providers', async () => {
    setup({ claude: { url: 'https://api.anthropic.com/v1', apiKeyHint: '••••1234', lastStatus: 'ok' } });
    const use = await screen.findByRole('combobox', { name: 'Use' });
    const names = within(use).getAllByRole('option').map((o) => o.textContent);
    expect(names).toEqual(['Automatic', 'Anthropic Claude']);
  });

  it('disconnect a provider', async () => {
    const { calls } = setup({ claude: { url: 'https://api.anthropic.com/v1', apiKeyHint: '••••1234', lastStatus: 'ok' } });
    const row = await screen.findByRole('region', { name: /Anthropic Claude/ });
    await userEvent.click(within(row).getByRole('button', { name: 'Anthropic Claude' }));
    await userEvent.click(within(row).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/admin/connections/claude')).toBe(true));
  });
});
