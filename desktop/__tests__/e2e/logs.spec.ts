// The app's log, read as a file after driving the app. Every test has its own HARNESS_HOME in the system's
// temporary folder and a free port; nothing here uses port 4000 or the real ~/.harness.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { type OpenApp, openApp, packaged, startedPids } from './support/launch.js';
import { commandOf, isAlive, workersOf } from './support/processes.js';
import { CHATTER, control, copyApp, orderCrash } from './support/standins.js';
import { desktopDir, freePort, removeDir, startWorker, tempDir, writeProject } from './support/world.js';

const logFile = (home: string) => path.join(home, 'logs', 'app.log');
const logText = (home: string) => (fs.existsSync(logFile(home)) ? fs.readFileSync(logFile(home), 'utf8') : '');
const TIME = String.raw`\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z`;
// The first line of an event.
const line = (event: string) => new RegExp(`^${TIME} app 0\\.1\\.0 ${event}\\b.*$`, 'm');
// Each event with the lines of its error.
const entries = (home: string, event: string) => logText(home).split(new RegExp(`^(?=${TIME} )`, 'm'))
  .filter((entry) => line(event).test(entry));

async function expectLogged(home: string, event: string, times = 1): Promise<string> {
  await expect.poll(() => entries(home, event).length, { message: `"${event}" in ${logFile(home)}`, timeout: 30_000 })
    .toBeGreaterThanOrEqual(times);
  return entries(home, event)[times - 1]!;
}

async function expectConnected(opened: OpenApp) {
  const page = await opened.app.firstWindow();
  await expect(page.getByText('Connected', { exact: true }), 'the window says Connected').toBeVisible();
  return page;
}

async function picture(opened: OpenApp, name: string): Promise<void> {
  const file = `logs-${name}-${process.platform}-${packaged ? 'packaged' : 'built'}.png`;
  await (await opened.app.firstWindow()).screenshot({ path: path.join(desktopDir, 'dist', 'screenshots', file) });
}

async function withHome(run: (home: string, port: number) => Promise<void>): Promise<void> {
  const home = tempDir('harness-home-');
  try {
    await run(home, await freePort());
  } finally {
    removeDir(home);
  }
}

test('start, found and stop each have a line (AC1)', async () => {
  await withHome(async (home, port) => {
    const from = Date.now();
    const first = await openApp({ home, port });
    try {
      await expectConnected(first);
      await expectLogged(home, 'app-started');
      const started = await expectLogged(home, 'worker-started');
      expect(started).toContain(`http://127.0.0.1:${port}`);
      const [pid] = startedPids(first.output());
      expect(started, "the worker's process id").toContain(`${pid}`);
      await first.app.close();
      expect(await expectLogged(home, 'worker-stopped')).toContain('by itself');
      await expectLogged(home, 'app-closed');
      const at = Date.parse(started.split(' ')[0]!);
      expect(at, 'the time is that of this run').toBeGreaterThanOrEqual(from - 1_000);
      expect(at).toBeLessThanOrEqual(Date.now() + 1_000);
    } finally {
      await first.close();
    }

    const worker = await startWorker(home, port);
    try {
      const second = await openApp({ home, port });
      try {
        await expectConnected(second);
        expect(await expectLogged(home, 'worker-found')).toContain(`http://127.0.0.1:${port}`);
        await expectLogged(home, 'app-started', 2);
        expect(entries(home, 'app-ended-badly'), 'the first run ended well').toEqual([]);
      } finally {
        await second.close();
      }
    } finally {
      await worker.stop();
    }
  });
});

test('a crash and the restart after it are in the log, with time, version and the full error (AC1)', async () => {
  test.skip(packaged, "the packaged app's own worker cannot be made to fail");
  await withHome(async (home, port) => {
    const copy = copyApp(false);
    copy.addCrashingWorker();
    const opened = await openApp({ home, port, appDir: copy.appDir });
    try {
      await expectConnected(opened);
      await expectLogged(home, 'worker-started');
      orderCrash(home, { message: 'planted-crash-message', cause: 'planted-crash-cause', hanging: 'planted-hanging' });

      const crashed = await expectLogged(home, 'worker-crashed');
      expect(crashed).toContain('planted-crash-message');
      expect(crashed, 'the cause of the error').toContain('planted-crash-cause');
      expect(crashed, 'a line of the stack').toMatch(/^ {2,}at .*worker\/dist\/lib\/main\.js:\d+:\d+/m);
      expect(crashed, 'the exit code').toMatch(/\b1\b/);
      await expectLogged(home, 'worker-restarting');
      const again = await expectLogged(home, 'worker-started', 2);
      const own = workersOf(await opened.app.evaluate(() => process.pid));
      expect(own, 'one worker runs').toHaveLength(1);
      expect(again, 'the line names it').toContain(`${own[0]}`);
      console.log(logText(home));
    } finally {
      await opened.close();
      copy.remove();
    }
  });
});

test('errors of the main process and of the page are in the log (AC2)', async () => {
  await withHome(async (home, port) => {
    const opened = await openApp({ home, port });
    try {
      const page = await expectConnected(opened);
      // Nothing is thrown before there is a log: Electron answers an error nobody catches with a dialog.
      await expectLogged(home, 'app-started');

      await opened.app.evaluate(() => {
        setTimeout(() => { throw new Error('planted-main-error', { cause: new Error('planted-main-cause') }); }, 0);
      });
      await expect.poll(() => entries(home, 'app-error').join(''), { message: "the main process's error" })
        .toContain('planted-main-error');
      expect(entries(home, 'app-error').join('')).toContain('planted-main-cause');
      expect(entries(home, 'app-error').join(''), 'a line of the stack').toMatch(/^ {2,}at /m);

      await page.evaluate(() => {
        setTimeout(() => { throw new Error('planted-page-error'); }, 0);
        setTimeout(() => { void Promise.reject(new Error('planted-page-rejection')); }, 0);
      });
      for (const message of ['planted-page-error', 'planted-page-rejection']) {
        await expect.poll(() => entries(home, 'page-error').join(''), { message }).toContain(message);
      }
      expect(entries(home, 'page-error').join(''), 'a line of the stack').toMatch(/^ {2,}at /m);
      await expectConnected(opened);

      await opened.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer());
      const gone = await expectLogged(home, 'page-gone');
      expect(gone, "Electron's reason").toMatch(/crashed|killed|abnormal-exit/);
      console.log(logText(home));
    } finally {
      await opened.close();
    }
  });
});

test('a run that ended badly is noted at the next start (AC2)', async () => {
  await withHome(async (home, port) => {
    const first = await openApp({ home, port });
    let lastTime: string;
    try {
      await expectConnected(first);
      await expectLogged(home, 'worker-started');
      const appPid = await first.app.evaluate(() => process.pid);
      const worker = workersOf(appPid);
      expect(worker, "companion: the app's worker was found").toHaveLength(1);
      const command = commandOf(appPid);
      expect(command, "the id is this test's app").toContain(first.userData.replaceAll('\\', '/'));
      expect(command, 'its main process, not a helper').not.toContain('--type=');
      // Only the app this test started, by the id that app itself reports.
      process.kill(appPid, 'SIGKILL');
      await expect.poll(() => isAlive(appPid), { timeout: 5_000 }).toBe(false);
      await expect.poll(() => worker.filter(isAlive), { timeout: 10_000 }).toEqual([]);
      expect(entries(home, 'app-closed'), 'it could write nothing more').toEqual([]);
      lastTime = [...logText(home).matchAll(new RegExp(`^${TIME}`, 'gm'))].at(-1)![0];
    } finally {
      await first.close();
    }

    const second = await openApp({ home, port });
    try {
      await expectConnected(second);
      const noted = await expectLogged(home, 'app-ended-badly');
      // To the second: the time of the last line of that run.
      expect(noted.slice(noted.indexOf(' '))).toContain(lastTime.slice(0, 19));
    } finally {
      await second.close();
    }
  });
});

test('nothing planted in the project, the environment or the error is in the logs (AC3)', async () => {
  test.skip(packaged, "the packaged app's own worker cannot be made to fail");
  await withHome(async (home, port) => {
    // Fake secrets, put together as the test runs.
    const mark = (name: string) => `zq${name}planted`;
    const password = `${mark('pw')}${'7'.repeat(8)}`;
    const githubKey = `ghp_${mark('gh')}${'A1'.repeat(14)}`;
    const project = writeProject(home, 'sample');
    const feature = path.join(project, 'tasks', 'features', 'f1');
    fs.mkdirSync(feature, { recursive: true });
    fs.writeFileSync(path.join(feature, 'plan.md'), `# ${mark('plan')}\n`);
    fs.writeFileSync(path.join(feature, 'feature-state.md'), 'status: planned\n');
    fs.writeFileSync(path.join(project, 'source.ts'), `// ${mark('source')}\n`);
    // The worker starts only with a key of 64 hex characters.
    const accessKey = 'facade'.repeat(11).slice(0, 64);
    fs.writeFileSync(path.join(home, 'token'), accessKey);
    const copy = copyApp(false);
    copy.addCrashingWorker();
    const opened = await openApp({ home, port, appDir: copy.appDir, env: { HARNESS_SAMPLE_SECRET: mark('environment') } });
    try {
      const page = await expectConnected(opened);
      await expectLogged(home, 'worker-started');
      orderCrash(home, {
        message: [
          `harmless-crash-mark password=${password} ${githubKey} ${accessKey}`,
          '@@ -1 +1 @@',
          `-const ${mark('removed')} = 1;`,
          `+const ${mark('added')} = 2;`,
        ].join('\n'),
        cause: `Authorization: Bearer ${mark('bearer')}`,
        hanging: mark('property'),
      });
      await expectLogged(home, 'worker-crashed');
      await page.evaluate((title) => console.error(`could not show "${title}"`), mark('title'));
      await expect.poll(() => entries(home, 'page-error').length, { message: 'the console error' }).toBeGreaterThan(0);
      await opened.app.close();
      await expectLogged(home, 'app-closed');

      const folder = path.join(home, 'logs');
      const files = fs.readdirSync(folder);
      expect(files, 'both logs are there').toEqual(expect.arrayContaining(['app.log', 'worker.log']));
      const marks = ['plan', 'source', 'environment', 'pw', 'gh', 'removed', 'added', 'bearer', 'property', 'title']
        .map(mark).concat('facade', CHATTER);
      for (const name of ['app.log', 'worker.log']) {
        const text = fs.readFileSync(path.join(folder, name), 'utf8');
        expect(text, `${name}: companion, the crash is in it`).toContain('harmless-crash-mark');
        for (const planted of marks) {
          console.log(`${name}: ${planted}: ${text.includes(planted) ? 'FOUND' : 'not there'}`);
        }
      }
      for (const name of files) {
        const text = fs.readFileSync(path.join(folder, name), 'utf8');
        expect(marks.filter((planted) => text.includes(planted)), name).toEqual([]);
      }
    } finally {
      await opened.close();
      copy.remove();
    }
  });
});

test('the screen says why and where the log is (AC5)', async () => {
  test.skip(packaged, "the packaged app's own worker cannot be made to fail");
  await withHome(async (home, port) => {
    const copy = copyApp(true);
    control(home).set('fail-at-start');
    const opened = await openApp({ home, port, appDir: copy.appDir });
    try {
      const body = (await opened.app.firstWindow()).locator('body');
      await expect(body).toContainText('The worker could not start. Harness keeps trying.');
      await expect(body).toContainText(/What happened is in .+app\.log\./);
      await picture(opened, 'why');
      const named = /What happened is in (.+?app\.log)\./.exec((await body.textContent()) ?? '')![1]!;
      expect(fs.existsSync(named), `the file the screen names is there: ${named}`).toBe(true);
      expect(fs.realpathSync(named)).toBe(fs.realpathSync(logFile(home)));
      expect(fs.readFileSync(named, 'utf8')).toContain('stand-in: cannot go on');
    } finally {
      await opened.close();
      copy.remove();
    }
  });
});

test('the start closes an open home to others only when it is the default one (P1)', async () => {
  test.skip(process.platform === 'win32', 'Windows has no such modes, and HOME does not move the home there');
  const userHome = tempDir('harness-user-');
  // A home as a build from before this left it.
  const openHome = (home: string) => {
    fs.mkdirSync(path.join(home, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(home, 'logs', 'app.log'), '');
    for (const [name, mode] of [['.', 0o755], ['logs', 0o755], ['logs/app.log', 0o644]] as const) {
      fs.chmodSync(path.join(home, name), mode);
    }
  };
  const modes = (home: string) => ['.', 'logs', 'logs/app.log']
    .map((name) => (fs.statSync(path.join(home, name)).mode & 0o777).toString(8));
  try {
    // The default home, in a user's home of the test's own.
    const own = path.join(userHome, '.harness');
    openHome(own);
    const first = await openApp({ userHome });
    try {
      await expectConnected(first);
      await expectLogged(own, 'app-started');
      expect(modes(own)).toEqual(['700', '700', '600']);
    } finally {
      await first.close();
    }

    const chosen = path.join(userHome, 'chosen');
    openHome(chosen);
    const second = await openApp({ home: chosen });
    try {
      await expectConnected(second);
      await expectLogged(chosen, 'app-started');
      expect(modes(chosen), 'a chosen home keeps its folders').toEqual(['755', '755', '600']);
    } finally {
      await second.close();
    }
  } finally {
    removeDir(userHome);
  }
});

test('with a file where the logs folder should be, the app still connects (AC6)', async () => {
  await withHome(async (home, port) => {
    fs.writeFileSync(path.join(home, 'logs'), 'a file where the folder should be');
    const opened = await openApp({ home, port });
    try {
      await expectConnected(opened);
      await picture(opened, 'cannot-write');
      const about = () => opened.output().split('\n').filter((said) => /\blog\b/i.test(said));
      await expect.poll(about, { message: 'one line says the log cannot be written' }).toHaveLength(1);
      await opened.app.close();
      expect(about(), 'still only one').toHaveLength(1);
      expect(fs.readFileSync(path.join(home, 'logs'), 'utf8')).toBe('a file where the folder should be');
      // The settings and the key are the worker's own files.
      expect(fs.readdirSync(home).filter((name) => name !== 'settings.json').sort(), 'written nowhere else').toEqual(['logs', 'token']);
    } finally {
      await opened.close();
    }
  });
});
