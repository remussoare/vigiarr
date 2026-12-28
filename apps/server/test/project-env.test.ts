import { describe, it, expect } from 'vitest';
import { findUndefinedRefs, listEnvVars, parseEnvVars } from '../src/server/projects/env.js';

describe('.env variables', () => {
  it('distinguishes defined, empty and absent without returning values', () => {
    const text = '# comentario\nexport DB_PASS=secreto\nVACIA=\nPUID=1000\nDB_PASS=otra\n';
    const vars = listEnvVars(text);
    expect(vars.find((v) => v.key === 'DB_PASS')).toMatchObject({ state: 'set', masked: '••••' });
    expect(vars.find((v) => v.key === 'VACIA')).toMatchObject({ state: 'empty', masked: '' });
    expect(vars.find((v) => v.key === 'PUID')).toMatchObject({ state: 'set' });
    expect(vars.find((v) => v.key === 'AUSENTE')).toBeUndefined();
    const dump = JSON.stringify(vars);
    expect(dump).not.toContain('secreto');
    expect(dump).not.toContain('otra');
  });

  it('parses quotes and export', () => {
    const vars = parseEnvVars('A="ho la"\nB=\'x=y\'\nexport C=3\nMAL FORMADO\n');
    expect(vars).toMatchObject([
      { key: 'A', value: 'ho la' },
      { key: 'B', value: 'x=y' },
      { key: 'C', value: '3' },
    ]);
  });

  it('detects undefined references and ignores $$ escapes', () => {
    const compose = 'image: ${IMG:-x}\nports: ["$PUERTO:80"]\ncmd: $$LITERAL ${FALTA}';
    expect(findUndefinedRefs(compose, new Set(['IMG']))).toEqual(['FALTA', 'PUERTO']);
  });
});
