// Opens the built app, or with HARNESS_APP=packaged the packaged one, with its own --user-data-dir and its
// own home folder in the system's temporary folder, reads what it prints, and closes it again, with any worker it started.
import { _electron, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { endWorkers, workersOf } from './processes.js';
import { desktopDir, removeDir, tempDir } from './world.js';

export const packaged = process.env['HARNESS_APP'] === 'packaged';

export function packagedExecutable(): string {
  const out = path.join(desktopDir, 'dist', 'package');
  const folders = fs.existsSync(out) ? fs.readdirSync(out) : [];
  const candidates = process.platform === 'darwin'
    ? folders.filter((f) => f.startsWith('mac')).map((f) => path.join(out, f, 'Harness.app', 'Contents', 'MacOS', 'Harness'))
    : folders.filter((f) => f.endsWith('unpacked')).map((f) => path.join(out, f, 'Harness.exe'));
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) throw new Error(`no packaged app under ${out}: run "npm run package" first`);
  return found;
}

export interface OpenApp {
  readonly app: ElectronApplication;
  readonly close: () => Promise<void>;
  // Everything the app has printed on standard output so far.
  readonly output: () => string;
  readonly userData: string;
  readonly home: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface OpenOptions {
  // A home the test made, and removes itself. Without it the app gets one of its own.
  readonly home?: string;
  // Without it 0: the app starts a worker of its own on a free port, never meeting one on the real port.
  readonly port?: number;
  // Another copy of the built app (never used with a packaged run).
  readonly appDir?: string;
  // Another copy of the packaged app's program (only used with a packaged run).
  readonly executable?: string;
  // A folder the test made, and removes itself, to open the app twice on the same page storage.
  readonly userData?: string;
  // Added to the app's environment. HARNESS_HOME cannot be changed here.
  readonly env?: Readonly<Record<string, string>>;
  // A user's home the test made, and removes itself. The app then gets no HARNESS_HOME and runs on its default,
  // `.harness` in that folder. Not for Windows, where HOME does not say where the home is.
  readonly userHome?: string;
}

// The app writes its log in its HARNESS_HOME, so a test opens it only on a folder in the system's temporary
// folder, never on the real ~/.harness.
function requireTempHome(home: string): void {
  const real = (folder: string) => fs.realpathSync.native(folder);
  const within = path.relative(real(os.tmpdir()), real(home));
  if (within === '' || within === '..' || within.startsWith(`..${path.sep}`) || path.isAbsolute(within)) {
    throw new Error(`the app is not opened: HARNESS_HOME is not in the system's temporary folder: ${home}`);
  }
}

export function appEnv(home: string, port: number): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  env['HARNESS_HOME'] = home;
  env['HARNESS_WORKER_PORT'] = String(port);
  return env;
}

// What the worker the app is connected to answers. Asked from the page, whose requests carry the app's pass.
export const askWorker = <Reply>(page: Page, route: string): Promise<Reply> => page.evaluate(async (asked) => {
  const address = new URLSearchParams(window.location.hash.slice(1)).get('worker');
  const answer = await fetch(`${address}${asked}`);
  if (!answer.ok) throw new Error(`${asked} answered ${answer.status}`);
  return (await answer.json()) as Reply;
}, route);

// The process ids on the app's "worker started" lines.
export const startedPids = (output: string): number[] => output.split('\n')
  .filter((line) => line.includes('worker started'))
  .map((line) => Number(/\d+/.exec(line.replace(/https?:\/\/\S+/g, ''))?.[0]))
  .filter((pid) => Number.isInteger(pid) && pid > 0);

interface LogsCollector { onMessage: (listener: (message: string) => void) => void }

// The packaged app runs before the launch returns, and Playwright has read its first lines by then, so a
// listener on the process misses them. Playwright keeps every line it read; this takes them from there,
// which is inside Playwright (its version is pinned).
function readOutput(app: ElectronApplication): () => string {
  const inside = app as unknown as {
    _connection: { toImpl?: (x: unknown) => { _browserContext: { _browser: { options: {
      browserLogsCollector: LogsCollector;
    } } } } };
  };
  const logs = inside._connection.toImpl?.(app)._browserContext._browser.options.browserLogsCollector;
  if (!logs) throw new Error("Playwright no longer keeps the app's output where this reads it");
  let printed = '';
  logs.onMessage((message) => {
    const line = /^\[pid=\d+\]\[out\] (.*)$/s.exec(message);
    if (line) printed += `${line[1]}\n`;
  });
  return () => printed;
}

export async function openApp(options: OpenOptions = {}): Promise<OpenApp> {
  const userData = options.userData ?? tempDir('harness-userdata-');
  const { userHome } = options;
  const home = userHome === undefined ? options.home ?? tempDir('harness-home-') : path.join(userHome, '.harness');
  const env: Record<string, string> = { ...appEnv(home, options.port ?? 0), ...options.env, HARNESS_HOME: home };
  if (userHome !== undefined) {
    if (process.platform === 'win32') throw new Error('the app is not opened: HOME does not move the home on Windows');
    delete env['HARNESS_HOME'];
    env['HOME'] = userHome;
  }
  const appDir = options.appDir ?? desktopDir;
  // In another HOME, macOS has no keychain and would ask for one in a window.
  const flags = [`--user-data-dir=${userData}`, ...(userHome === undefined ? [] : ['--use-mock-keychain'])];
  const cleanUp = () => {
    if (options.userData === undefined) removeDir(userData);
    if (options.home === undefined && userHome === undefined) removeDir(home);
  };
  try {
    requireTempHome(home);
  } catch (error) {
    cleanUp();
    throw error;
  }
  if (!packaged && !fs.existsSync(path.join(appDir, 'dist', 'main', 'main.js'))) {
    cleanUp();
    throw new Error('the app is not built: run "npm run build" first');
  }
  const app = await _electron.launch(packaged
    ? { executablePath: options.executable ?? packagedExecutable(), args: flags, env }
    : { args: [appDir, ...flags], cwd: appDir, env });
  // Taken now: Playwright cannot give it once the app has ended.
  const child = app.process();
  let printed: () => string;
  try {
    printed = readOutput(app);
  } catch (error) {
    // The test gets no handle to close it with.
    try {
      await app.close();
    } finally {
      cleanUp();
    }
    throw error;
  }
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    // While the app still runs, its children show which workers are its own.
    const mainPid = await app.evaluate(() => process.pid).catch(() => 0);
    const own = mainPid ? workersOf(mainPid) : [];
    const force = setTimeout(() => child.kill(), 30_000);
    try {
      await app.close();
    } finally {
      clearTimeout(force);
      try {
        await endWorkers([...own, ...startedPids(printed())]);
      } finally {
        cleanUp();
      }
    }
  };
  return { app, close, output: printed, userData, home, env };
}
