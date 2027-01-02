import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const PRECOMPRESS_EXT = /\.(js|css|svg|json|webmanifest|html)$/i;

/** Generates .br and .gz siblings in dist/ at build time so @fastify/static serves compressed assets with 0 runtime CPU. */
function precompressAssets(): Plugin {
  let outDir = 'dist';
  return {
    name: 'vigiarr-precompress',
    apply: 'build',
    configResolved(cfg) {
      outDir = cfg.build.outDir;
    },
    closeBundle() {
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir)) {
          const full = join(dir, entry);
          const st = statSync(full);
          if (st.isDirectory()) {
            walk(full);
          } else if (st.size >= 1024 && PRECOMPRESS_EXT.test(entry)) {
            const raw = readFileSync(full);
            const br = brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } });
            if (br.byteLength < raw.byteLength) writeFileSync(`${full}.br`, br);
            const gz = gzipSync(raw, { level: 9 });
            if (gz.byteLength < raw.byteLength) writeFileSync(`${full}.gz`, gz);
          }
        }
      };
      walk(outDir);
    },
  };
}

export default defineConfig({
  plugins: [react(), precompressAssets()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/src/locales/es/')) return 'locales-es';
          if (id.includes('/src/locales/en/')) return 'locales-en';
          if (!id.includes('node_modules')) return;
          if (id.includes('/@xterm/')) return 'vendor-xterm';
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/react-router')) return 'vendor-react';
          if (id.includes('/@tanstack/react-query')) return 'vendor-query';
          if (id.includes('/i18next') || id.includes('/react-i18next')) return 'vendor-i18n';
          if (id.includes('/motion') || id.includes('/framer-motion')) return 'vendor-motion';
        },
      },
    },
  },
  server: {
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  // 15 s: las pruebas con muchos clics pasan de 5 s cuando el equipo va cargado (fallaban por tiempo, no por error).
  test: { environment: 'jsdom', globals: true, setupFiles: ['./test/setup.ts'], include: ['test/**/*.test.{ts,tsx}'], testTimeout: 15_000 },
} as any);
