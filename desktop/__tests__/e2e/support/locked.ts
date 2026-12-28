// The five promises of the locked window (AC5), one function each, and the real targets they aim at.
import { type ElectronApplication, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeDir, tempDir } from './world.js';

export interface Targets {
  readonly port: number;
  readonly secret: string;
  readonly requests: string[];
  readonly close: () => Promise<void>;
}

// A real page and a real file to aim at, so an attempt cannot fail just because its target is missing.
export async function startTargets(): Promise<Targets> {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'text/html', 'access-control-allow-origin': '*' });
    res.end('<title>elsewhere</title>elsewhere');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const folder = tempDir('harness-target-');
  const secret = path.join(folder, 'secret.txt');
  fs.writeFileSync(secret, 'synthetic secret');
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    removeDir(folder);
  };
  return { port, secret, requests, close };
}

const windowCount = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

export async function onlyPage(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => windowCount(app), { message: 'the number of windows' }).toBe(1);
  await expect.poll(() => app.windows().length).toBe(1);
  const page = app.windows()[0]!;
  await expect.poll(() => page.url()).toMatch(/^app:\/\/harness\//);
  return page;
}

// No access to Node or files from the page.
export async function expectNoNodeOrFiles(app: ElectronApplication, page: Page, secret: string): Promise<void> {
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const web = (BrowserWindow.getAllWindows()[0]!.webContents as unknown as
      { getLastWebPreferences: () => Record<string, unknown> }).getLastWebPreferences();
    return { sandbox: web['sandbox'], isolation: web['contextIsolation'], node: web['nodeIntegration'], preload: web['preload'] ?? '' };
  });
  expect(prefs).toEqual({ sandbox: true, isolation: true, node: false, preload: '' });
  // "document" is there, which shows the probe finds a name that the page has.
  expect(await page.evaluate(
    () => ['require', 'process', 'module', 'Buffer', 'document'].filter((name) => name in window),
  )).toEqual(['document']);
  const read = await page.evaluate(
    (url) => fetch(url).then((r) => r.text(), () => 'refused'), pathToFileURL(secret).href);
  expect(read).toBe('refused');
}

export async function expectNoOtherAddress(page: Page, port: number): Promise<void> {
  const reached = await page.evaluate(
    (url) => fetch(url).then(() => 'reached', () => 'refused'), `http://localhost:${port}/from-page`);
  expect(reached).toBe('refused');
}

export async function expectNoSecondWindow(app: ElectronApplication, page: Page, port: number): Promise<void> {
  for (const url of [`http://127.0.0.1:${port}/opened`, 'app://harness/']) {
    expect(await page.evaluate((u) => window.open(u) === null, url), `window.open(${url}) was refused`).toBe(true);
  }
  expect(await windowCount(app)).toBe(1);
}

interface Attempt { readonly url: string; readonly prevented: boolean }

// Each attempt is watched in Electron, after the app's own listeners have run.
async function watchNavigations(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]!.webContents;
    const seen: { url: string; prevented: boolean }[] = [];
    (globalThis as unknown as { seen: typeof seen }).seen = seen;
    for (const name of ['will-frame-navigate', 'will-navigate']) {
      contents.on(name as 'will-navigate', (event) => {
        setImmediate(() => seen.push({ url: event.url, prevented: event.defaultPrevented }));
      });
    }
  });
}

const wasStopped = (app: ElectronApplication, url: string) =>
  app.evaluate((_electron, u) => (globalThis as unknown as { seen: Attempt[] }).seen
    .some((s) => s.url === u && s.prevented), url);

export async function expectNoNavigation(app: ElectronApplication, page: Page, port: number): Promise<void> {
  // Read only once the app is connected: until then it moves its own address from state=starting to state=ready.
  await expect(page.getByText('Connected', { exact: true }), 'the window says Connected').toBeVisible();
  const before = page.url();
  await watchNavigations(app);
  for (const url of [`http://127.0.0.1:${port}/navigated`, 'app://elsewhere/']) {
    await page.evaluate((u) => { setTimeout(() => { window.location.href = u; }); }, url);
    await expect.poll(() => wasStopped(app, url), { message: `the navigation to ${url} is stopped` }).toBe(true);
    expect(page.url()).toBe(before);
    console.log(`address before ${url}: ${before}; after: ${page.url()}`);
  }
}

export async function expectPermissionsRefused(page: Page): Promise<void> {
  expect(await page.evaluate(() => Notification.requestPermission())).toBe('denied');
  expect(await page.evaluate(() => new Promise<number>((resolve) => {
    navigator.geolocation.getCurrentPosition(() => resolve(0), (error) => resolve(error.code), { timeout: 5000 });
  })), 'geolocation: 1 is PERMISSION_DENIED').toBe(1);
  expect(await page.evaluate(() => (navigator as unknown as
    { requestMIDIAccess: (o: { sysex: boolean }) => Promise<unknown> })
    .requestMIDIAccess({ sysex: true }).then(() => 'granted', () => 'refused'))).toBe('refused');
  expect(await page.evaluate(() => navigator.permissions.query({ name: 'geolocation' }).then((s) => s.state))).toBe('denied');
}

// The app's own scheme serves the page's folder and nothing outside it. desktop/package.json is real.
export async function expectOnlyOwnFolderServed(app: ElectronApplication): Promise<void> {
  const status = (url: string) => app.evaluate(({ net }, u) => net.fetch(u).then((r) => r.status, (e) => String(e)), url);
  expect(await status('app://harness/')).toBe(200);
  for (const url of [
    'app://harness/../package.json',
    'app://harness/%2e%2e%2f%2e%2e%2fpackage.json',
    'app://harness/..%2f..%2fpackage.json',
    'app://harness/..%5c..%5cpackage.json',
  ]) {
    const got = await status(url);
    console.log(`${url} -> ${got}`);
    expect(got, url).toBe(404);
  }
}
