import { describe, it, expect } from 'vitest';
import { makeApp } from './helpers.js';

describe('GET /api/health', () => {
  it('responds ok, the version and the startup (to detect that it came back after updating itself)', async () => {
    const before = Date.now();
    const { app } = await makeApp({ version: '1.2.3' });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.version).toBe('1.2.3');
    expect(body.startedAt).toBeGreaterThanOrEqual(before);
    expect(body.startedAt).toBeLessThanOrEqual(Date.now());
  });
});
