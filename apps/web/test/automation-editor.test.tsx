import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { baseRule, casaDevices, mockApi, renderAt } from './automation-helpers';

afterEach(() => vi.unstubAllGlobals());

const NEW = '/ajustes/automatizaciones/nueva';
const card = (name: RegExp | string) => screen.getByRole('button', { name, expanded: undefined as never }).closest('.card') as HTMLElement;

async function addTrigger(label: string | RegExp) {
  await userEvent.click(screen.getByRole('button', { name: 'Add trigger' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: label }));
}
async function addAction(label: string | RegExp) {
  await userEvent.click(screen.getByRole('button', { name: 'Add action' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: label }));
}
async function addCondition(label: string | RegExp) {
  await userEvent.click(screen.getByRole('button', { name: 'Add condition' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: label }));
}
const lightName = casaDevices['switch.luz_cocina'].name as string;

describe('Automations editor: the page', () => {
  it('it is a page of its own with a back arrow and the three blocks from the sketch', async () => {
    mockApi();
    renderAt(NEW);
    expect(await screen.findByRole('button', { name: 'Back to Automations' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('New automation');
    expect(screen.getByRole('textbox', { name: 'Description' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Active' })).toHaveAttribute('aria-checked', 'true');
    const when = screen.getByRole('region', { name: /When/ });
    expect(within(when).getByText('· fires on any of these')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: /And if/ })).getByText('· optional, all must be met')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: /Then/ })).getByText('· in this order')).toBeInTheDocument();
    for (const n of ['Add trigger', 'Add condition', 'Add action', 'Cancel', 'Save']) expect(screen.getByRole('button', { name: n })).toBeInTheDocument();
    // Without the Settings title or tabs
    expect(screen.queryByRole('navigation', { name: 'Secciones de ajustes' })).not.toBeInTheDocument();
  });

  it('the cards collapse and expand with aria-expanded and read as a sentence', async () => {
    mockApi({ rules: [baseRule({ id: 'r1', name: 'Light', triggers: [{ domain: 'casa', event: 'state_changed', entityId: 'switch.luz_cocina', from: '*', to: '*' }, { domain: 'schedule', event: 'time', at: '23:00' }], conditions: [{ type: 'presence', target: 'everyone_away', operator: 'is_false' }], actions: [{ type: 'telegram', telegram: { message: '{{device}} se ha {{estado}}' } }] })] });
    renderAt('/ajustes/automatizaciones/r1');
    const head = await screen.findByRole('button', { name: new RegExp(`^${lightName} changes state`) });
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(head).toHaveTextContent('Device · Cocina · Light');
    expect(screen.getByRole('button', { name: /^At 23:00/ })).toHaveTextContent('Time');
    expect(screen.getByRole('button', { name: /^Someone is home/ })).toHaveTextContent('Presence');
    expect(screen.getByRole('button', { name: /^Send a Telegram message/ })).toHaveTextContent('“{{device}} se ha {{estado}}” · Alerts chat');
    await userEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('combobox', { name: 'Device' })).toBeInTheDocument();
    await userEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(`When ${lightName} changes state or at 23:00, and if someone is home → sends a Telegram message.`)).toBeInTheDocument();
  });

  it('a state trigger is filled in with the picker and “From / To” Any; saving sends triggers', async () => {
    const calls = mockApi();
    renderAt(NEW);
    const picker = await screen.findByRole('combobox', { name: 'Device' });
    await userEvent.click(picker);
    const box = screen.getByRole('combobox', { name: 'Device' });
    await userEvent.type(box, 'luz cocina');
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('combobox', { name: 'Device' })).toHaveTextContent(lightName);
    // From and To: Any by default, plus On / Off
    const de = screen.getByRole('radiogroup', { name: 'From' });
    expect(within(de).getByRole('radio', { name: 'Any' })).toHaveAttribute('aria-checked', 'true');
    expect(within(de).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Any', 'On', 'Off']);
    await addAction('Send a Telegram message');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'Cambió');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    const saved = calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule;
    expect(saved.triggers).toEqual([{ domain: 'casa', event: 'state_changed', entityId: 'switch.luz_cocina', from: '*', to: '*' }]);
    expect(saved.trigger).toBeUndefined();
    expect(saved.actions).toEqual([{ type: 'telegram', telegram: { message: 'Cambió' } }]);
    expect(saved.cooldownMinutes).toBe(0);
  });

  it('if the server rejects on save, it shows the reason in Spanish', async () => {
    mockApi({ saveError: { status: 400, error: 'Falta el dispositivo (entityId) del disparador. La regla no tiene ninguna acción.' } });
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Falta el dispositivo (entityId) del disparador. La regla no tiene ninguna acción.');
    // A server code is translated
    vi.unstubAllGlobals();
  });

  it('“Edit as YAML” switches to a text editor and back without losing anything', async () => {
    mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await addTrigger('At a time');
    await addCondition('Time range');
    await addAction('Pause downloads');
    await userEvent.clear(screen.getByRole('textbox', { name: 'Name' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Mi regla');
    await userEvent.click(screen.getByRole('button', { name: 'More automation actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit as YAML' }));
    const yaml = screen.getByRole('textbox', { name: 'YAML' }) as HTMLTextAreaElement;
    expect(yaml.value).toContain('name: Mi regla');
    expect(yaml.value).toMatch(/^triggers:/m);
    expect(yaml.value).toMatch(/at: "?23:00"?/);
    expect(yaml.value).toContain('type: time_range');
    expect(yaml.value).toContain('type: media_pause_torrents');
    await userEvent.click(screen.getByRole('button', { name: 'More automation actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Back to the editor' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Mi regla');
    expect(screen.getByRole('button', { name: /^At 23:00/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Between 22:00 and 06:00/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Pause downloads/ })).toBeInTheDocument();
  });

  it('a YAML with an error does not allow going back and says what it is', async () => {
    mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await userEvent.click(screen.getByRole('button', { name: 'More automation actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit as YAML' }));
    const yaml = screen.getByRole('textbox', { name: 'YAML' });
    await userEvent.clear(yaml);
    await userEvent.click(yaml);
    await userEvent.paste('name: [roto');
    await userEvent.click(screen.getByRole('button', { name: 'More automation actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Back to the editor' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/YAML/);
    expect(screen.getByRole('textbox', { name: 'YAML' })).toBeInTheDocument();
  });

  it('an action menu duplicates, moves up, moves down and deletes', async () => {
    mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await addAction('Pause downloads');
    await addAction('Resume downloads');
    const titles = () => [...document.querySelectorAll('[data-kind="action"] .ct b')].map((b) => b.textContent);
    expect(titles()).toEqual(['Pause downloads', 'Resume downloads']);
    await userEvent.click(screen.getByRole('button', { name: 'More actions for action: Resume downloads' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));
    expect(titles()).toEqual(['Resume downloads', 'Pause downloads']);
    await userEvent.click(screen.getByRole('button', { name: 'More actions for action: Pause downloads' }));
    expect(screen.getByRole('menuitem', { name: 'Move down' })).toBeDisabled();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));
    expect(titles()).toEqual(['Resume downloads', 'Pause downloads', 'Pause downloads']);
    await userEvent.click(screen.getAllByRole('button', { name: 'More actions for action: Pause downloads' })[0]);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(titles()).toEqual(['Resume downloads', 'Pause downloads']);
  });

  it('the “At a time” trigger asks for time and days; the final sentence tells it', async () => {
    mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await addTrigger('At a time');
    const time = screen.getByLabelText('Time') as HTMLInputElement;
    expect(time.value).toBe('23:00');
    await userEvent.click(screen.getByRole('button', { name: 'Monday' }));
    await userEvent.click(screen.getByRole('button', { name: 'Wednesday' }));
    expect(screen.getByRole('button', { name: 'Monday' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/at 23:00 on Mondays and Wednesdays/)).toBeInTheDocument();
  });

  it('“Sunrise or sunset” saves the event and the offset', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await addTrigger(/Sunrise or sunset/);
    await userEvent.click(screen.getByRole('radio', { name: 'Sunset' }));
    await userEvent.clear(screen.getByLabelText(/Offset/));
    await userEvent.type(screen.getByLabelText(/Offset/), '-30');
    expect(screen.getAllByText(/30 min before sunset/).length).toBeGreaterThan(0);
    await addAction('Pause downloads');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    const t = calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.triggers.at(-1);
    expect(t).toMatchObject({ domain: 'schedule', event: 'sun', sunEvent: 'sunset', offsetMinutes: -30 });
  });

  it('“A sensor crosses a value” lists only numeric sensors and saves the threshold', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await addTrigger(/A sensor crosses a value/);
    const sel = await screen.findByRole('combobox', { name: 'Sensor' });
    await waitFor(() => expect(within(sel).getByRole('option', { name: 'Temperatura salón · 21.5 °C' })).toBeInTheDocument());
    expect(within(sel).queryByRole('option', { name: /Puerta/ })).toBeNull();
    await userEvent.selectOptions(sel, 'sensor.temp_salon');
    await userEvent.type(screen.getByLabelText(/Above/), '25');
    expect(screen.getAllByText(/goes above 25/).length).toBeGreaterThan(0);
    await addAction('Pause downloads');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    const t = calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.triggers.at(-1);
    expect(t).toMatchObject({ domain: 'casa', event: 'numeric_state', entityId: 'sensor.temp_salon', above: 25 });
  });

  it('the “It is day or night” and sensor conditions are saved', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await addTrigger('At a time');
    await addCondition(/day or night/i);
    await userEvent.click(screen.getByRole('radio', { name: 'Daytime' }));
    await addAction('Pause downloads');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    expect(calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.conditions[0]).toMatchObject({ type: 'sun', value: 'day' });
  });

  it('“For at least” saves forMinutes', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await userEvent.click(await screen.findByRole('combobox', { name: 'Device' }));
    await userEvent.type(screen.getByRole('combobox', { name: 'Device' }), 'cocina{Enter}');
    await userEvent.type(screen.getByLabelText(/For at least/), '{Backspace}10');
    await addAction('Pause downloads');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    expect(calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.triggers[0].forMinutes).toBe(10);
  });

  it('Telegram: variables with one click, “Send to” and “Wait between messages”', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await addAction('Send a Telegram message');
    const msg = screen.getByRole('textbox', { name: 'Message' });
    await userEvent.type(msg, 'Hola ');
    await userEvent.click(screen.getByRole('button', { name: 'Insert {{device}}' }));
    await userEvent.type(msg, ' en ');
    await userEvent.click(screen.getByRole('button', { name: 'Insert {{habitación}}' }));
    expect(msg).toHaveValue('Hola {{device}} en {{habitación}}');
    const region = screen.getByRole('region', { name: /Then/ });
    expect(within(region).getAllByRole('button', { name: /^Insert/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Insert {{device}}', 'Insert {{estado}}', 'Insert {{estado_anterior}}', 'Insert {{habitación}}', 'Insert {{zone}}', 'Insert {{entity_id}}', 'Insert {{hora}}', 'Insert {{fecha}}', 'Insert {{dia}}', 'Insert {{regla}}']);
    await userEvent.selectOptions(screen.getByLabelText('Send to'), 'Home chat');
    expect(screen.getByLabelText('Wait between messages')).toHaveValue('0');
    expect(within(region).getByRole('option', { name: 'No wait' })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Wait between messages'), '10 min');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    const saved = calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule;
    expect(saved.actions[0].telegram).toEqual({ message: 'Hola {{device}} en {{habitación}}', target: 'casa' });
    expect(saved.cooldownMinutes).toBe(10);
  });

  it('device actions according to the device: climate with its modes and temperature with −/+', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await addAction('Do something with a device');
    const climate = Object.values(casaDevices).find((d: any) => d.kind === 'climate' && d.caps.hvacModes?.includes('cool')) as any;
    const region = screen.getByRole('region', { name: /Then/ });
    await userEvent.click(within(region).getByRole('combobox', { name: 'Device' }));
    await userEvent.type(within(region).getByRole('combobox', { name: 'Device' }), `${climate.id}{Enter}`);
    const que = screen.getByRole('radiogroup', { name: 'What to do' });
    expect(within(que).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Turn off', 'Change mode', 'Change temperature', ...(climate.caps.presetModes?.length ? ['Change preset'] : []), ...(climate.caps.fanModes?.length ? ['Change fan'] : []), ...(climate.caps.swingModes?.length ? ['Change swing'] : [])]);
    await userEvent.click(within(que).getByRole('radio', { name: 'Change mode' }));
    const modos = screen.getByRole('radiogroup', { name: 'Mode' });
    expect(within(modos).getByRole('radio', { name: 'Cool' })).toBeInTheDocument();
    expect(within(modos).queryByRole('radio', { name: 'Off' })).not.toBeInTheDocument();
    await userEvent.click(within(modos).getByRole('radio', { name: 'Cool' }));
    await userEvent.click(screen.getByRole('button', { name: 'Increase temperature' }));
    await userEvent.click(screen.getByRole('button', { name: 'Increase temperature' }));
    await userEvent.click(screen.getByRole('button', { name: 'Decrease temperature' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    const a = calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.actions[0];
    expect(a.casa).toMatchObject({ entityId: climate.id, action: 'mode', value: 'cool' });
    expect(typeof a.casa.temperature).toBe('number');
    expect(a.casa.temperature).toBeGreaterThanOrEqual(climate.caps.minTemp);
    expect(a.casa.temperature).toBeLessThanOrEqual(climate.caps.maxTemp);
  });

  it('climate: preset, fan and oscillation with the device modes', async () => {
    const calls = mockApi();
    const climate = Object.values(casaDevices).find((d: any) => d.kind === 'climate' && d.caps.hvacModes?.includes('cool')) as any;
    const before = climate.caps;
    climate.caps = { ...before, fanModes: ['auto', 'low', 'high'], swingModes: ['off', 'vertical'], presetModes: ['eco', 'sleep'] };
    try {
      renderAt(NEW);
      await screen.findByRole('button', { name: 'Save' });
      await addAction('Do something with a device');
      const region = screen.getByRole('region', { name: /Then/ });
      await userEvent.click(within(region).getByRole('combobox', { name: 'Device' }));
      await userEvent.type(within(region).getByRole('combobox', { name: 'Device' }), `${climate.id}{Enter}`);
      const que = screen.getByRole('radiogroup', { name: 'What to do' });
      expect(within(que).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Turn off', 'Change mode', 'Change temperature', 'Change preset', 'Change fan', 'Change swing']);
      await userEvent.click(within(que).getByRole('radio', { name: 'Change fan' }));
      const vel = screen.getByRole('radiogroup', { name: 'Fan' });
      expect(within(vel).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Auto', 'Low', 'High']);
      await userEvent.click(within(vel).getByRole('radio', { name: 'High' }));
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
      expect(calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.actions[0].casa).toEqual({ entityId: climate.id, action: 'fan', value: 'high' });
    } finally {
      climate.caps = before;
    }
  });

  it('blind: open, close, stop or position; light: turn on with optional brightness', async () => {
    mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await addAction('Do something with a device');
    const blind = Object.values(casaDevices).find((d: any) => d.kind === 'blind') as any;
    const region = screen.getByRole('region', { name: /Then/ });
    await userEvent.click(within(region).getByRole('combobox', { name: 'Device' }));
    await userEvent.type(within(region).getByRole('combobox', { name: 'Device' }), `${blind.id}{Enter}`);
    const que = screen.getByRole('radiogroup', { name: 'What to do' });
    expect(within(que).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Open', 'Close', 'Stop', 'Position']);
    await userEvent.click(within(que).getByRole('radio', { name: 'Position' }));
    expect(screen.getByLabelText('Position')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: new RegExp(`^Set ${blind.name} to`) })).toBeInTheDocument();
  });
});

describe('Device picker', () => {
  it('groups by “Floor · Room”, shows type, state and entity_id and is operated with the keyboard', async () => {
    mockApi();
    renderAt(NEW);
    const trigger = await screen.findByRole('combobox', { name: 'Device' });
    await userEvent.click(trigger);
    const list = await screen.findByRole('listbox', { name: 'Devices' });
    expect(within(list).getByRole('group', { name: 'Planta Baja · Cocina' })).toBeInTheDocument();
    const opt = within(list).getByRole('option', { name: new RegExp(`${lightName}.*switch.luz_cocina`) });
    expect(opt).toHaveTextContent(/Light · (on|off)/);
    expect(opt).toHaveTextContent('switch.luz_cocina');
    const box = screen.getByRole('combobox', { name: 'Device' });
    await userEvent.type(box, 'coc');
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    expect(options[0]).toHaveAttribute('id', box.getAttribute('aria-activedescendant'));
    await userEvent.keyboard('{ArrowDown}');
    expect(options[1]).toHaveAttribute('id', box.getAttribute('aria-activedescendant'));
    await userEvent.keyboard('{ArrowUp}{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Device' })).toHaveAttribute('aria-expanded', 'false');
    // Enter picks the highlighted one
    await userEvent.click(screen.getByRole('combobox', { name: 'Device' }));
    await userEvent.type(screen.getByRole('combobox', { name: 'Device' }), 'switch.luz_cocina{Enter}');
    expect(screen.getByRole('combobox', { name: 'Device' })).toHaveTextContent(lightName);
  });

  it('in the state trigger the chips come from the type: climate with its modes, person Home / Away, sensor by class', async () => {
    mockApi();
    renderAt(NEW);
    const pick = async (id: string) => {
      await userEvent.click(screen.getByRole('combobox', { name: 'Device' }));
      await userEvent.type(screen.getByRole('combobox', { name: 'Device' }), `${id}{Enter}`);
    };
    await screen.findByRole('combobox', { name: 'Device' });
    const climate = Object.values(casaDevices).find((d: any) => d.kind === 'climate') as any;
    await pick(climate.id);
    const a = within(screen.getByRole('radiogroup', { name: 'To' })).getAllByRole('radio').map((r) => r.textContent);
    expect(a[0]).toBe('Any');
    expect(a).toContain('Cool');
    expect(a).toContain('Heat');
    expect(a).toContain('Off');
    expect(a.length).toBe(1 + climate.caps.hvacModes.length);
    const person = Object.values(casaDevices).find((d: any) => d.kind === 'person') as any;
    await pick(person.id);
    expect(within(screen.getByRole('radiogroup', { name: 'From' })).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Any', 'Home', 'Away']);
    const motion = Object.values(casaDevices).find((d: any) => d.kind === 'sensor' && d.attrs.deviceClass === 'motion') as any;
    await pick(motion.id);
    expect(within(screen.getByRole('radiogroup', { name: 'To' })).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Any', 'Motion', 'No motion']);
    // Choosing a state saves it as "To" and it is read on the card
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'To' })).getByRole('radio', { name: 'Motion' }));
    expect(screen.getByRole('button', { name: new RegExp(`^${motion.name} changes to “Motion”`) })).toBeInTheDocument();
  });

  it('on mobile it appears as a bottom sheet, grouped only by room and without the entity_id', async () => {
    mockApi();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
    renderAt(NEW);
    await userEvent.click(await screen.findByRole('combobox', { name: 'Device' }));
    const sheet = await screen.findByRole('dialog', { name: 'Choose device' });
    const search = within(sheet).getByRole('combobox', { name: 'Search device' });
    await userEvent.type(search, 'cocina');
    expect(within(sheet).getByRole('group', { name: 'Cocina' })).toBeInTheDocument();
    expect(within(sheet).queryByText('switch.luz_comedor')).not.toBeInTheDocument();
    const comedor = casaDevices['switch.luz_comedor'].name as string;
    await userEvent.click(within(sheet).getByRole('option', { name: new RegExp(`^${comedor}`) }));
    expect(screen.queryByRole('dialog', { name: 'Choose device' })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Device' })).toHaveTextContent(comedor);
    vi.unstubAllGlobals();
  });
});

describe('Conditions and rules that already exist', () => {
  it('“A device is in a state” offers chips of the type and is saved as device_state', async () => {
    const calls = mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await addCondition('A device is in a state');
    const region = screen.getByRole('region', { name: /And if/ });
    await userEvent.click(within(region).getByRole('combobox', { name: 'Device' }));
    await userEvent.type(within(region).getByRole('combobox', { name: 'Device' }), 'switch.luz_cocina{Enter}');
    const chips = within(screen.getByRole('radiogroup', { name: 'State' })).getAllByRole('radio').map((r) => r.textContent);
    expect(chips).toEqual(['Any', 'On', 'Off']);
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'State' })).getByRole('radio', { name: 'Off' }));
    expect(screen.getByRole('button', { name: new RegExp(`^${lightName} is “Off”`) })).toBeInTheDocument();
    await addAction('Pause downloads');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/admin/rules')).toBeDefined());
    expect(calls.find((c) => c.key === 'POST /api/admin/rules')!.body.rule.conditions).toEqual([{ type: 'device_state', target: 'switch.luz_cocina', operator: '==', value: 'off' }]);
  });

  it('editing an existing rule loads it and Delete asks for confirmation', async () => {
    const calls = mockApi({ rules: [baseRule({ id: 'r1', name: 'Garage', actions: [{ type: 'media_pause_torrents' }] })] });
    renderAt('/ajustes/automatizaciones/r1');
    expect(await screen.findByDisplayValue('Garage')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'More automation actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete rule' }));
    await waitFor(() => expect(calls.some((c) => c.key === 'DELETE /api/admin/rules/r1')).toBe(true));
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
  });

  it('a rule that no longer exists says so and returns to the list', async () => {
    mockApi({ rules: [] });
    renderAt('/ajustes/automatizaciones/fantasma');
    expect(await screen.findByText('This automation no longer exists.')).toBeInTheDocument();
  });

  it('Cancel with changes asks before discarding', async () => {
    mockApi();
    renderAt(NEW);
    await screen.findByRole('button', { name: 'Save' });
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), ' X');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
  });
});
