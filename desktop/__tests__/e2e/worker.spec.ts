// The app starts the worker when it opens and stops it when it closes. Every test has its own home and a
// free port; nothing here uses port 4000.
import { expect, type Page, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { type OpenApp, openApp, packaged, packagedExecutable, startedPids } from './support/launch.js';
import { commandOf, isAlive, workerPids, workersOf, workersUnder } from './support/processes.js';
import { control, copyApp, program } from './support/standins.js';
import {
  desktopDir, freePort, isListening, type QueueWorld, removeDir, repoRoot, startWorker, tempDir, writeQueueWorld, writeWhole,
} from './support/world.js';

const linesWith = (opened: OpenApp, words: string) => opened.output().split('\n').filter((line) => line.includes(words));
const address = (port: number) => `http://127.0.0.1:${port}`;
const body = (opened: OpenApp) => opened.app.firstWindow().then((page) => page.locator('body'));

async function expectSays(opened: OpenApp, words: string): Promise<void> {
  await expect(await body(opened)).toContainText(words);
}

async function expectConnected(opened: OpenApp): Promise<Page> {
  const page = await opened.app.firstWindow();
  await expect(page.getByText('Connected', { exact: true }), 'the window says Connected').toBeVisible();
  return page;
}

async function picture(opened: OpenApp, name: string): Promise<void> {
  const file = `worker-${name}-${process.platform}-${packaged ? 'packaged' : 'built'}.png`;
  await (await opened.app.firstWindow()).screenshot({ path: path.join(desktopDir, 'dist', 'screenshots', file) });
}

// The id on the app's "worker started" line, once it is there.
async function startedWorker(opened: OpenApp, port: number): Promise<number> {
  await expect.poll(() => linesWith(opened, 'worker started'), { message: 'the line "worker started"' }).toHaveLength(1);
  expect(linesWith(opened, 'worker started')[0]).toContain(address(port));
  const [pid] = startedPids(opened.output());
  expect(pid, 'the line names the process id').toBeDefined();
  return pid!;
}

async function withHome(run: (home: string, port: number) => Promise<void>): Promise<void> {
  const home = tempDir('harness-home-');
  try {
    await run(home, await freePort());
  } finally {
    removeDir(home);
  }
}

test('with no worker running, opening the app starts one and connects (AC1)', async () => {
  await withHome(async (home, port) => {
    expect(await isListening(port), 'nothing answers there before').toBe(false);
    const opened = await openApp({ home, port });
    try {
      await expectConnected(opened);
      await picture(opened, 'connected');
      const pid = await startedWorker(opened, port);
      const health = await fetch(`${address(port)}/api/health`);
      expect(await health.json()).toMatchObject({ ok: true });

      // The worker that answers is the app's own child, started from the app's own files.
      const { mainPid, exe } = await opened.app.evaluate(() => ({ mainPid: process.pid, exe: process.execPath }));
      expect(workersOf(mainPid)).toEqual([pid]);
      const resources = process.platform === 'darwin'
        ? path.join(exe, '..', '..', 'Resources') : path.join(exe, '..', 'resources');
      const main = path.join(packaged ? resources : repoRoot, 'worker', 'dist', 'lib', 'main.js');
      expect(commandOf(pid)).toContain(main.replaceAll('\\', '/'));
    } finally {
      await opened.close();
    }
  });
});

test('closing the app ends the worker it started (AC2)', async () => {
  await withHome(async (home, port) => {
    const opened = await openApp({ home, port });
    let pid: number;
    try {
      pid = await startedWorker(opened, port);
      expect(isAlive(pid)).toBe(true);
      expect(await isListening(port)).toBe(true);
      await opened.app.close();
      // No polling: the app ends only after its worker has.
      expect(isAlive(pid), 'the worker process is gone').toBe(false);
      expect(await isListening(port), 'the port refuses').toBe(false);
      await expect.poll(() => linesWith(opened, 'worker stopped')).toHaveLength(1);
      expect(linesWith(opened, 'worker stopped')[0]).toContain(address(port));
    } finally {
      await opened.close();
    }
  });

  // Closed while the worker is still starting. The packaged app has its own worker, which cannot be held back.
  if (packaged) return;
  await withHome(async (home, port) => {
    const copy = copyApp(true);
    const standIn = control(home);
    standIn.set('hold');
    const opened = await openApp({ home, port, appDir: copy.appDir });
    try {
      await expect.poll(standIn.starts, { message: 'the worker is starting' }).toHaveLength(1);
      const [pid] = standIn.starts();
      expect(isAlive(pid!)).toBe(true);
      await opened.app.close();
      expect(isAlive(pid!), 'the worker that was still starting is gone').toBe(false);
    } finally {
      await opened.close();
      copy.remove();
    }
  });
});

test('a worker that was already running is used and survives (AC3)', async () => {
  await withHome(async (home, port) => {
    const worker = await startWorker(home, port);
    try {
      const before = workerPids();
      expect(before, 'companion: the list shows the worker').toContain(worker.pid);
      const opened = await openApp({ home, port });
      try {
        await expectConnected(opened);
        await opened.app.close();
        await expect.poll(() => linesWith(opened, 'worker found, left alone on close')).toHaveLength(1);
        expect(linesWith(opened, 'worker found, left alone on close')[0]).toContain(address(port));
        expect(linesWith(opened, 'worker started')).toEqual([]);
        expect(isAlive(worker.pid), 'the same process is still there').toBe(true);
        expect((await fetch(`${address(port)}/api/health`)).status).toBe(200);
      } finally {
        await opened.close();
      }
    } finally {
      await worker.stop();
    }
  });
});

const OLDER = 'The worker that is running is older than this app. Stop it, and Harness starts its own.';

const saysConnected = (page: Page) => page.getByText('Connected', { exact: true });

// A mark that a reload of the page would lose.
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { mark: string }).mark = 'same page'; });
const markOf = (page: Page) => page.evaluate(() => (window as unknown as { mark?: string }).mark);

test("the port is taken by another program: the app's worker runs on a free port (AC9)", async () => {
  const other = await program(200, 'text/html', '<h1>another program</h1>');
  const home = tempDir('harness-home-');
  const answers = async () => (await fetch(`${address(other.port)}/from-test`)).text();
  try {
    expect(await answers(), 'the other program answers before').toBe('<h1>another program</h1>');
    const opened = await openApp({ home, port: other.port });
    try {
      const page = await expectConnected(opened);
      await picture(opened, 'free-port');
      await expect.poll(() => linesWith(opened, 'worker started'), { message: 'the line "worker started"' }).toHaveLength(1);
      const used = Number(/http:\/\/127\.0\.0\.1:(\d+)/.exec(linesWith(opened, 'worker started')[0]!)?.[1]);
      expect(used, 'the line names a port').toBeGreaterThan(0);
      expect(used, 'another port').not.toBe(other.port);
      expect((await fetch(`${address(used)}/api/health`)).status).toBe(200);
      await expect(page.locator('body'), 'nothing about the port').not.toContainText(/\bport\b/i);
      expect(other.asked.some((line) => line.startsWith('GET /api/health')), 'the app did ask it').toBe(true);
      await expect(page.locator('body'), 'not taken for a worker').not.toContainText('cannot prove');
      await opened.app.close();
      expect(await answers(), 'the other program is left alone').toBe('<h1>another program</h1>');
    } finally {
      await opened.close();
    }
  } finally {
    await other.close();
    removeDir(home);
  }
});

test('an older worker: asks to stop it, starts none beside it, and starts its own once it is gone (AC10)', async () => {
  // What the worker before this story answers to app://harness.
  const older = await program(403, 'application/json', '{"error":"Origin is not a loopback address of this worker"}');
  const home = tempDir('harness-home-');
  let gone = false;
  try {
    const opened = await openApp({ home, port: older.port });
    try {
      await expectSays(opened, OLDER);
      const page = await opened.app.firstWindow();
      await mark(page);
      await picture(opened, 'too-old');
      await expect.poll(() => older.asked.length, { message: 'it is asked again' }).toBeGreaterThanOrEqual(3);
      const mainPid = await opened.app.evaluate(() => process.pid);
      expect(workersOf(mainPid), 'no worker beside it').toEqual([]);
      expect(linesWith(opened, 'worker started')).toEqual([]);
      expect(await isListening(older.port), 'it is not stopped').toBe(true);

      await older.close();
      gone = true;
      await expectConnected(opened);
      await picture(opened, 'own-after-older');
      const pid = await startedWorker(opened, older.port);
      expect(workersOf(mainPid)).toEqual([pid]);
      expect(await markOf(page)).toBe('same page');
    } finally {
      await opened.close();
    }
  } finally {
    if (!gone) await older.close();
    removeDir(home);
  }
});

// The packaged app carries its own worker, so only a run from the repo can be without one, or change it.
test('a worker that is not built: says how to build it, and connects by itself (AC4)', async () => {
  test.skip(packaged, 'the packaged app carries its own worker');
  await withHome(async (home, port) => {
    const copy = copyApp(false);
    const opened = await openApp({ home, port, appDir: copy.appDir });
    try {
      await expectSays(opened, 'npm --prefix worker run build');
      await expectSays(opened, 'The worker is not built.');
      const page = await opened.app.firstWindow();
      await mark(page);
      await picture(opened, 'not-built');
      expect(linesWith(opened, 'worker started')).toEqual([]);

      copy.addWorker();
      await expect(saysConnected(page), 'connected by itself').toBeVisible({ timeout: 70_000 });
      await picture(opened, 'built');
      expect(await markOf(page)).toBe('same page');
    } finally {
      await opened.close();
      copy.remove();
    }
  });
});

test('its own worker stops by itself: Reconnecting with the last error line, then connected (AC11, AC14)', async () => {
  test.skip(packaged, "the packaged app's own worker cannot be told to stop");
  await withHome(async (home, port) => {
    const copy = copyApp(true);
    const standIn = control(home);
    const opened = await openApp({ home, port, appDir: copy.appDir });
    try {
      const page = await expectConnected(opened);
      await mark(page);
      await picture(opened, 'before-stop');
      // The new worker is held back while the screen is read.
      standIn.set('hold');
      standIn.set('stop-now');
      await expectSays(opened, 'Reconnecting');
      await expectSays(opened, 'The worker stopped. Starting it again.');
      await expectSays(opened, 'stand-in: stopping by itself (1)');
      await expect(saysConnected(page), 'never Connected while it is down').toHaveCount(0);
      await picture(opened, 'reconnecting');
      await expect.poll(standIn.starts, { message: 'it is started again' }).toHaveLength(2);

      standIn.unset('hold');
      await expectConnected(opened);
      await picture(opened, 'back');
      expect(linesWith(opened, 'worker lost')).toHaveLength(1);
      expect(linesWith(opened, 'worker lost')[0]).toContain('crashed');
      expect(linesWith(opened, 'worker started')).toHaveLength(2);
      expect(await markOf(page)).toBe('same page');
    } finally {
      await opened.close();
      copy.remove();
    }
  });
});

test('a worker that cannot start: shows its last error line, and connects by itself (AC4)', async () => {
  test.skip(packaged, "the packaged app's own worker cannot be made to fail");
  await withHome(async (home, port) => {
    const copy = copyApp(true);
    const standIn = control(home);
    standIn.set('fail-at-start');
    const opened = await openApp({ home, port, appDir: copy.appDir });
    try {
      await expectSays(opened, 'The worker could not start. Harness keeps trying.');
      await expectSays(opened, 'stand-in: cannot go on (');
      await expectSays(opened, 'Starting');
      const page = await opened.app.firstWindow();
      await expect(saysConnected(page)).toHaveCount(0);
      await mark(page);
      await picture(opened, 'start-failed');

      standIn.unset('fail-at-start');
      await expect(saysConnected(page), 'connected by itself').toBeVisible({ timeout: 70_000 });
      await picture(opened, 'started-at-last');
      expect(standIn.starts().length).toBeGreaterThanOrEqual(2);
      expect(await markOf(page)).toBe('same page');
    } finally {
      await opened.close();
      copy.remove();
    }
  });
});

test('its own worker stops answering: a new one takes over (AC12)', async () => {
  test.skip(packaged, "the packaged app's own worker cannot be made to freeze");
  await withHome(async (home, port) => {
    const copy = copyApp(true);
    const standIn = control(home);
    const opened = await openApp({ home, port, appDir: copy.appDir });
    try {
      const page = await expectConnected(opened);
      await mark(page);
      const old = await startedWorker(opened, port);
      standIn.set('freeze');
      await expectSays(opened, 'Reconnecting');
      expect(isAlive(old), 'it is alive, and only silent').toBe(true);

      // Written by the old one itself when the app closed its input, so it was alive then.
      await expect.poll(standIn.closedWhileFrozen, { message: 'the app gives it up', timeout: 45_000 }).toEqual([old]);
      await expect.poll(standIn.starts, { message: 'a new one is started' }).toHaveLength(2);
      const fresh = standIn.starts()[1]!;
      expect(isAlive(old), 'the old one is gone').toBe(false);
      expect(isAlive(fresh)).toBe(true);
      await expectConnected(opened);
      await picture(opened, 'taken-over');
      expect(workersOf(await opened.app.evaluate(() => process.pid))).toEqual([fresh]);
      expect(linesWith(opened, 'worker lost')).toHaveLength(1);
      expect(linesWith(opened, 'worker lost')[0]).toContain('frozen');
      expect(await markOf(page)).toBe('same page');
    } finally {
      await opened.close();
      copy.remove();
    }
  });
});

test('a worker it did not start goes away: the app starts its own (AC13)', async () => {
  await withHome(async (home, port) => {
    const worker = await startWorker(home, port);
    try {
      const opened = await openApp({ home, port });
      try {
        const page = await expectConnected(opened);
        await mark(page);
        await picture(opened, 'yours');
        expect(linesWith(opened, 'worker started'), 'none of its own yet').toEqual([]);

        await worker.stop();
        await expect.poll(() => linesWith(opened, 'worker started'), { timeout: 30_000 }).toHaveLength(1);
        const pid = await startedWorker(opened, port);
        expect(pid).not.toBe(worker.pid);
        expect(linesWith(opened, 'worker lost')).toHaveLength(1);
        expect(linesWith(opened, 'worker lost')[0]).toContain('gone');
        expect(workersOf(await opened.app.evaluate(() => process.pid))).toEqual([pid]);
        await expectConnected(opened);
        await picture(opened, 'own');
        expect(await markOf(page)).toBe('same page');
      } finally {
        await opened.close();
      }
    } finally {
      await worker.stop();
    }
  });
});

// The only forced end in the tests: of the app this test started, by the id that app itself reports.
test('a forced end of the app leaves no worker (AC5)', async () => {
  await withHome(async (home, port) => {
    const opened = await openApp({ home, port });
    try {
      const pid = await startedWorker(opened, port);
      const appPid = await opened.app.evaluate(() => process.pid);
      const command = commandOf(appPid);
      expect(command, "the id is this test's app").toContain(opened.userData.replaceAll('\\', '/'));
      expect(command, 'its main process, not a helper').not.toContain('--type=');
      expect(workersOf(appPid)).toEqual([pid]);
      console.log(`before: app ${appPid}, worker ${pid}`);

      process.kill(appPid, 'SIGKILL');

      await expect.poll(() => isAlive(appPid), { timeout: 5_000 }).toBe(false);
      await expect.poll(() => isAlive(pid), { message: 'the worker is gone within 5 s', timeout: 5_000 }).toBe(false);
      console.log(`after: worker ${pid} is gone`);
      expect(await isListening(port)).toBe(false);
      expect(linesWith(opened, 'worker stopped'), 'the app did not close the normal way').toEqual([]);
    } finally {
      await opened.close();
    }
  });
});

// The content security policy lets the page reach any port on 127.0.0.1, so what stops another port here is
// Electron's network layer.
test("the page reaches the worker's address and no other (AC6)", async () => {
  await withHome(async (home, port) => {
    const worker = await startWorker(home, port);
    const other = await program(200, 'text/plain', 'elsewhere', { 'access-control-allow-origin': '*' });
    try {
      const opened = await openApp({ home, port });
      try {
        const page = await opened.app.firstWindow();
        const reach = (url: string) => page.evaluate((u) => fetch(u).then((r) => r.status, () => 'refused'), url);
        expect(await (await fetch(`${address(other.port)}/from-test`)).text()).toBe('elsewhere');
        expect(await reach(`${address(other.port)}/from-page`), 'another port').toBe('refused');
        expect(other.asked, 'nothing of the page arrived there').toEqual(['GET /from-test']);
        await expect.poll(() => reach(`${address(port)}/api/health`), { message: "the worker's address" }).toBe(200);
      } finally {
        await opened.close();
      }
    } finally {
      await other.close();
      await worker.stop();
    }
  });
});

test('a second start shows the first window (AC7)', async () => {
  await withHome(async (home, port) => {
    const opened = await openApp({ home, port });
    try {
      await expectConnected(opened);
      const worker = await startedWorker(opened, port);
      const mainPid = await opened.app.evaluate(() => process.pid);
      const windows = () => opened.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
        .map((w) => ({ minimized: w.isMinimized(), visible: w.isVisible() })));
      await opened.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.minimize());
      await expect.poll(windows).toEqual([expect.objectContaining({ minimized: true })]);

      // The same user data folder, or the two would not know of each other.
      const flag = `--user-data-dir=${opened.userData}`;
      const exe = packaged ? packagedExecutable() : createRequire(import.meta.url)('electron') as string;
      const second = spawn(exe, packaged ? [flag] : [desktopDir, flag], { env: opened.env, stdio: 'pipe' });
      let printed = '';
      second.stdout.on('data', (chunk: Buffer) => { printed += chunk.toString(); });
      second.stderr.on('data', (chunk: Buffer) => { printed += chunk.toString(); });
      const exited = new Promise<void>((done) => second.once('exit', () => done()));
      try {
        await expect.poll(() => second.exitCode, { message: 'the second program ends' }).toBe(0);
        await expect.poll(windows, { message: 'the first window is back' })
          .toEqual([{ minimized: false, visible: true }]);
        expect(printed).not.toContain('worker started');
        expect(linesWith(opened, 'worker started')).toHaveLength(1);
        expect(workersUnder([mainPid, second.pid!]), 'one worker').toEqual([worker]);
      } finally {
        if (second.exitCode === null && second.signalCode === null) second.kill();
        await exited;
      }
    } finally {
      await opened.close();
    }
  });
});

// How long the app waits for its worker to end before it ends it by force.
const FORCE_MS = 15_000;

test('closing the app ends the worker and its runs (AC5)', async () => {
  const home = tempDir('harness-home-');
  let world: QueueWorld | undefined;
  try {
    world = writeQueueWorld(home, [{ fid: 'build', title: 'Checkout', stories: 2 }], 1, 'works');
    // A program of its own, as the real `claude` is: the worker starts it itself, not through Node.
    if (process.platform !== 'win32') {
      const settings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')) as { claudePath: string };
      const wrapper = path.join(path.dirname(settings.claudePath), 'claude');
      fs.writeFileSync(wrapper, `#!/bin/sh\nexec '${process.execPath}' '${settings.claudePath}' "$@"\n`, { mode: 0o755 });
      writeWhole(path.join(home, 'settings.json'), JSON.stringify({ ...settings, claudePath: wrapper }));
    }
    const port = await freePort();
    let run = 0;
    let worker = 0;
    const opened = await openApp({ home, port });
    try {
      await expectConnected(opened);
      worker = await startedWorker(opened, port);
      await world.ask({ port, pid: worker, stop: async () => undefined }, 'POST', '/api/features/shop/build/start');
      await expect.poll(() => world!.started('build'), { message: 'the build is on' }).toHaveLength(1);
      run = world.started('build')[0]!;
      expect(isAlive(run), 'the stand-in is in the process list').toBe(true);
      const before = Date.now();
      await opened.app.close();
      expect(Date.now() - before, 'the worker ended by itself, not by force').toBeLessThan(FORCE_MS);
      expect(isAlive(worker), 'the worker is gone').toBe(false);
      expect(isAlive(run), 'its run is gone').toBe(false);
      expect(linesWith(opened, 'worker stopped')).toHaveLength(1);
    } finally {
      await opened.close();
    }
    const again = await openApp({ home, port });
    try {
      const page = await expectConnected(again);
      const card = page.locator('main section[aria-label="Board"] [aria-label="Running"]');
      await expect(card).toContainText('Checkout');
      await expect(card).toContainText('Paused');
    } finally {
      await again.close();
    }
  } finally {
    world?.end();
    removeDir(home);
  }
});
