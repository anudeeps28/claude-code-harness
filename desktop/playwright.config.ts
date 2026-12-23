import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '__tests__/e2e',
  // Inside dist/, so a run leaves nothing in the module folder that its Interface does not name.
  outputDir: 'dist/test-results',
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
});
