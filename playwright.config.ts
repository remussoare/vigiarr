import { defineConfig } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 8099;
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  use: { baseURL: `http://localhost:${PORT}`, channel: process.env.CI ? undefined : 'chrome' },
  webServer: {
    command: 'node apps/server/dist/main.js',
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    env: {
      PORT: String(PORT),
      VIGIARR_SECRET_KEY: randomBytes(32).toString('base64'),
      VIGIARR_DATA_DIR: mkdtempSync(join(tmpdir(), 'vigiarr-e2e-')),
      VIGIARR_FAKE_DOCKER: '1',
    },
  },
});
