import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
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
