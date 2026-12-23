// Everything the page asks for is the app's own file or the worker's answer, and it can ask nothing else.
import { expect, test } from '@playwright/test';
import { openApp } from './support/launch.js';
import { program } from './support/standins.js';
import { removeDir, startWorker, tempDir } from './support/world.js';

test('every request goes to the app itself or the worker (AC2)', async () => {
  const home = tempDir('harness-home-');
  const worker = await startWorker(home);
  const other = await program(200, 'text/plain', 'elsewhere', { 'access-control-allow-origin': '*' });
  const address = `http://127.0.0.1:${worker.port}`;
  try {
    const opened = await openApp({ home, port: worker.port });
    try {
      const page = await opened.app.firstWindow();
      const asked: string[] = [];
      page.on('request', (request) => asked.push(request.url()));
      // Loaded again once it is connected, so that every request of a load is seen.
      await expect(page.getByText('Connected', { exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByText('Connected', { exact: true })).toBeVisible();
      console.log('requests of the page:\n ', asked.join('\n  '));
      console.log('the values the page was given:', new URL(page.url()).hash);
      expect(asked, "the worker's health").toContain(`${address}/api/health`);
      expect(asked.filter((url) => url.startsWith('app://harness/')).length, "the app's own files").toBeGreaterThan(1);
      expect(asked.filter((url) => !url.startsWith('app://harness/') && !url.startsWith(`${address}/`))).toEqual([]);
      const told = [...new URLSearchParams(new URL(page.url()).hash.slice(1)).keys()].sort();
      expect(told).toEqual(['state', 'worker']);

      expect(await (await fetch(`http://127.0.0.1:${other.port}/from-test`)).text()).toBe('elsewhere');
      for (const url of [`http://127.0.0.1:${other.port}/from-page`, `http://localhost:${other.port}/from-page`]) {
        const reached = await page.evaluate((u) => fetch(u).then(() => 'reached', () => 'refused'), url);
        expect(reached, url).toBe('refused');
      }
      expect(other.asked, 'nothing of the page arrived there').toEqual(['GET /from-test']);
    } finally {
      await opened.close();
    }
  } finally {
    await other.close();
    await worker.stop();
    removeDir(home);
  }
});
