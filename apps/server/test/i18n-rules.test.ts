import { describe, it, expect, afterEach } from 'vitest';
import { yamlToRule } from '@vigiarr/shared';
import { setLanguage } from '../src/i18n/index.js';
import { stateLabelEs, globalVars } from '../src/rules/labels.js';
import { ruleProblems, yamlErrorText } from '../src/rules/support.js';
import { defaultTemplates } from '../src/rules/templates.js';
import { buildSystemPrompt } from '../src/rules/ai.js';

/** Texts of the rules area in both languages; the language is restored after each test. */
afterEach(() => setLanguage('en'));

describe('rules: texts in the panel language', () => {
  it('states and days: English by default, Spanish when switched', () => {
    expect(stateLabelEs(undefined, 'on')).toBe('on');
    expect(stateLabelEs({ kind: 'sensor', attrs: { deviceClass: 'door' } } as never, 'on')).toBe('open');
    expect(stateLabelEs(undefined, 'otro_estado')).toBe('otro_estado');
    setLanguage('es');
    expect(stateLabelEs(undefined, 'on')).toBe('encendido');
    expect(stateLabelEs({ kind: 'sensor', attrs: { deviceClass: 'door' } } as never, 'on')).toBe('abierto');
    expect(globalVars('r', Date.UTC(2026, 9, 19, 12)).dia).toBe('lunes');
  });

  it('validation problems come out in Spanish and variable names are not translated', () => {
    const rule = { id: 'a', name: 'a', description: '', category: 'hibrido', enabled: true, cooldownMinutes: 0, triggers: [], conditions: [], actions: [], triggerCount: 0, createdAt: 0, updatedAt: 0 } as never;
    expect(ruleProblems(rule)).toContain('The rule has no trigger.');
    setLanguage('es');
    expect(ruleProblems(rule)).toContain('La regla no tiene ningún disparador.');
  });

  it('example templates are translated but keep ids and {{variables}}', () => {
    const en = defaultTemplates().find((x) => x.id === 'tpl-media-imported')!;
    setLanguage('es');
    const es = defaultTemplates().find((x) => x.id === 'tpl-media-imported')!;
    expect(en.name).toBe('New release alert on Jellyfin');
    expect(es.name).toBe('Aviso de Estreno en Jellyfin');
    expect(es.actions[0].alert?.title).toContain('{{title}}');
    expect(en.actions[0].alert?.title).toContain('{{title}}');
    expect(es.triggers).toEqual(en.triggers);
  });

  it('yamlToRule errors: codes that the consumer translates', () => {
    const bad = yamlToRule('solo texto');
    expect(bad.error).toEqual({ code: 'not_object' });
    const field = yamlToRule('id: x\nname: x\ncooldownMinutes: 99999\nactions: []\n');
    expect(field.error).toMatchObject({ code: 'invalid_field', params: { path: 'cooldownMinutes' } });
    expect(yamlErrorText(bad.error!)).toBe('The YAML content must be a valid object.');
    setLanguage('es');
    expect(yamlErrorText(bad.error!)).toBe('El contenido YAML debe ser un objeto válido.');
    expect(yamlErrorText(field.error!)).toMatch(/^Error en cooldownMinutes: /);
  });

  it('the AI prompt is in English with the panel language clause', () => {
    const en = buildSystemPrompt('ctx');
    expect(en).toContain('You are the AI engine of Vigiarr');
    expect(en).toContain('in English');
    expect(en).toContain('{{habitación}}');
    const es = buildSystemPrompt('ctx', { language: 'es' });
    expect(es).toContain('in Spanish');
    expect(es).not.toContain('in English');
    setLanguage('es');
    expect(buildSystemPrompt('ctx')).toContain('in Spanish');
  });
});
