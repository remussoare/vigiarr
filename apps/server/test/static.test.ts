import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp } from './helpers.js';

function webRoot() {
  const d = mkdtempSync(join(tmpdir(), 'vigiarr-web-'));
  writeFileSync(join(d, 'index.html'), '<!doctype html><title>Vigiarr</title>');
  mkdirSync(join(d, 'assets'));
  writeFileSync(join(d, 'assets', 'app.js'), 'console.log(1)');
  return d;
}

describe('compiled web', () => {
  it('serves index.html at / and on app routes', async () => {
    const { app } = await makeApp({ webRoot: webRoot() });
    for (const url of ['/', '/servidor', '/ajustes/conexiones']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(200);
      expect(r.body).toContain('<title>Vigiarr</title>');
    }
  });
  it('serves the static resources', async () => {
    const { app } = await makeApp({ webRoot: webRoot() });
    const r = await app.inject({ method: 'GET', url: '/assets/app.js' });
    expect(r.body).toBe('console.log(1)');
  });
  it('an API route that does not exist is still a 404 JSON', async () => {
    const { app } = await makeApp({ webRoot: webRoot() });
    const r = await app.inject({ method: 'GET', url: '/api/no-existe' });
    expect(r.statusCode).toBe(404);
    expect(r.headers['content-type']).toContain('application/json');
  });

  it('serves files created after startup (rebuilt web)', async () => {
    const root = webRoot();
    const { app } = await makeApp({ webRoot: root });
    writeFileSync(join(root, 'assets', 'nuevo.js'), 'console.log(2)');
    const r = await app.inject({ method: 'GET', url: '/assets/nuevo.js' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('javascript');
  });
  it('a nonexistent resource is 404 JSON', async () => {
    const { app } = await makeApp({ webRoot: webRoot() });
    expect((await app.inject({ method: 'GET', url: '/assets/no-existe.js' })).statusCode).toBe(404);
  });
});
