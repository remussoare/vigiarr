import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { encryptSecret, decryptSecret } from '../src/crypto/secrets.js';

const k = randomBytes(32);
describe('encrypted secrets', () => {
  it('round trip', () => expect(decryptSecret(encryptSecret('abc', k), k)).toBe('abc'));
  it('two encryptions of the same text differ', () => expect(encryptSecret('abc', k)).not.toBe(encryptSecret('abc', k)));
  it('another key does not decrypt', () => expect(() => decryptSecret(encryptSecret('abc', k), randomBytes(32))).toThrow());
});
