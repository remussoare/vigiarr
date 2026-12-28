import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AutomationRule } from '@vigiarr/shared';
import { describeRule } from '../src/pages/settings/automations/rule-text';
import { baseRule, mockApi, renderAt } from './automation-helpers';

afterEach(() => vi.unstubAllGlobals());
const NEW = '/ajustes/automatizaciones/nueva';
const abrir = { kind: 'casa', entityId: 'cover.puerta_garaje', action: 'open' } as const;
const r = (actions: AutomationRule['actions']) => baseRule({ id: 'x', name: 'x', triggers: [{ domain: 'casa', event: 'everyone_left' }], actions });
const names = new Map([['camera.calle', 'Cámara de la calle'], ['cover.puerta_garaje', 'Puerta del garaje']]);

async function pick(button: string, item: string | RegExp) {
  await userEvent.click(screen.getByRole('button', { name: button }));
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
}
/** Picks a device in the picker (by its name) of the field with that label. */
async function choose(label: string, query: string, nth = 0) {
  await userEvent.click(screen.getAllByRole('combobox', { name: label })[nth]);
  const input = await waitFor(() => screen.getAllByRole('combobox', { name: label }).find((el) => el.tagName === 'INPUT')!);
  await userEvent.type(input, query);
  await userEvent.keyboard('{Enter}');
}

describe('Rule sentence with photo and buttons', () => {
  it('Telegram with photo and two buttons', () => {
    const t = describeRule(r([{ type: 'telegram', telegram: { message: 'm', camera: 'camera.calle', buttons: [{ label: 'Open door', do: abrir }, { label: 'Cancel', do: { kind: 'dismiss' } }] } }]), names);
    expect(t).toBe('When the last person leaves home → sends a Telegram message with photo from Cámara de la calle and the buttons “Open door” and “Cancel”');
  });
  it('photo only, one button, three buttons; ntfy and alert', () => {
    const b = (label: string) => ({ label, do: { kind: 'dismiss' } as const });
    expect(describeRule(r([{ type: 'telegram', telegram: { message: 'm', camera: 'camera.calle' } }]), names)).toMatch(/sends a Telegram message with photo from Cámara de la calle$/);
    expect(describeRule(r([{ type: 'ntfy', ntfy: { message: 'm', buttons: [b('Vale')] } }]), names)).toMatch(/sends via ntfy with the “Vale” button$/);
    expect(describeRule(r([{ type: 'alert', alert: { level: 'aviso', title: 'T', detail: 'd', buttons: [b('A'), b('B'), b('C')] } }]), names)).toMatch(/raises the alert “T” with the buttons “A”, “B” and “C”$/);
  });
});

describe('Editor: camera photo and buttons', () => {
  it('the Buttons section starts closed, lets you choose a camera and saves camera, buttons, then and expiry', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Add action' });
    await pick('Add action', 'Send a Telegram message');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Llaman');
    // camera
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Image' }), 'Camera…');
    await choose('Camera', 'calle');
    // buttons: closed by default
    expect(screen.queryByRole('textbox', { name: 'Text' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add button' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Text' }), 'Open door');
    await choose('On press', 'garaje');
    // "After pressing, switch to another button"
    await userEvent.click(screen.getByRole('checkbox', { name: 'After pressing, switch to another button' }));
    const after = screen.getByRole('group', { name: 'Next button' });
    await userEvent.type(within(after).getByRole('textbox', { name: 'Text' }), 'Close door');
    await choose('On press', 'garaje', 1);
    // second button: only remove the buttons
    await userEvent.click(screen.getByRole('button', { name: 'Add button' }));
    await userEvent.type(screen.getAllByRole('textbox', { name: 'Text' }).at(-1)!, 'Cancel');
    expect(screen.getAllByRole('combobox', { name: 'On press' }).at(-1)!.textContent).toContain('Nothing, just remove the buttons');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Buttons expire after' }), '30 min');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    const t = calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.actions[0].telegram;
    expect(t.camera).toBe('camera.calle');
    expect(t.buttonTtlMinutes).toBe(30);
    expect(t.buttons).toHaveLength(2);
    expect(t.buttons[0]).toMatchObject({ label: 'Open door', do: { kind: 'casa', entityId: 'cover.puerta_garaje' }, then: { label: 'Close door', do: { kind: 'casa', entityId: 'cover.puerta_garaje' } } });
    expect(t.buttons[1]).toEqual({ label: 'Cancel', do: { kind: 'dismiss' } });
  });

  it('maximum 3 buttons, and they can be removed', async () => {
    mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Add action' });
    await pick('Add action', 'Send via ntfy');
    for (let i = 0; i < 3; i++) await userEvent.click(screen.getByRole('button', { name: 'Add button' }));
    expect(screen.getAllByRole('textbox', { name: 'Text' })).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Add button' })).toBeDisabled();
    await userEvent.click(screen.getAllByRole('button', { name: 'Remove button' })[0]);
    expect(screen.getAllByRole('textbox', { name: 'Text' })).toHaveLength(2);
  });

  it('also in the alert, and a rule saved with buttons shows them when opened', async () => {
    mockApi({ rules: [baseRule({ id: 'a', name: 'Timbre', actions: [{ type: 'alert', alert: { level: 'aviso', title: 'Llaman', detail: 'x', camera: 'camera.calle', buttons: [{ label: 'Open door', do: abrir }] } }] })] });
    renderAt('/ajustes/automatizaciones/a');
    await screen.findByDisplayValue('Timbre');
    await userEvent.click(screen.getByRole('button', { name: /^Alert “Llaman”/ }));
    expect(screen.getByRole('combobox', { name: 'Image' })).toHaveValue('camera');
    expect(screen.getByRole('combobox', { name: 'Camera' }).textContent).toContain('Camara Calle');
    expect(screen.getByRole('textbox', { name: 'Text' })).toHaveValue('Open door');
    expect(screen.getByRole('combobox', { name: 'On press' }).textContent).toContain('Shelly Puerta Entrada');
  });
});

describe('Buttons: link and order', () => {
  it('“Open a link” appears next to “Nothing…”, asks for the Link and hides “switch to another button”', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Add action' });
    await pick('Add action', 'Send a Telegram message');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'hola');
    await userEvent.click(screen.getByRole('button', { name: 'Add button' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Text' }), 'Ver');
    expect(screen.getByRole('checkbox', { name: 'After pressing, switch to another button' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'On press' }));
    expect(await screen.findByRole('option', { name: /Nothing, just remove the buttons/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('option', { name: /Open a link/ }));
    expect(screen.queryByRole('checkbox', { name: 'After pressing, switch to another button' })).toBeNull();
    await userEvent.type(screen.getByRole('textbox', { name: 'Link' }), 'https://a.example/x');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    expect(calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.actions[0].telegram.buttons).toEqual([{ label: 'Ver', do: { kind: 'link', url: 'https://a.example/x' } }]);
  });

  it('they are reordered with move up and move down (keyboard accessible)', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Add action' });
    await pick('Add action', 'Send via ntfy');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'hola');
    for (const t of ['Uno', 'Dos', 'Tres']) {
      await userEvent.click(screen.getByRole('button', { name: 'Add button' }));
      await userEvent.type(screen.getAllByRole('textbox', { name: 'Text' }).at(-1)!, t);
    }
    expect(screen.getAllByRole('button', { name: 'Move button up' })[0]).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Move button down' })[2]).toBeDisabled();
    screen.getAllByRole('button', { name: 'Move button down' })[0].focus();
    await userEvent.keyboard('{Enter}'); // Uno moves down: Dos, Uno, Tres
    await userEvent.click(screen.getAllByRole('button', { name: 'Move button up' })[2]); // Tres moves up: Dos, Tres, Uno
    expect(screen.getAllByRole('textbox', { name: 'Text' }).map((e) => (e as HTMLInputElement).value)).toEqual(['Dos', 'Tres', 'Uno']);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    expect(calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.actions[0].ntfy.buttons.map((b: any) => b.label)).toEqual(['Dos', 'Tres', 'Uno']);
  });

  it('rule-text: a link is one more button', () => {
    const t = describeRule(r([{ type: 'telegram', telegram: { message: 'm', buttons: [{ label: 'Ver', do: { kind: 'link', url: '' } }] } }]), names);
    expect(t).toMatch(/sends a Telegram message with the “Ver” button$/);
  });
});

describe('Poster of the movie or series', () => {
  const peli = { domain: 'media', event: 'jellyfin_item_added', mediaSource: 'jellyfin', mediaType: 'all' } as const;

  it('the sentence says “with the poster”', () => {
    expect(describeRule(r([{ type: 'telegram', telegram: { message: 'm', poster: true } }]), names)).toMatch(/sends a Telegram message with the poster$/);
    expect(describeRule(r([{ type: 'ntfy', ntfy: { message: 'm', poster: true, buttons: [{ label: 'Ver', do: { kind: 'dismiss' } }] } }]), names)).toMatch(/sends via ntfy with the poster and the “Ver” button$/);
  });

  it('with a Media trigger it is offered, `poster` is saved and the camera is removed', async () => {
    const calls = mockApi({ rules: [baseRule({ id: 'p', name: 'Peli', triggers: [peli], actions: [{ type: 'telegram', telegram: { message: 'Nueva {{title}}', camera: 'camera.calle' } }] })] });
    renderAt('/ajustes/automatizaciones/p');
    await screen.findByDisplayValue('Peli');
    await userEvent.click(screen.getByRole('button', { name: /^Send a Telegram message/ }));
    const sel = screen.getByRole('combobox', { name: 'Image' });
    expect(sel).toHaveValue('camera');
    expect(within(sel).getByRole('option', { name: 'Poster of the movie or series' })).toBeEnabled();
    expect(screen.queryByText(/Solo con disparadores de Multimedia/)).toBeNull();
    await userEvent.selectOptions(sel, 'Poster of the movie or series');
    expect(screen.queryByRole('combobox', { name: 'Camera' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key.startsWith('PUT /api/admin/rules/p') || c.key === 'POST /api/admin/rules')).toBeDefined());
    const t = calls.find((c) => c.key.startsWith('PUT /api/admin/rules/p') || c.key === 'POST /api/admin/rules')!.body.rule.actions[0].telegram;
    expect(t.poster).toBe(true);
    expect(t.camera).toBeUndefined();
  });

  it('without a Media trigger the poster is disabled with its hint', async () => {
    mockApi({ rules: [baseRule({ id: 'q', name: 'Home', triggers: [{ domain: 'casa', event: 'everyone_left' }], actions: [{ type: 'ntfy', ntfy: { message: 'm' } }] })] });
    renderAt('/ajustes/automatizaciones/q');
    await screen.findByDisplayValue('Home');
    await userEvent.click(screen.getByRole('button', { name: /^Send via ntfy/ }));
    expect(within(screen.getByRole('combobox', { name: 'Image' })).getByRole('option', { name: 'Poster of the movie or series' })).toBeDisabled();
    expect(screen.getByText(/only with Media triggers/i)).toBeInTheDocument();
  });

  it('the new variables are offered with a Media trigger', async () => {
    mockApi({ rules: [baseRule({ id: 'p', name: 'Peli', triggers: [peli], actions: [{ type: 'telegram', telegram: { message: 'x' } }] })] });
    renderAt('/ajustes/automatizaciones/p');
    await screen.findByDisplayValue('Peli');
    await userEvent.click(screen.getByRole('button', { name: /^Send a Telegram message/ }));
    for (const v of ['{{sinopsis}}', '{{nota}}', '{{enlace}}']) expect(screen.getAllByText(v).length).toBeGreaterThan(0);
    expect(screen.queryByText(/\{\{(poster|póster)\}\}/i)).toBeNull();
  });
});
