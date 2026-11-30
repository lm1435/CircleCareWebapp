import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';

const appVersion: string = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    // The Playwright E2E specs under e2e/ are *.spec.ts too — keep them out of
    // the vitest (jsdom) run; they only execute under `npm run test:e2e`.
    exclude: [...configDefaults.exclude, 'e2e/**'],
    // Test-only env values so `src/lib/env.ts` Zod validation passes.
    // Real values live in `.env` (gitignored) — see `.env.example`.
    env: {
      VITE_SUPABASE_URL: 'https://test-project.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'test-anon-key',
      VITE_API_URL: 'http://localhost:3000',
      // Dark mode ON in tests (the flag-off path stubs it per test).
      VITE_DARK_MODE: 'true',
    },
  },
});
