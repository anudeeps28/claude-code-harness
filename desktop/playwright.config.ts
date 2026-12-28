import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '__tests__/e2e',
  // Inside dist/, so a run leaves nothing in the module folder that its Interface does not name.
  outputDir: 'dist/test-results',
  workers: 1,
  // A test starts the app and a real worker over git repositories, often more than once: slow on a CI runner.
  // The worker looks at some things only every few seconds, so a screen is given longer than Playwright's 5 s.
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
});
