import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { openApp, packaged } from './support/launch.js';
import {
  expectNoNavigation, expectNoNodeOrFiles, expectNoOtherAddress, expectNoSecondWindow, expectOnlyOwnFolderServed,
  expectPermissionsRefused, onlyPage, startTargets,
} from './support/locked.js';
import { readPng } from './support/png.js';
import {
  desktopDir, freePort, isListening, removeDir, runScreenshot, runScreenshotIn, startWorker, tempDir,
  writeBlankApp, writeProject,
} from './support/world.js';

test('one window named Harness opens (AC1)', async () => {
  const { app, close } = await openApp();
  try {
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      { message: 'the number of windows' }).toBe(1);
    // A hidden window counts above and can be read and pictured below, so ask whether it is shown.
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible()),
      { message: 'the window is shown' }).toBe(true);
    await expect.poll(() => app.windows().length).toBe(1);
    const page = app.windows()[0]!;
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle()),
      { message: 'the name of the window' }).toBe('Harness');
    expect(page.url()).toMatch(/^app:\/\/harness\//);
    await expect(page.locator('body')).toContainText('Harness');
    await expect(page.locator('svg').first(), 'the H mark').toBeVisible();

    // A packaged run that opened the unpackaged app again would prove nothing about the package.
    const which = await app.evaluate(({ app: electron }) => ({ isPackaged: electron.isPackaged, exe: process.execPath }));
    expect(which.isPackaged).toBe(packaged);
    if (packaged) expect(which.exe.replaceAll('\\', '/')).toContain('/desktop/dist/package/');

    const kind = packaged ? 'packaged' : 'built';
    await page.screenshot({ path: path.join(desktopDir, 'dist', 'screenshots', `window-${process.platform}-${kind}.png`) });
  } finally {
    await close();
  }
});

test('the screenshot command writes a picture that is not blank (AC3)', async () => {
  const home = tempDir('harness-home-');
  const out = tempDir('harness-shot-');
  writeProject(home, 'sample');
  const worker = await startWorker(home);
  try {
    // Companion for the no-worker test: a worker that starts in a home writes settings.json there.
    expect(fs.existsSync(path.join(home, 'settings.json'))).toBe(true);

    const run = await runScreenshot(['--out', out], { HARNESS_HOME: home, HARNESS_WORKER_PORT: String(worker.port) });
    expect(run.code, run.output).toBe(0);
    const board = path.join(out, 'board.png');
    expect(fs.existsSync(board), `board.png was not written: ${run.output}`).toBe(true);
    const picture = readPng(fs.readFileSync(board));
    expect(picture.width).toBeGreaterThanOrEqual(200);
    expect(picture.height).toBeGreaterThanOrEqual(200);
    expect(picture.colours, 'the number of colours in board.png').toBeGreaterThan(8);

    const { app, close } = await openApp();
    try {
      await expect.poll(() => app.windows().length).toBe(1);
      await expect(app.windows()[0]!.locator('body')).toContainText('Harness');
    } finally {
      await close();
    }
    expect(await isListening(worker.port), 'the command left the running worker alone').toBe(true);
  } finally {
    await worker.stop();
    removeDir(home);
    removeDir(out);
  }
});

test('the screenshot command exits 1 with no worker, and starts none (AC3)', async () => {
  const home = tempDir('harness-home-');
  const out = tempDir('harness-shot-');
  const port = await freePort();
  try {
    const run = await runScreenshot(['--out', out], { HARNESS_HOME: home, HARNESS_WORKER_PORT: String(port) });
    expect(run.code, run.output).toBe(1);
    expect(run.output, 'the reason').toMatch(/worker/i);
    expect(fs.readdirSync(out)).toEqual([]);
    expect(await isListening(port)).toBe(false);
    // A worker started by the command, even one stopped again, would have written its settings here.
    expect(fs.readdirSync(home)).toEqual([]);
  } finally {
    removeDir(home);
    removeDir(out);
  }
});

test('the screenshot command exits 1 with the reason when the picture cannot be written (AC3)', async () => {
  const home = tempDir('harness-home-');
  const folder = tempDir('harness-shot-');
  // A file where the output folder should be.
  const out = path.join(folder, 'taken');
  fs.writeFileSync(out, 'not a folder');
  const worker = await startWorker(home);
  try {
    const run = await runScreenshot(['--out', out], { HARNESS_HOME: home, HARNESS_WORKER_PORT: String(worker.port) });
    expect(run.code, run.output).toBe(1);
    // npm prints the script line with its arguments, so only the command's own line shows the reason.
    expect(run.output, 'the reason names the folder').toMatch(/^screenshot failed: cannot use the folder .*taken/m);
  } finally {
    await worker.stop();
    removeDir(home);
    removeDir(folder);
  }
});

test('the screenshot command exits 1 when the picture is blank (AC3)', async () => {
  const home = tempDir('harness-home-');
  const out = tempDir('harness-shot-');
  const appDir = writeBlankApp();
  const worker = await startWorker(home);
  try {
    const env = { HARNESS_HOME: home, HARNESS_WORKER_PORT: String(worker.port) };
    const run = await runScreenshotIn(appDir, ['--out', out], env);
    expect(run.code, run.output).toBe(1);
    expect(run.output, 'the reason').toMatch(/^screenshot failed: the picture of the window is blank/m);
    expect(fs.readdirSync(out)).toEqual([]);
  } finally {
    await worker.stop();
    removeDir(appDir);
    removeDir(home);
    removeDir(out);
  }
});

test('the window cannot leave the app (AC5)', async () => {
  const targets = await startTargets();
  const { app, close } = await openApp();
  try {
    const { port, secret, requests } = targets;
    expect(await (await fetch(`http://127.0.0.1:${port}/reachable`)).text()).toContain('elsewhere');
    expect(requests).toEqual(['/reachable']);

    const page = await onlyPage(app);
    await expectNoNodeOrFiles(app, page, secret);
    await expectNoOtherAddress(page, port);
    await expectNoSecondWindow(app, page, port);
    await expectNoNavigation(app, page, port);
    expect(requests, 'nothing but the check above reached the other server').toEqual(['/reachable']);
    await expectPermissionsRefused(page);
    await expectOnlyOwnFolderServed(app);
  } finally {
    await close();
    await targets.close();
  }
});
