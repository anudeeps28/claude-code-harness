import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (folder: string) => fileURLToPath(new URL(folder, import.meta.url));

export default defineConfig({
  root: here('lib/renderer'),
  base: './',
  plugins: [react()],
  // Never inline a font as a data: address, which the content security policy refuses.
  build: { outDir: here('dist/renderer'), emptyOutDir: true, assetsInlineLimit: 0 },
  test: {
    root: here('.'),
    include: ['__tests__/unit/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    // A hang shows soon; a test that waits longer on purpose says its own limit.
    testTimeout: 20_000,
  },
});
