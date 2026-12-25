// Everything the page asks for is the app's own file or the worker's answer, and it can ask nothing else.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { openApp, startedPids } from './support/launch.js';
import { program } from './support/standins.js';
import { freePort, removeDir, startWorker, tempDir } from './support/world.js';

const readAll = (folder: string): string => fs.readdirSync(folder)
  .map((name) => fs.readFileSync(path.join(folder, name), 'utf8')).join('\n');

test("the board is read with the worker's key, which the page and the logs never hold (AC4)", async () => {
  const home = tempDir('harness-home-');
  const file = path.join(home, 'token');
  try {
    // The app starts the worker, which makes the key only then.
    expect(fs.existsSync(file), 'no key before').toBe(false);
    const opened = await openApp({ home, port: await freePort() });
    try {
      const page = await opened.app.firstWindow();
      const board = page.locator('main section[aria-label="Board"]');
      await expect(board).toBeVisible();
      const key = fs.readFileSync(file, 'utf8').trim();
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      const address = new URLSearchParams(new URL(page.url()).hash.slice(1)).get('worker');
      expect((await fetch(`${address}/api/board`)).status, 'without the key').toBe(401);

      // Its worker dies, and the next one is asked with the key as well.
      process.kill(startedPids(opened.output())[0]!, 'SIGKILL');
      await expect.poll(() => startedPids(opened.output()).length, { timeout: 20_000 }).toBe(2);
      await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(board).toBeVisible();
      await expect.poll(() => opened.output().split('notifications: listening to').length - 1, { timeout: 20_000 }).toBe(2);

      const held = await page.evaluate(() => [
        window.location.href, document.documentElement.outerHTML, JSON.stringify({ ...localStorage, ...sessionStorage }),
      ].join('\n'));
      const logs = readAll(path.join(home, 'logs'));
      expect(held, 'companion: this is the page').toContain('app://harness/');
      expect(logs, 'companion: these are the logs').toContain('worker-started');
      for (const [where, text] of [['page', held], ['logs', logs], ['output', opened.output()]] as const) {
        expect(text.includes(key), `the key is in the ${where}`).toBe(false);
      }
    } finally {
      await opened.close();
    }
  } finally {
    removeDir(home);
  }
});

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
