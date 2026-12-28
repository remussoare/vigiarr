import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('rejects a key that is not 32 bytes', () => {
    expect(() => loadConfig({ VIGIARR_SECRET_KEY: randomBytes(16).toString('base64') })).toThrow(/VIGIARR_SECRET_KEY/);
  });
  it('uses the default values', () => {
    const c = loadConfig({ VIGIARR_SECRET_KEY: randomBytes(32).toString('base64') });
    expect(c.port).toBe(8080);
    expect(c.dataDir).toBe('/data');
    expect(c.secretKey.length).toBe(32);
    expect(c.publicUrl).toBeUndefined();
  });
});
