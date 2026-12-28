import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { baseRule, mockApi, renderAt } from './automation-helpers';
import { setTestLanguage } from './i18n-helpers';

afterEach(() => vi.unstubAllGlobals());
const NEW = '/ajustes/automatizaciones/nueva';

async function pick(button: string, item: string | RegExp) {
  await userEvent.click(screen.getByRole('button', { name: button }));
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
}

describe('Editor: what is new', () => {
  it('“Someone arrives home” lets you choose the person', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Add trigger' });
    await pick('Add trigger', 'Someone arrives home');
    const pickers = screen.getAllByRole('combobox', { name: 'Person' });
    await userEvent.click(pickers.at(-1)!);
    const input = await waitFor(() => screen.getAllByRole('combobox', { name: 'Person' }).find((el) => el.tagName === 'INPUT')!);
    await userEvent.type(input, 'luis');
    await userEvent.keyboard('{Enter}');
    await pick('Add action', 'Send a Telegram message');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'hola');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    const saved = calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule;
    expect(saved.triggers.at(-1)).toEqual({ domain: 'casa', event: 'someone_home', entityId: 'person.luis_ejemplo' });
  });

  it('each trigger states what data it provides and the messages offer those variables', async () => {
    mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Add trigger' });
    await pick('Add trigger', 'A movie or series arrives');
    expect(screen.getAllByText(/Data for messages/).at(-1)!.textContent).toMatch(/\{\{title\}\} title.*\{\{year\}\} year/);
    await pick('Add action', 'Send via ntfy');
    const chips = screen.getByRole('group', { name: 'Insert variable' });
    expect(within(chips).getByRole('button', { name: 'Insert {{title}}' })).toBeInTheDocument();
    expect(within(chips).getByRole('button', { name: 'Insert {{hora}}' })).toBeInTheDocument();
  });

  it('ntfy action with title, topic and priority', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Add action' });
    await pick('Add action', 'Send via ntfy');
    await userEvent.type(screen.getByRole('textbox', { name: 'Title (optional)' }), 'Home');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'hola');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Priority' }), 'High');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    expect(calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.actions).toEqual([{ type: 'ntfy', ntfy: { title: 'Home', message: 'hola', priority: 'high' } }]);
  });

  it('ntfy: optional tags, link, icon and markdown', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Add action' });
    await pick('Add action', 'Send via ntfy');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'hola');
    await userEvent.type(screen.getByRole('textbox', { name: 'Tags' }), 'warning, tada,');
    await userEvent.type(screen.getByRole('textbox', { name: 'Open on press' }), 'https://a.example');
    await userEvent.type(screen.getByRole('textbox', { name: 'Icon (URL)' }), 'https://a.example/i.png');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Markdown format' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    expect(calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.actions).toEqual([
      { type: 'ntfy', ntfy: { message: 'hola', tags: ['warning', 'tada'], click: 'https://a.example', icon: 'https://a.example/i.png', markdown: true } },
    ]);
  });

  it('Telegram: no sound and no more loose “Button: text” (links go under Buttons)', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Add action' });
    await pick('Add action', 'Send a Telegram message');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'hola');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Silent' }));
    expect(screen.queryByRole('textbox', { name: 'Botón: texto' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    expect(calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.actions).toEqual([{ type: 'telegram', telegram: { message: 'hola', silent: true } }]);
  });

  it('“Test” runs the actions and shows the result', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Add action' });
    await pick('Add action', 'Send a Telegram message');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'prueba');
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    const res = await screen.findByRole('region', { name: 'Test result' });
    expect(res).toHaveTextContent('Send a Telegram message · Done');
    expect(calls.some((c) => c.key === 'POST /api/admin/rules/test')).toBe(true);
    expect(calls.some((c) => c.key === 'POST /api/admin/rules')).toBe(false); // testing does not save
  });

  describe('Media and Cleanuparr', () => {
    const open = async () => {
      await screen.findByRole('button', { name: 'Add trigger' });
      await userEvent.click(screen.getByRole('button', { name: 'Add trigger' }));
      return screen.findByRole('menu', { name: 'Add trigger' });
    };
    const groups = (menu: HTMLElement) => [...menu.querySelectorAll('.menu-group')].map((g) => g.textContent);

    it('the menu groups Media and Cleanuparr when Cleanuparr is configured', async () => {
      mockApi({ cleanuparr: true });
      renderAt(NEW);
      const menu = await open();
      await waitFor(() => expect(groups(menu)).toEqual(['Media', 'Cleanuparr']));
      const names = within(menu).getAllByRole('menuitem').map((m) => m.textContent ?? '');
      for (const n of ['Radarr or Sonarr reject a download', 'Cleanuparr removes downloads', 'Cleanuparr cleans up finished seeding downloads', 'Cleanuparr gives strikes', 'A download client or an Arr is not responding', 'A Cleanuparr job fails']) {
        expect(names.some((x) => x.includes(n)), n).toBe(true);
      }
    });

    it('without Cleanuparr only the Media items are offered (failed download included)', async () => {
      mockApi({ cleanuparr: false });
      renderAt(NEW);
      const menu = await open();
      expect(groups(menu)).toEqual(['Media']);
      expect(within(menu).queryByRole("menuitem", { name: /^Cleanuparr (removes|cleans up|gives strikes)/ })).toBeNull();
      expect(within(menu).getByRole('menuitem', { name: /Radarr or Sonarr reject a download/ })).toBeInTheDocument();
    });

    it('“Radarr or Sonarr reject a download” and the Cleanuparr ones provide their data and are saved with their event', async () => {
      const calls = mockApi({ cleanuparr: true });
      renderAt(NEW);
      await open();
      await userEvent.click(await screen.findByRole('menuitem', { name: /A download client or an Arr is not responding/ }));
      expect(screen.getAllByText(/Data for messages/).at(-1)!.textContent).toMatch(/\{\{device\}\} name.*\{\{tipo\}\}.*\{\{error\}\} error/);
      await userEvent.click(screen.getByRole('button', { name: 'Add trigger' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: /Radarr or Sonarr reject a download/ }));
      expect(screen.getAllByText(/Data for messages/).at(-1)!.textContent).toMatch(/\{\{title\}\} title.*\{\{motivo\}\} reason.*\{\{origen\}\}.*\{\{por\}\}/);
      await pick('Add action', 'Send a Telegram message');
      await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), '{{{{device}} {{{{error}}');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
      const saved = calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule;
      expect(saved.triggers.map((t: any) => `${t.domain}/${t.event}`)).toEqual(['casa/state_changed', 'media/cleanuparr_unhealthy', 'media/download_failed']);
    });

    it('a rule saved with “Clean up with Cleanuparr” is still shown, warns that it no longer works and is not offered as a new action', async () => {
      mockApi({ rules: [baseRule({ id: 'vieja', name: 'Vieja', category: 'servidor', triggers: [{ domain: 'servidor', event: 'disk_threshold', threshold: 90 }], actions: [{ type: 'cleanup_run' }] })] });
      renderAt('/ajustes/automatizaciones/vieja');
      expect(await screen.findByText('Clean up with Cleanuparr (no longer works)')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Add action' }));
      const menu = await screen.findByRole('menu', { name: 'Add action' });
      expect(within(menu).queryByRole('menuitem', { name: /Clean up with Cleanuparr/ })).toBeNull();
    });
  });
});


describe('Editor in Spanish', () => {
  it('with the language set to Spanish, the editor and the sentences come out in Spanish', async () => {
    await setTestLanguage('es');
    mockApi({ rules: [baseRule({ id: 'r1', name: 'Luz', triggers: [{ domain: 'schedule', event: 'time', at: '23:00', weekdays: [1, 2, 3, 4, 5] }], actions: [{ type: 'media_pause_torrents' }] })] });
    renderAt('/ajustes/automatizaciones/r1');
    expect(await screen.findByRole('button', { name: 'Volver a Automatizaciones' })).toBeInTheDocument();
    for (const n of ['Añadir disparador', 'Añadir condición', 'Añadir acción', 'Cancelar', 'Guardar']) expect(screen.getByRole('button', { name: n })).toBeInTheDocument();
    expect(screen.getByText('A las 23:00 de lunes a viernes → pausa las descargas.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Añadir acción' }));
    expect(await screen.findByRole('menuitem', { name: 'Mandar un Telegram' })).toBeInTheDocument();
  });
});
