// The app's entry: one locked-down window on app://harness/, and the worker kept beside it.
import { app, BrowserWindow, powerMonitor, session } from 'electron';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NEVER_START_SWITCH } from './launch-flags.js';
import { mayRequest } from './requests.js';
import { APP_ORIGIN, registerScheme, serveScheme } from './scheme.js';
import { startedFromTerminal } from './worker-env.js';
import { createWorkerKeeper, type KeeperState, type WorkerKeeper } from './worker-keeper.js';
import { appWorkerPort } from './worker-port.js';
import { probeWorker } from './worker-probe.js';
import { createWorkerProcess, spawnProgram } from './worker-process.js';

const isOwnAddress = (address: string) => address.startsWith(`${APP_ORIGIN}/`);

let window: BrowserWindow | undefined;
let keeper: WorkerKeeper | undefined;
let state: KeeperState = { state: 'starting' };
// A change of address while the page is still loading would cancel the load.
let loaded = false;

// The page is told through the part of its address after "#", and told nothing else.
function pageAddress(told: KeeperState): string {
  const parts = new URLSearchParams({ state: told.state });
  if (told.state === 'ready') parts.set('worker', told.address);
  else {
    if (told.reason !== undefined) parts.set('reason', told.reason);
    if (told.error !== undefined) parts.set('error', told.error);
  }
  return `${APP_ORIGIN}/#${parts.toString()}`;
}

function tellPage(): void {
  if (!loaded || !window || window.isDestroyed()) return;
  window.loadURL(pageAddress(state)).catch((error: unknown) => {
    console.error(`the page was not told about the worker: ${String(error)}`);
  });
}

function refuseEveryPermission(): void {
  const { defaultSession } = session;
  defaultSession.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
  defaultSession.setPermissionCheckHandler(() => false);
  defaultSession.setDevicePermissionHandler(() => false);
}

function refuseOtherRequests(): void {
  session.defaultSession.webRequest.onBeforeRequest((details, decide) => {
    const worker = state.state === 'ready' ? state.address : null;
    decide({ cancel: !mayRequest(details.url, worker) });
  });
}

// The packaged app carries its own copy of the worker; from the repo it is the one beside desktop/.
function workerFile(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'worker', 'dist', 'lib', 'main.js')
    : fileURLToPath(new URL('../../../worker/dist/lib/main.js', import.meta.url));
}

function keepWorker(): WorkerKeeper {
  const mainFile = workerFile();
  return createWorkerKeeper({
    port: () => appWorkerPort(process.env, os.homedir()),
    built: () => existsSync(mainFile),
    mayStart: !app.commandLine.hasSwitch(NEVER_START_SWITCH),
    probe: probeWorker,
    createProcess: () => createWorkerProcess({
      spawn: spawnProgram,
      execPath: process.execPath,
      mainFile,
      baseEnv: process.env,
      platform: process.platform,
      fromTerminal: startedFromTerminal(process.env),
    }),
    clock: {
      // The wall clock, which also counts the time the computer slept.
      now: () => Date.now(),
      after: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    },
    sleep: {
      onSuspend: (run) => void powerMonitor.on('suspend', run),
      onResume: (run) => void powerMonitor.on('resume', run),
    },
    changed: (next) => {
      state = next;
      tellPage();
    },
    log: (line) => console.log(line),
  });
}

async function openWindow(): Promise<void> {
  const opened = new BrowserWindow({
    title: 'Harness',
    width: 1280,
    height: 800,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window = opened;
  opened.once('ready-to-show', () => opened.show());
  const first = pageAddress(state);
  opened.webContents.once('did-finish-load', () => {
    loaded = true;
    if (pageAddress(state) !== first) tellPage();
  });
  await opened.loadURL(first);
}

function showFirstWindow(): void {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

// Quits only after the worker the app started has ended.
function stopWorkerBeforeQuitting(): void {
  let stopped = false;
  app.on('will-quit', (event) => {
    if (stopped || !keeper) return;
    event.preventDefault();
    keeper.stop()
      .catch((error: unknown) => console.error(`the worker was not stopped: ${String(error)}`))
      .finally(() => {
        stopped = true;
        // With nothing to stop this runs while the quit is still being turned down, and would be ignored.
        setImmediate(() => app.quit());
      });
  });
}

function run(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', (event) => {
      if (!isOwnAddress(event.url)) event.preventDefault();
    });
    contents.on('will-redirect', (event) => {
      if (!isOwnAddress(event.url)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
  registerScheme();
  app.on('second-instance', showFirstWindow);
  app.on('window-all-closed', () => app.quit());
  stopWorkerBeforeQuitting();
  app.whenReady()
    .then(() => {
      refuseEveryPermission();
      refuseOtherRequests();
      serveScheme();
      const opening = openWindow();
      keeper = keepWorker();
      keeper.start();
      return opening;
    })
    .catch((error: unknown) => {
      console.error(`Harness could not open its window: ${String(error)}`);
      app.exit(1);
    });
}

// Only one app at a time: a second one shows the first one's window and ends.
if (app.requestSingleInstanceLock()) run();
else app.quit();
