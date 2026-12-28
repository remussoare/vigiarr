import { describe, it, expect, afterEach } from 'vitest';
import type { AlertItem } from '@vigiarr/shared';
import { setLanguage } from '../src/i18n/index.js';
import { doneLine, failLine } from '../src/botones/text.js';
import { outcomeText } from '../src/botones/press.js';
import { sendTelegram, sendTelegramResolution } from '../src/notifications/telegram.js';
import { fetchPoster } from '../src/botones/photo.js';

afterEach(() => setLanguage('en'));

const alert: AlertItem = { id: 'docker:x', level: 'grave', source: 'servidor', title: 'T', detail: 'D', timestamp: 0, icon: 'x' };
const cfg = { enabled: true, botToken: 'tok', chatId: '1' } as never;

async function sentText(fn: (f: typeof fetch) => Promise<unknown>): Promise<string> {
  let text = '';
  await fn((async (_u: unknown, init: { body: string }) => {
    text = JSON.parse(init.body).text;
    return new Response('{"ok":true}', { status: 200 });
  }) as unknown as typeof fetch);
  return text;
}

describe('button and notification texts by language', () => {
  it('English by default', () => {
    expect(doneLine({ kind: 'casa', entityId: 'a', action: 'open' } as never, 'Ana', 0)).toMatch(/^✅ Opened by Ana at \d\d:\d\d$/);
    expect(failLine({ kind: 'casa', entityId: 'a', action: 'open' } as never, 'x')).toBe('❌ Could not open: x');
    expect(outcomeText({ kind: 'unknown' })).toBe('This button is no longer available');
  });

  it('Spanish: gender of the appliance, failure and result', () => {
    setLanguage('es');
    expect(doneLine({ kind: 'casa', entityId: 'a', action: 'open' } as never, 'Ana', 0, { kind: 'blind' })).toMatch(/^✅ Abierta por Ana a las \d\d:\d\d$/);
    expect(doneLine({ kind: 'casa', entityId: 'a', action: 'open' } as never, 'Ana', 0, { kind: 'lock' })).toMatch(/^✅ Abierto por Ana/);
    expect(failLine({ kind: 'dismiss' }, 'x')).toBe('❌ No se pudo quitar los botones: x');
    expect(outcomeText({ kind: 'unknown' })).toBe('Este botón ya no está disponible');
  });

  it('Telegram: level, origin and resolved in the active language', async () => {
    expect(await sentText((f) => sendTelegram(cfg, alert, { fetchImpl: f }))).toContain('[SEVERE]');
    setLanguage('es');
    const t1 = await sentText((f) => sendTelegram(cfg, alert, { fetchImpl: f }));
    expect(t1).toContain('[GRAVE]');
    expect(t1).toContain('Origen: servidor');
    expect(await sentText((f) => sendTelegramResolution(cfg, alert, { fetchImpl: f }))).toContain('[RESUELTO]');
  });

  it('poster reasons in Spanish', async () => {
    setLanguage('es');
    expect(await fetchPoster({}, '')).toEqual({ ok: false, reason: 'el título no tiene póster' });
  });
});
