import { resolveTheme } from '../src/theme/useTheme';

describe('resolveTheme', () => {
  it('auto follows the system', () => {
    expect(resolveTheme('auto', true)).toBe('noche');
    expect(resolveTheme('auto', false)).toBe('nordic');
  });
  it('a fixed theme ignores the system', () => {
    expect(resolveTheme('nordic', true)).toBe('nordic');
    expect(resolveTheme('soft-ui', false)).toBe('soft-ui');
    expect(resolveTheme('noche', false)).toBe('noche');
  });

  it('Amber and Graphite are fixed themes', () => {
    expect(resolveTheme('ambar', false)).toBe('ambar');
    expect(resolveTheme('grafito', true)).toBe('grafito');
  });

  it('obsolete themes resolve to nordic', () => {
    expect(resolveTheme('perla' as any, false)).toBe('nordic');
    expect(resolveTheme('cristal' as any, true)).toBe('nordic');
    expect(resolveTheme('indigo' as any, false)).toBe('nordic');
    expect(resolveTheme('tesla' as any, true)).toBe('nordic');
  });
});
