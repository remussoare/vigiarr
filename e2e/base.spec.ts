import { test, expect, type Page } from '@playwright/test';
import { generate } from 'otplib';

const ADMIN = { user: 'admin', pass: 'contraseña-admin-1' };
const FAMILY = { user: 'ana', pass: 'contraseña-familia' };
let adminSecret = '';
const usedCodes = new Set<string>();
test.describe.configure({ mode: 'serial' });
const hola = (u: string) => `Hello, ${u[0].toUpperCase()}${u.slice(1)}`;

async function shot(page: Page, name: string) {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `e2e/screens/${name}-${w}.png` });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow, `${name} has no horizontal overflow at ${w}px`).toBe(false);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('setup, two-factor, settings and family permissions', async ({ page, browser }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Create administrator' })).toBeVisible();
  await page.getByLabel('Username').fill(ADMIN.user);
  await page.getByLabel('Password').fill(ADMIN.pass);
  await page.getByRole('button', { name: 'Create' }).click();

  await expect(page.getByAltText('QR code for the authenticator app')).toBeVisible();
  const secret = (await page.locator('.mono-label').last().textContent())!.trim();
  adminSecret = secret;
  await page.getByLabel('6-digit code').fill(await generate({ secret }));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('heading', { name: hola(ADMIN.user) })).toBeVisible();
  await shot(page, 'inicio-perla');

  await page.getByLabel('Settings').click();
  const glances = page.getByRole('region', { name: 'Glances' });
  await glances.getByRole('button', { name: 'Glances' }).click();
  await glances.getByLabel('URL').fill('http://192.168.1.2:61208');
  await glances.getByRole('button', { name: 'Save' }).click();
  await shot(page, 'ajustes-perla');

  await page.reload();
  await glances.getByRole('button', { name: 'Glances' }).click();
  await expect(glances.getByLabel('URL')).toHaveValue('http://192.168.1.2:61208');

  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByRole('button', { name: 'Add user' }).click();
  const form = page.locator('form', { has: page.getByRole('button', { name: 'Create' }) });
  await form.getByLabel('Username').fill(FAMILY.user);
  await form.getByLabel('Password').fill(FAMILY.pass);
  await form.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText(FAMILY.user, { exact: true })).toBeVisible();

  const ctx = await browser.newContext({ colorScheme: 'dark' });
  const fam = await ctx.newPage();
  await fam.goto('/');
  await fam.getByLabel('Username').fill(FAMILY.user);
  await fam.getByLabel('Password').fill(FAMILY.pass);
  await fam.getByRole('button', { name: 'Sign in' }).click();
  await expect(fam.getByRole('heading', { name: hola(FAMILY.user) })).toBeVisible();
  await expect(fam.getByLabel('Settings')).toHaveCount(0);
  // New users get the Graphite theme.
  await expect(fam.locator('html')).toHaveAttribute('data-theme', 'grafito');
  await shot(fam, 'inicio-noche');
  await fam.goto('/ajustes/conexiones');
  await expect(fam.getByRole('heading', { name: hola(FAMILY.user) })).toBeVisible();
  await ctx.close();
});

async function loginAdmin(page: Page) {
  await page.goto('/');
  await page.getByLabel('Username').fill(ADMIN.user);
  await page.getByLabel('Password').fill(ADMIN.pass);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // The previous code was already used: the one from the next 30 s interval is also valid (and if that was used too, wait for the next one).
  let code = await generate({ secret: adminSecret, epoch: Math.floor(Date.now() / 1000) + 30 });
  while (usedCodes.has(code)) {
    await page.waitForTimeout(2000);
    code = await generate({ secret: adminSecret, epoch: Math.floor(Date.now() / 1000) + 30 });
  }
  usedCodes.add(code);
  await page.getByLabel('6-digit code').fill(code);
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('heading', { name: hola(ADMIN.user) })).toBeVisible();
}

test('server: status, RAID, containers, detail page and family permissions', async ({ page, browser }) => {
  await loginAdmin(page);
  await page.goto('/servidor');
  await expect(page.getByText('jellyfin', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Space' }).getByText('/mnt/datos')).toBeVisible();
  await shot(page, 'servidor-perla');

  await page.getByRole('navigation', { name: 'Main menu' }).getByRole('link', { name: 'Disks & RAID' }).click();
  await expect(page.getByRole('region', { name: 'RAID md0' }).getByText('Correct')).toBeVisible();
  await shot(page, 'discos-perla');

  await page.getByRole('navigation', { name: 'Main menu' }).getByRole('link', { name: 'Docker' }).click();
  const radarr = page.getByRole('region', { name: 'radarr' });
  await radarr.getByRole('button', { name: 'Start' }).click();
  await expect(radarr.getByRole('button', { name: 'Stop' })).toBeVisible();
  await radarr.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('dialog', { name: 'Stop radarr?' }).getByRole('button', { name: 'Stop' }).click();
  await expect(radarr.getByRole('button', { name: 'Start' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'vigiarr' }).getByText('This is Vigiarr')).toBeVisible();
  await shot(page, 'contenedores-perla');

  await page.getByRole('link', { name: 'sonarr', exact: true }).click();
  await page.getByRole('button', { name: 'Configuration' }).click();
  await expect(page.getByText('Variables')).toBeVisible();
  // In the Variables list the value is hidden; only the "docker inspect" block (admin only) shows it raw.
  await expect(page.getByText('demo-secreto').and(page.locator(':not(pre)'))).toHaveCount(0);
  await expect(page.getByText('••••')).toBeVisible();

  const ctx = await browser.newContext({ colorScheme: 'dark' });
  const fam = await ctx.newPage();
  await fam.goto('/');
  await fam.getByLabel('Username').fill(FAMILY.user);
  await fam.getByLabel('Password').fill(FAMILY.pass);
  await fam.getByRole('button', { name: 'Sign in' }).click();
  await expect(fam.getByRole('heading', { name: hola(FAMILY.user) })).toBeVisible();
  await fam.goto('/docker/contenedores');
  await expect(fam.getByRole('region', { name: 'sonarr' })).toBeVisible();
  await expect(fam.getByRole('button', { name: 'Update' })).toHaveCount(0);
  await expect(fam.getByRole('button', { name: 'Delete' })).toHaveCount(0);
  await shot(fam, 'contenedores-noche');
  await fam.goto('/servidor');
  await expect(fam.getByRole('region', { name: 'Space' }).getByText('/mnt/datos')).toBeVisible();
  await shot(fam, 'servidor-noche');
  await ctx.close();
});

test('Nordic theme: three container views, tabbed page and terminal', async ({ page }) => {
  await loginAdmin(page);
  await page.goto('/ajustes');
  await page.getByRole('navigation', { name: 'Main menu' }).getByRole('link', { name: 'Appearance' }).click();
  await page.getByRole('radiogroup', { name: 'Your theme' }).getByRole('radio', { name: 'Nordic' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'nordic');

  await page.goto('/docker/contenedores');
  const jelly = page.getByRole('region', { name: 'jellyfin' });
  await expect(jelly).toBeVisible();
  await expect(jelly.getByRole('meter', { name: 'CPU' })).toBeVisible();
  await expect(jelly.getByRole('link', { name: '8096' })).toHaveAttribute('href', /:8096$/);
  await shot(page, 'contenedores-cristal-filas');
  await page.getByRole('button', { name: /Filters/ }).click();
  await page.getByRole('group', { name: 'Filters' }).getByText('Only with problems').click();
  await expect(page.getByRole('region', { name: 'jellyfin' })).toHaveCount(0);
  await shot(page, 'contenedores-cristal-filtros');
  await page.getByRole('group', { name: 'Filters' }).getByText('Only with problems').click();
  await page.keyboard.press('Escape');

  // "⋯" menu: pause and resume
  const sonarr = page.getByRole('region', { name: 'sonarr' });
  await sonarr.getByRole('button', { name: 'More actions' }).click();
  await shot(page, 'contenedores-cristal-menu');
  await page.getByRole('menuitem', { name: 'Pause' }).click();
  await expect(sonarr.getByText('Paused')).toBeVisible();
  await sonarr.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Resume' }).click();
  await expect(sonarr.getByText('Paused')).toHaveCount(0);

  // Delete via the dialog
  const radarr = page.getByRole('region', { name: 'radarr' });
  await radarr.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Delete radarr' });
  await expect(dlg.getByRole('button', { name: 'Delete' })).toBeDisabled();
  await dlg.getByRole('textbox').fill('radarr');
  await shot(page, 'contenedores-cristal-eliminar');
  await dlg.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('region', { name: 'radarr' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Tiles' }).click();
  const tile = page.getByRole('region', { name: 'jellyfin' });
  await expect(tile).toBeVisible();
  // Since c8f5689 the tiles have no hover buttons: the actions are in the corner "⋯" menu.
  await tile.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Restart' })).toBeVisible();
  await page.keyboard.press('Escape');
  await shot(page, 'contenedores-cristal-baldosas');
  await page.getByRole('radio', { name: 'Cards' }).click();
  await expect(page.getByRole('region', { name: 'jellyfin' })).toBeVisible();
  await shot(page, 'contenedores-cristal-tarjetas');
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Cards' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: 'Rows' }).click();

  await page.getByRole('link', { name: 'jellyfin', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'jellyfin' })).toBeVisible();
  await shot(page, 'contenedor-cristal-resumen');
  await page.getByRole('button', { name: 'Logs' }).click();
  await expect(page.getByText(/live/)).toBeVisible();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: '+ Add link' }).click();
  await page.getByRole('textbox', { name: 'Link 2' }).fill('https://jellyfin.example.com');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  await shot(page, 'contenedor-cristal-editar');
  await page.getByRole('button', { name: 'Summary' }).click();
  await expect(page.getByRole('link', { name: 'https://jellyfin.example.com' })).toBeVisible();

  await page.getByRole('button', { name: 'Terminal' }).click();
  await page.getByRole('button', { name: 'Open terminal' }).click();
  await expect(page.getByText('Terminal · connected')).toBeVisible();
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('ls');
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('bin  config  data');
  await shot(page, 'contenedor-cristal-terminal');
  await page.goto('/servidor/discos');
  await expect(page.getByRole('region', { name: 'RAID md0' })).toBeVisible();
  await shot(page, 'discos-cristal');

  await page.goto('/servidor');
  await expect(page.getByRole('region', { name: 'CPU' }).getByRole('meter', { name: 'Core 1' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'GPU' })).toBeVisible();
  await shot(page, 'servidor-cristal');
  const hist = page.getByRole('region', { name: 'History' });
  await expect(hist).toBeVisible();
  await hist.getByRole('button', { name: /View: CPU/ }).click();
  await page.getByRole('option', { name: 'Memory' }).click();
  await expect(hist.getByRole('button', { name: /View: Memory/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Read / write' })).toBeVisible();
  await expect(page.getByText(/full in|calculating|stable/).first()).toBeVisible();
  await shot(page, 'servidor-cristal-historial');
});

test('activity center: side drawer with scheduled tasks and collapsible history', async ({ page }) => {
  await loginAdmin(page);
  await page.goto('/docker/contenedores');
  await page.getByRole('navigation', { name: 'Main menu' }).getByRole('button', { name: 'Activity' }).click();
  const dlg = page.getByRole('dialog', { name: 'Activity' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('group', { name: 'Filter history' })).toBeVisible();
  await expect(dlg.getByText('History')).toBeVisible();
  // Scheduled starts collapsed as an accordion: it opens when its title is clicked (the first of the two "Scheduled" matches).
  await expect(dlg.getByText('SMART short test', { exact: true })).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Scheduled' }).first().click();
  await expect(dlg.getByText('SMART short test', { exact: true })).toBeVisible();
  // History filter: failures only.
  await dlg.getByRole('group', { name: 'Filter history' }).getByRole('button', { name: 'Failures' }).click();
  await expect(dlg.getByText('radarr · Update')).toBeVisible();
  await dlg.getByRole('group', { name: 'Filter history' }).getByRole('button', { name: 'All' }).click();
  // The history starts collapsed: the steps are not visible but the failure reason can be read in the row; clicking the title opens the steps.
  const row = dlg.getByRole('button', { name: /radarr · Update/ });
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(dlg.getByText('Stop radarr')).toHaveCount(0);
  await expect(dlg.getByText(/name is already in use/)).toBeVisible();
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(dlg.getByText('Stop radarr')).toBeVisible();
  await shot(page, 'actividad-cristal');
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);

  // Vigiarr announces a new version; the dialog can be opened and closed without applying anything.
  await page.goto('/docker/contenedores/vigiarr');
  await page.getByRole('button', { name: /Update Vigiarr/ }).click();
  await expect(page.getByRole('dialog', { name: 'Update Vigiarr?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Update Vigiarr?' })).toHaveCount(0);
});

test('activity center on mobile: opens from "More", full width, and returns focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginAdmin(page);
  await page.goto('/mas');
  const opener = page.getByRole('main').getByRole('button', { name: /Activity/ });
  await opener.click();
  const dlg = page.getByRole('dialog', { name: 'Activity' });
  await expect(dlg).toBeVisible();
  const box = await dlg.boundingBox();
  expect(Math.round(box!.width)).toBe(390);
  await shot(page, 'actividad-movil');
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('Home: three floors, Salón window, garage, Energy and family permissions', async ({ page, browser }) => {
  await loginAdmin(page);
  await page.goto('/ajustes/apariencia');
  await page.getByRole('radiogroup', { name: 'Your theme' }).getByRole('radio', { name: 'Graphite' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'grafito');

  // Home shows the three floors
  await page.goto('/');
  for (const planta of ['Planta Baja', 'Planta Alta', 'Exterior']) await expect(page.getByRole('region', { name: planta })).toBeVisible();
  const baja = page.getByRole('region', { name: 'Planta Baja' });
  for (const hab of ['Salón', 'Cocina']) await expect(baja.getByText(hab, { exact: true })).toBeVisible();
  await expect(baja.getByText('Pasillo', { exact: true })).toHaveCount(0); // nothing to control: it is hidden
  await expect(page.getByRole('link', { name: /Energy now/ })).toBeVisible();
  await shot(page, 'casa-inicio');

  // Salón window: turn on Centro → the Salón card turns amber
  await page.getByRole('button', { name: /^Salón/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Salón' });
  await expect(dlg).toBeVisible();
  // In the real snapshot the Terraza is on: turn it off to see the change.
  const terraza = dlg.getByRole('button', { name: /^Terraza/ });
  if ((await terraza.getAttribute('aria-pressed')) === 'true') await terraza.click();
  await expect(terraza).toHaveAttribute('aria-pressed', 'false');
  await shot(page, 'casa-salon');
  await dlg.getByRole('button', { name: /^Centro/ }).click();
  await expect(dlg.getByRole('button', { name: /^Centro/ })).toHaveAttribute('aria-pressed', 'true');
  await dlg.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('button', { name: /^Salón/ })).toHaveClass(/\bon\b/);
  await page.getByRole('button', { name: /^Salón/ }).click();
  await page.getByRole('dialog', { name: 'Salón' }).getByRole('button', { name: 'Turn off all' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^Salón/ })).not.toHaveClass(/\bon\b/);

  // Garaje: slide to the end → "Abriendo…"
  const garaje = page.getByRole('group', { name: 'Quick actions' }).getByRole('button', { name: /Shelly Puerta Entrada/ });
  const knob = garaje.locator('.trk i');
  // The buttons at the top change width when lights are turned off: wait for them to settle before measuring.
  await expect(page.getByRole('button', { name: /Turn off lights \(none on\)/ })).toBeVisible();
  const drag = async (dx: number) => {
    const box = (await knob.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 6 });
    await page.mouse.up();
  };
  await drag(12); // halfway: does nothing
  await expect(garaje).toHaveAttribute('aria-label', /^Open /); // the slider shows no state text: its label says what it will do
  await drag(40); // all the way
  await expect(garaje).toHaveAttribute('aria-label', /^Close /); // moving: it is no longer "closed"

  // Energy
  await page.getByRole('link', { name: /Energy now/ }).click();
  await expect(page).toHaveURL(/\/energia$/);
  await expect(page.locator('.hl .k', { hasText: 'Solar' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Car charging' })).toContainText('There is no charger yet');
  await shot(page, 'casa-energia');

  // Security (with the cameras) and views by type
  await page.goto('/camaras');
  await expect(page.getByText('Not found')).toBeVisible();
  await page.goto('/casa/seguridad');
  await expect(page.getByRole('region', { name: 'Cameras' }).locator('figure.cam').first()).toBeVisible();
  await page.goto('/casa/luces');
  await expect(page.getByRole('heading', { name: 'Lights' })).toBeVisible();

  // Settings › Home (admin)
  await page.goto('/ajustes/casa');
  await expect(page.getByRole('tab', { name: 'Devices' })).toBeVisible();

  // Family: Home works and /ajustes/casa does not exist
  const ctx = await browser.newContext({ colorScheme: 'dark' });
  const fam = await ctx.newPage();
  await fam.goto('/');
  await fam.getByLabel('Username').fill(FAMILY.user);
  await fam.getByLabel('Password').fill(FAMILY.pass);
  await fam.getByRole('button', { name: 'Sign in' }).click();
  await expect(fam.getByRole('heading', { name: hola(FAMILY.user) })).toBeVisible();
  await expect(fam.getByRole('region', { name: 'Planta Baja' })).toBeVisible();
  await fam.goto('/ajustes/casa');
  await expect(fam.getByRole('heading', { name: 'Not found' })).toBeVisible();
  await ctx.close();
});

test('automations: create a rule with the editor (state Any → Telegram) and save it', async ({ page }) => {
  await loginAdmin(page);
  await page.goto('/ajustes/automatizaciones');
  await page.getByRole('button', { name: /New rule/ }).click();

  // Its own page, not a window
  await expect(page).toHaveURL(/\/ajustes\/automatizaciones\/nueva$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Name' }).fill('Kitchen light via Telegram');

  // Trigger: a device changes state (From / To: Any), chosen with the search box
  await page.getByRole('combobox', { name: 'Device' }).click();
  await page.getByRole('combobox', { name: 'Device' }).fill('luz_cocina');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('radiogroup', { name: 'From' }).getByRole('radio', { name: 'Any' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radiogroup', { name: 'To' }).getByRole('radio', { name: 'Any' })).toHaveAttribute('aria-checked', 'true');

  // Action: Telegram with variables
  await page.getByRole('button', { name: 'Add action' }).click();
  await page.getByRole('menuitem', { name: 'Send a Telegram message' }).click();
  await page.getByRole('textbox', { name: 'Message' }).fill('💡 ');
  await page.getByRole('button', { name: 'Insert {{device}}' }).click();
  await page.getByRole('textbox', { name: 'Message' }).press('End');
  await page.getByRole('textbox', { name: 'Message' }).pressSequentially(' has ');
  await page.getByRole('button', { name: 'Insert {{estado}}' }).click();
  await expect(page.locator('.sum')).toContainText('changes state → sends a Telegram message.');
  // Buttons: a link and one that removes the buttons; the editor footer does not overflow at the sides at 390 px
  await page.getByRole('button', { name: 'Add button' }).click();
  await page.getByRole('textbox', { name: 'Text' }).fill('Open Vigiarr');
  await page.getByRole('combobox', { name: 'On press' }).click();
  await page.getByRole('option', { name: /Open a link/ }).click();
  await expect(page.getByRole('textbox', { name: 'Link' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  for (const name of ['Cancel', 'Test', 'Save']) {
    const box = await page.locator('.foot').getByRole('button', { name }).boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 390, `${name} inside the screen at 390px`).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'automatizaciones-editor');

  // Save: returns to the list and the rule shows up with its sentence
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/\/ajustes\/automatizaciones$/);
  await expect(page.getByText('Kitchen light via Telegram', { exact: true })).toBeVisible();
  await expect(page.getByText(/changes state → sends a Telegram message/)).toBeVisible();

  // It reopens as it was saved
  await page.getByRole('button', { name: 'Edit Kitchen light via Telegram' }).click();
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Kitchen light via Telegram');
  await page.getByRole('button', { name: /^Send a Telegram message/ }).first().click();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('💡 {{device}} has {{estado}}');
});
