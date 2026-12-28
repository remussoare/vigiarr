import type { Config } from 'tailwindcss';
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: 'var(--bg)', surface: 'var(--surface)', 'surface-2': 'var(--surface-2)', border: 'var(--border)',
        ink: 'var(--ink)', muted: 'var(--muted)', 'selected-bg': 'var(--selected-bg)', 'selected-ink': 'var(--selected-ink)',
        ok: 'var(--ok)', warn: 'var(--warn)', error: 'var(--error)', toggle: 'var(--toggle)',
      },
      fontFamily: { title: 'var(--font-title)', body: 'var(--font-body)', mono: 'var(--font-mono)' },
      borderRadius: { card: 'var(--radius-card)' },
    },
  },
} satisfies Config;
