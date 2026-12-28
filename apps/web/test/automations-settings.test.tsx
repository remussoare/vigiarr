import { render, screen, within, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicUser, AutomationRule } from '@vigiarr/shared';
import { clearPendingAi } from '../src/pages/settings/AutomationsSettings';
import { SettingsRoutes } from '../src/pages/settings/SettingsLayout';

const admin: PublicUser = {
  id: 1,
  username: 'admin',
  role: 'admin',
  theme: 'auto',
  totpEnabled: true,
  seerrUserId: null,
};

const mockRules: AutomationRule[] = [
  {
    id: 'rule-intrusion',
    name: 'Alarma Casa Vacía',
    description: 'Detecta intrusión si no hay nadie en casa',
    category: 'seguridad',
    enabled: true,
    aiGenerated: true,
    cooldownMinutes: 10,
    triggers: [{ domain: 'casa', event: 'everyone_away' }],
    conditions: [
      {
        type: 'presence',
        target: 'everyone_away',
        operator: 'is_true',
      },
    ],
    actions: [
      {
        type: 'alert',
        alert: {
          level: 'critico',
          title: '🚨 Intrusión detectada',
          detail: 'Movimiento detectado con casa vacía',
        },
      },
    ],
    yaml: 'id: rule-intrusion\nname: Alarma Casa Vacía\ncategory: seguridad\nenabled: true\ncooldownMinutes: 10\ntriggers:\n  - domain: casa\n    event: everyone_away\nconditions: []\nactions: []\n',
    triggerCount: 3,
    lastTriggeredAt: Date.now() - 600000,
    createdAt: Date.now() - 86400000,
    updatedAt: Date.now() - 86400000,
  },
];

const mockTemplates: AutomationRule[] = [
  {
    id: 'tpl-storage',
    name: 'Autodefensa Almacenamiento',
    description: 'Pausa descargas si el disco supera el 90%',
    category: 'servidor',
    enabled: false,
    cooldownMinutes: 15,
    triggers: [{ domain: 'servidor', event: 'disk_threshold', mount: '/data', threshold: 90 }],
    conditions: [],
    actions: [],
    yaml: 'id: tpl-storage\nname: Autodefensa Almacenamiento\ncategory: servidor\nenabled: false\ncooldownMinutes: 15\ntriggers:\n  - domain: servidor\n    event: disk_threshold\nconditions: []\nactions: []\n',
    triggerCount: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  },
];

function mockApi() {
  const calls: { key: string; body?: any }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

    if (key === 'GET /api/admin/rules') return json(mockRules);
    if (key === 'GET /api/admin/rules/templates') return json(mockTemplates);
    if (key === 'PATCH /api/admin/rules/rule-intrusion/toggle') {
      return json({ ...mockRules[0], enabled: body.enabled });
    }
    if (key === 'DELETE /api/admin/rules/rule-intrusion') {
      return json({ ok: true, deleted: 'rule-intrusion' });
    }
    if (key === 'POST /api/admin/rules/ai-generate') {
      return json({
        rule: {
          id: 'rule-ai-generated',
          name: 'Pausa preventiva por disco',
          description: 'Regla sintetizada por IA',
          category: 'servidor',
          enabled: true,
          cooldownMinutes: 5,
          triggers: [{ domain: 'servidor', event: 'disk_threshold' }],
          conditions: [],
          actions: [],
          triggerCount: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        yaml: 'id: rule-ai-generated\nname: Pausa preventiva por disco\ncategory: servidor\nenabled: true\ncooldownMinutes: 5\ntriggers:\n  - domain: servidor\n    event: disk_threshold\nconditions: []\nactions: []\n',
        explanation: 'He configurado un monitor de disco al 90% para pausar descargas.',
        source: 'ollama',
        model: 'llama3.2',
        usage: { contextTokens: 9142, outputTokens: 1208, reasoningTokens: 3410, totalTokens: 13760, calls: 1, seconds: 41.2, costNote: 'local' },
      });
    }
    if (key === 'POST /api/admin/rules') {
      return json(body.rule ?? {
        id: 'rule-saved',
        name: 'Regla Guardada',
        description: 'Guardada desde el editor',
        category: 'hibrido',
        enabled: true,
        cooldownMinutes: 5,
        triggers: [{ domain: 'casa', event: 'state_changed' }],
        conditions: [],
        actions: [],
        triggerCount: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
    if (key === 'GET /api/admin/rules/ai-status') {
      return json({
        provider: 'auto',
        activeProvider: 'ollama',
        model: 'llama3.2',
        configured: true,
        url: 'http://localhost:11434',
        status: 'ok',
        error: null,
        ollamaConfigured: true,
        openaiConfigured: false,
      });
    }
    if (key === 'GET /api/admin/rules/ai-context-estimate') return json({ available: true, tokens: 9142, devices: 214, containers: 31, rules: 12 });
    if (key === 'GET /api/admin/rules/ai-usage') return json({ month: '2026-10', providers: {} });
    if (key === 'GET /api/admin/casa/devices') return json({ devices: [] });
    if (key === 'GET /api/casa') return json({ status: 'unset', floors: [], devices: {}, people: [], weather: null, quick: [] });
    if (key === 'GET /api/server/containers') return json({ containers: [] });
    if (key === 'PUT /api/admin/settings') {
      return json({ ok: true, ...body });
    }

    return json({ error: 'not_found' }, 404);
  });
  return calls;
}

function renderAt(path: string, user: PublicUser) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<div>Inicio</div>} />
          <Route path="/ajustes/*" element={<SettingsRoutes user={user} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearPendingAi();
});

describe('Settings › Automations', () => {
  it('each rule reads as a sentence and the templates are separate', async () => {
    mockApi();
    renderAt('/ajustes/automatizaciones', admin);
    expect(await screen.findByText('Alarma Casa Vacía')).toBeInTheDocument();
    expect(screen.getByText('When there is motion or something opens while the house is empty, and if nobody is home → raises the alert “🚨 Intrusión detectada”')).toBeInTheDocument();
    expect(screen.queryByText('Autodefensa Almacenamiento')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Templates/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Templates' });
    expect(within(dialog).getByText('Autodefensa Almacenamiento')).toBeInTheDocument();
  });

  it('using a template opens the editor page with a new id (never overwrites a rule)', async () => {
    const calls = mockApi();
    renderAt('/ajustes/automatizaciones', admin);
    await userEvent.click(await screen.findByRole('button', { name: /Templates/ }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Templates' })).getByRole('button', { name: 'Use' }));
    // Page of its own (not a modal) with the template's rule already in place
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Autodefensa Almacenamiento');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    const saved = calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule;
    expect(saved.id).not.toBe('tpl-storage');
    expect(saved.name).toBe('Autodefensa Almacenamiento');
    expect(saved.triggers[0]).toMatchObject({ event: 'disk_threshold', mount: '/data' });
    // On save it returns to the list and reports it
    expect(await screen.findByText(/Autodefensa Almacenamiento” saved/)).toBeInTheDocument();
  });

  it('allows enabling or pausing a rule', async () => {
    const calls = mockApi();
    renderAt('/ajustes/automatizaciones', admin);
    const sw = await screen.findByRole('switch', { name: 'Activate Alarma Casa Vacía' });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(sw);
    await waitFor(() => expect(calls.find((c) => c.key === 'PATCH /api/admin/rules/rule-intrusion/toggle')?.body).toEqual({ enabled: false }));
  });

  it('generates with AI and shows the rule as a sentence before saving', async () => {
    const calls = mockApi();
    renderAt('/ajustes/automatizaciones', admin);
    await screen.findByText('llama3.2');
    await userEvent.type(screen.getByRole('textbox', { name: 'What do you want to automate' }), 'si el disco se llena pausa');
    await userEvent.click(screen.getByRole('button', { name: 'Generate' }));
    await waitFor(() => expect(calls.some((c) => c.key === 'POST /api/admin/rules/ai-generate')).toBe(true));
    expect(await screen.findByText(/He configurado un monitor de disco/)).toBeInTheDocument();
    expect(screen.getByText('When a disk exceeds 90% → does nothing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save and activate' })).toBeInTheDocument();
  });

  it('“Review first” opens the editor page with the AI rule already in place', async () => {
    mockApi();
    renderAt('/ajustes/automatizaciones', admin);
    await screen.findByText('llama3.2');
    await userEvent.type(screen.getByRole('textbox', { name: 'What do you want to automate' }), 'si el disco se llena pausa');
    await userEvent.click(screen.getByRole('button', { name: 'Generate' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Review first' }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Pausa preventiva por disco');
    expect(screen.getByRole('button', { name: 'Back to Automations' })).toBeInTheDocument();
  });

  const tresReglas = ['Valla: apagar al amanecer', 'Valla: encender al anochecer', 'Valla: apagar si es de día'].map((name, i) => {
    const rule: AutomationRule = {
      id: `rule-ai-${i}`,
      name,
      description: '',
      category: 'casa',
      enabled: i !== 2,
      aiGenerated: true,
      cooldownMinutes: 5,
      triggers: [{ domain: 'servidor', event: 'disk_threshold' }],
      conditions: [],
      actions: [],
      triggerCount: 0,
      createdAt: 0,
      updatedAt: 0,
    };
    return { rule, yaml: `id: rule-ai-${i}\n`, problems: i === 2 ? ['Falta la luz.'] : [], note: i === 2 ? '\n\n⚠️ Queda desactivada hasta corregir: Falta la luz.' : '' };
  });

  /** mockApi, but the assistant returns three rules. */
  function mockApiVarias() {
    const calls = mockApi();
    const orig = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      `${init?.method ?? 'GET'} ${url}` === 'POST /api/admin/rules/ai-generate'
        ? new Response(JSON.stringify({ rule: tresReglas[0].rule, yaml: tresReglas[0].yaml, rules: tresReglas, explanation: 'Son tres reglas.', source: 'ollama', model: 'llama3.2' }), { status: 200 })
        : orig(url, init));
    return calls;
  }
  async function generarVarias() {
    renderAt('/ajustes/automatizaciones', admin);
    await screen.findByText('llama3.2');
    await userEvent.type(screen.getByRole('textbox', { name: 'What do you want to automate' }), 'la valla');
    await userEvent.click(screen.getByRole('button', { name: 'Generate' }));
    await screen.findByText('Valla: apagar al amanecer');
  }

  it('with several rules it shows them as cards with their notice and “Save all” saves them one by one', async () => {
    const calls = mockApiVarias();
    await generarVarias();
    expect(screen.getByText('Son tres reglas.')).toBeInTheDocument();
    expect(screen.getByText('Valla: encender al anochecer')).toBeInTheDocument();
    expect(screen.getByText(/Falta la luz\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save and activate' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save all' }));
    await waitFor(() => expect(calls.filter((c) => c.key === 'POST /api/admin/rules')).toHaveLength(3));
    expect(calls.filter((c) => c.key === 'POST /api/admin/rules').map((c) => c.body.rule.id)).toEqual(['rule-ai-0', 'rule-ai-1', 'rule-ai-2']);
    expect(await screen.findByText(/3 rules saved/)).toBeInTheDocument();
    expect(screen.queryByText('Son tres reglas.')).not.toBeInTheDocument();
  });

  it('on each card, “Discard” removes that rule and the others are saved', async () => {
    const calls = mockApiVarias();
    await generarVarias();
    await userEvent.click(screen.getByRole('button', { name: 'Discard Valla: encender al anochecer' }));
    expect(screen.queryByText('Valla: encender al anochecer')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save all' }));
    await waitFor(() => expect(calls.filter((c) => c.key === 'POST /api/admin/rules')).toHaveLength(2));
  });

  it('“Edit” on a card opens the editor with that rule', async () => {
    mockApiVarias();
    await generarVarias();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Valla: apagar si es de día' }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Valla: apagar si es de día');
  });

  describe('while it thinks', () => {
    afterEach(() => vi.useRealTimers());

    function pendiente() {
      mockApi();
      const orig = globalThis.fetch;
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
        `${init?.method ?? 'GET'} ${url}` === 'POST /api/admin/rules/ai-generate' ? new Promise<Response>(() => {}) : orig(url, init));
    }

    it('the button is only the spinner (no text), the field is locked and the terminal counts the seconds', async () => {
      pendiente();
      renderAt('/ajustes/automatizaciones', admin);
      await screen.findByText(/context ≈ 9[,\s]142 tok/);
      await userEvent.type(screen.getByRole('textbox', { name: 'What do you want to automate' }), 'la valla');
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      await userEvent.click(screen.getByRole('button', { name: 'Generate' }));
      const live = await screen.findByText(/sending…/);
      const btn = screen.getByRole('button', { name: 'Generate' });
      expect(btn).toBeDisabled();
      expect(btn).toHaveTextContent('');
      expect(screen.getByRole('textbox', { name: 'What do you want to automate' })).toBeDisabled();
      expect(screen.queryByText(/Pensando/)).not.toBeInTheDocument();
      // the fixed line becomes a live terminal: "$ Ollama / llama3.2 · context 9 142 tok"
      expect(live.parentElement).toHaveTextContent(/\$ Ollama \/ llama3\.2 · context 9[,\s]142 tok/);
      expect(live.parentElement).toHaveTextContent('sending… 0 s');
      act(() => { vi.advanceTimersByTime(23_000); });
      expect(live.parentElement).toHaveTextContent('sending… 23 s');
    });

    it('after 100 s it warns in the terminal and lets you try again', async () => {
      pendiente();
      renderAt('/ajustes/automatizaciones', admin);
      await screen.findByText('llama3.2');
      await userEvent.type(screen.getByRole('textbox', { name: 'What do you want to automate' }), 'la valla');
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      await userEvent.click(screen.getByRole('button', { name: 'Generate' }));
      await screen.findByText(/sending…/);
      act(() => { vi.advanceTimersByTime(101_000); });
      expect(screen.getByRole('alert')).toHaveTextContent(/more than 100 s/);
      expect(screen.getByRole('alert')).toHaveTextContent('✗');
      expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled();
    });
  });

  describe('compact: ideas, fixed line and terminal', () => {
    it('the header carries no provider chip; the fixed line shows provider, model and context', async () => {
      mockApi();
      renderAt('/ajustes/automatizaciones', admin);
      expect(await screen.findByText(/context ≈ 9[,\s]142 tok/)).toBeInTheDocument();
      const line = screen.getByText('llama3.2').parentElement!;
      expect(line).toHaveTextContent(/Ollama\s*\/\s*llama3\.2/);
      expect(line).toHaveTextContent(/214 devices · 31 containers · 12 rules/);
      expect(screen.queryByText('Ollama · llama3.2')).not.toBeInTheDocument();
      // suggestions no longer appear inline
      expect(screen.queryByText('Close the garage when the last person leaves home')).not.toBeInTheDocument();
    });

    it('the light bulb opens the grouped ideas; choosing one puts it in the field and closes; Esc closes', async () => {
      mockApi();
      renderAt('/ajustes/automatizaciones', admin);
      const bulb = await screen.findByRole('button', { name: 'Ideas' });
      expect(bulb).toHaveAttribute('aria-expanded', 'false');
      await userEvent.click(bulb);
      expect(bulb).toHaveAttribute('aria-expanded', 'true');
      const dlg = screen.getByRole('dialog', { name: 'Ideas' });
      for (const g of ['Home', 'Server', 'Media']) expect(within(dlg).getByText(g)).toBeInTheDocument();
      await userEvent.click(within(dlg).getByRole('button', { name: /Notify me if a download fails/ }));
      expect(screen.queryByRole('dialog', { name: 'Ideas' })).not.toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'What do you want to automate' })).toHaveValue('Notify me if a download fails');
      await userEvent.click(screen.getByRole('button', { name: 'Ideas' }));
      expect(screen.getByRole('dialog', { name: 'Ideas' })).toBeInTheDocument();
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('dialog', { name: 'Ideas' })).not.toBeInTheDocument();
    });

    it('after generating, the spend terminal stays under the rules until saved or discarded', async () => {
      mockApi();
      renderAt('/ajustes/automatizaciones', admin);
      await screen.findByText('llama3.2');
      await userEvent.type(screen.getByRole('textbox', { name: 'What do you want to automate' }), 'si el disco se llena pausa');
      await userEvent.click(screen.getByRole('button', { name: 'Generate' }));
      const term = await screen.findByRole('group', { name: 'AI usage' });
      expect(term).toHaveTextContent('$ vigiarr ai generate --model llama3.2');
      expect(term).toHaveTextContent(/context\s*9[,\s]142\s*tok\s*214 devices, 31 containers, 12 rules/);
      expect(term).toHaveTextContent(/response\s*1[,\s]208\s*tok\s*1 rule/);
      expect(term).toHaveTextContent(/reasoning\s*3[,\s]410/);
      expect(term).toHaveTextContent(/total\s*13[,\s]760\s*▇/);
      expect(term).toHaveTextContent(/time\s*41\.2\s*s\s*1 call, no corrections/);
      expect(term).toHaveTextContent(/cost\s*—\s*local/);
      expect(term).toHaveTextContent('✓ 1 rule ready');
      await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(screen.queryByRole('group', { name: 'AI usage' })).not.toBeInTheDocument();
    });

    it('with correction and estimate: “1 correction”, “≈” and cost in dollars; without reasoning the row does not appear', async () => {
      mockApi();
      const orig = globalThis.fetch;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (`${init?.method ?? 'GET'} ${url}` !== 'POST /api/admin/rules/ai-generate') return orig(url, init);
        const r = await (await orig(url, init)).json();
        return new Response(JSON.stringify({ ...r, usage: { contextTokens: 18284, outputTokens: 1540, reasoningTokens: 0, totalTokens: 19824, calls: 2, seconds: 12.8, costUsd: 0.0121, estimated: true } }));
      });
      renderAt('/ajustes/automatizaciones', admin);
      await screen.findByText('llama3.2');
      await userEvent.type(screen.getByRole('textbox', { name: 'What do you want to automate' }), 'x');
      await userEvent.click(screen.getByRole('button', { name: 'Generate' }));
      const term = await screen.findByRole('group', { name: 'AI usage' });
      expect(term).toHaveTextContent(/context\s*≈ 18[,\s]284/);
      expect(term).toHaveTextContent(/2 calls, 1 correction/);
      expect(term).toHaveTextContent(/cost\s*0\.0121\s*\$/);
      expect(term).not.toHaveTextContent('reasoning');
    });

    it('if it fails, the error appears in the terminal with what was spent', async () => {
      mockApi();
      const orig = globalThis.fetch;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
        `${init?.method ?? 'GET'} ${url}` === 'POST /api/admin/rules/ai-generate'
          ? new Response(JSON.stringify({ error: 'Error en asistente IA: llama3.2 ha tardado más de 75 s', usage: { contextTokens: 9142, outputTokens: 0, reasoningTokens: 0, totalTokens: 9142, calls: 1, seconds: 75, estimated: true } }), { status: 500 })
          : orig(url, init));
      renderAt('/ajustes/automatizaciones', admin);
      await screen.findByText('llama3.2');
      await userEvent.type(screen.getByRole('textbox', { name: 'What do you want to automate' }), 'x');
      await userEvent.click(screen.getByRole('button', { name: 'Generate' }));
      const err = await screen.findByRole('alert');
      expect(err).toHaveTextContent('✗ Error en asistente IA: llama3.2 ha tardado más de 75 s');
      expect(err).toHaveTextContent(/context ≈ 9[,\s]142 tok · 1 call/);
    });
  });

  it('Edit opens the page of that rule', async () => {
    mockApi();
    renderAt('/ajustes/automatizaciones', admin);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Alarma Casa Vacía' }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Alarma Casa Vacía');
    expect(screen.getByRole('switch', { name: 'Active' })).toHaveAttribute('aria-checked', 'true');
  });

  it('with no AI connected, it links to Connections instead of opening another configuration', async () => {
    mockApi();
    const orig = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      url === '/api/admin/rules/ai-status' ? new Response(JSON.stringify({ activeProvider: 'offline', configured: false, model: '' })) : orig(url, init),
    );
    renderAt('/ajustes/automatizaciones', admin);
    const link = await screen.findByRole('link', { name: 'connect it in Connections' });
    expect(link).toHaveAttribute('href', '/ajustes/conexiones');
    expect(screen.getByRole('textbox', { name: 'What do you want to automate' })).toBeDisabled();
  });

  it('“New rule” opens the editor page: trigger, action and sentence, without touching YAML', async () => {
    const calls = mockApi();
    renderAt('/ajustes/automatizaciones', admin);
    await userEvent.click(await screen.findByRole('button', { name: /New rule/ }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('New automation');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'A disk exceeds a %');
    await userEvent.clear(screen.getByRole('spinbutton', { name: 'Threshold' }));
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Threshold' }), '85');
    await userEvent.click(screen.getByRole('button', { name: 'Add action' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Pause downloads' }));
    expect(document.querySelector('.sum')?.textContent).toBe('When a disk exceeds 85% → pauses downloads.');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')?.body.rule).toMatchObject({ triggers: [{ domain: 'servidor', event: 'disk_threshold', threshold: 85 }], actions: [{ type: 'media_pause_torrents' }], category: 'servidor' }));
  });

  it('deleting a rule asks for confirmation and calls DELETE', async () => {
    const calls = mockApi();
    renderAt('/ajustes/automatizaciones', admin);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Alarma Casa Vacía' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete rule' }));
    await waitFor(() => expect(calls.some((c) => c.key === 'DELETE /api/admin/rules/rule-intrusion')).toBe(true));
  });
});
