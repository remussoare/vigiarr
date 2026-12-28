import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { THEMES } from '@vigiarr/shared';

const css = readFileSync(join(__dirname, '../src/theme/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1], body: m[2] }));

describe('Home state tokens', () => {
  const themes = THEMES.filter((t) => t !== 'auto');
  it.each(['--c-lit', '--c-lit-bg', '--c-bat', '--c-home', '--c-sol', '--c-warn'])('%s is defined in all themes', (token) => {
    for (const t of themes) {
      const has = rules.some((r) => (r.sel.includes(`[data-theme='${t}']`) || (t === 'nordic' && r.sel.includes(':root'))) && new RegExp(`${token}\\s*:`).test(r.body));
      expect(has, `${t} ${token}`).toBe(true);
    }
  });
  it('nordic is the light pastel theme with a side dock', () => {
    expect(THEMES).toContain('nordic');
    const n = rules.find((r) => r.sel.includes("[data-theme='nordic']"))!;
    for (const v of ['--bg: #f4f5f8', '--surface: #ffffff', '--surface-2: #f8fafc', '--border: #e2e8f0', '--ink: #141727', '--selected-bg: #121526', 'color-scheme: light']) {
      expect(n.body).toContain(v);
    }
  });
  it('soft-ui is the light neumorphic theme with an indigo dock', () => {
    expect(THEMES).toContain('soft-ui');
    const s = rules.find((r) => r.sel.includes("[data-theme='soft-ui']"))!;
    for (const v of ['--bg: #edf0f7', '--surface: #ffffff', '--border: #e2e8f0', '--selected-bg: #4f46e5', 'color-scheme: light']) {
      expect(s.body).toContain(v);
    }
  });
  it('grafito is a dark theme with the sketch colors', () => {
    expect(THEMES).toContain('grafito');
    const g = rules.find((r) => r.sel.trim() === "[data-theme='grafito']")!;
    for (const v of ['--bg: #100e13', '--surface: #17141b', '--surface-2: #1f1b24', '--surface-3: #2a2530', '--border: #2c2733', '--selected-bg: #a48cf5', 'color-scheme: dark']) expect(g.body).toContain(v);
    expect(rules.some((r) => r.sel.includes("[data-theme='grafito']") && r.body.includes('--c-lit: #f2b544'))).toBe(true);
  });
});
