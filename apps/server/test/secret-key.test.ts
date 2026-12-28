import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';

describe('automatic master key', () => {
  it('without VIGIARR_SECRET_KEY it generates it, saves it in /data and reuses it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vk-'));
    const a = loadConfig({ VIGIARR_DATA_DIR: dir });
    expect(a.secretKey.length).toBe(32);
    const file = join(dir, 'secret.key');
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o077).toBe(0);
    const b = loadConfig({ VIGIARR_DATA_DIR: dir });
    expect(b.secretKey.equals(a.secretKey)).toBe(true);
    expect(readFileSync(file, 'utf8').trim()).toBe(a.secretKey.toString('base64'));
  });
  it('if VIGIARR_SECRET_KEY is defined, it takes precedence and no file is created', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vk-'));
    const k = randomBytes(32);
    expect(loadConfig({ VIGIARR_DATA_DIR: dir, VIGIARR_SECRET_KEY: k.toString('base64') }).secretKey.equals(k)).toBe(true);
    expect(existsSync(join(dir, 'secret.key'))).toBe(false);
  });
  it('a defined but invalid key is still an error', () => {
    expect(() => loadConfig({ VIGIARR_DATA_DIR: '/tmp', VIGIARR_SECRET_KEY: 'corta' })).toThrow(/VIGIARR_SECRET_KEY/);
  });
});
