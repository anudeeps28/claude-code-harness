// The app's entry: one locked-down window on app://harness/, and the worker kept beside it.
import { app, BrowserWindow, powerMonitor, session } from 'electron';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchMainErrors, watchPageErrors } from './app-errors.js';
import { bringToFront } from './bring-to-front.js';
import { harnessHome } from './harness-home.js';
import { NEVER_START_SWITCH } from './launch-flags.js';
import { type AppLog, createLog } from './log.js';
import type { Pings } from './pings.js';
import { sendWorkerPass } from './page-pass.js';
import { mayRequest } from './requests.js';
import { APP_ORIGIN, registerScheme, serveScheme } from './scheme.js';
import { createSystemPings } from './system-pings.js';
import { startedFromTerminal } from './worker-env.js';
import { createWorkerKeeper, type KeeperState, type WorkerKeeper } from './worker-keeper.js';
import { keyFile, readKey } from './worker-key.js';
import { appWorkerPort } from './worker-port.js';
import { createWorkerProcess, spawnProgram } from './worker-process.js';
import { createWorkerProof } from './worker-proof.js';

const isOwnAddress = (address: string) => address.startsWith(`${APP_ORIGIN}/`);

let window: BrowserWindow | undefined;
let keeper: WorkerKeeper | undefined;
let pings: Pings | undefined;
// The card of a clicked notification, until the page has been told of it once.
let clicked: string | undefined;
let state: KeeperState = { state: 'starting' };
// A change of address while the page is still loading would cancel the load.
let loaded = false;
// Made before anything else, once this is known to be the only app.
let log: AppLog;

// The page is told through the part of its address after "#", and told nothing else.
function pageAddress(told: KeeperState, card?: string): string {
  const parts = new URLSearchParams({ state: told.state });
  if (told.state === 'ready') parts.set('worker', told.address);
  else {
    if (told.reason !== undefined) parts.set('reason', told.reason);
    if (told.error !== undefined) parts.set('error', told.error);
    const place = log.place();
    if (place !== null) parts.set('log', place);
  }
  if (card !== undefined) parts.set('card', card);
  return `${APP_ORIGIN}/#${parts.toString()}`;
}

function tellPage(): void {
  if (!loaded || !window || window.isDestroyed()) return;
  // Written once: the next address has no card, so that nothing jumps back to it.
  const card = clicked;
  clicked = undefined;
  window.loadURL(pageAddress(state, card)).catch((error: unknown) => {
    console.error(`the page was not told about the worker: ${String(error)}`);
  });
}

function refuseEveryPermission(): void {
  const { defaultSession } = session;
  defaultSession.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
  defaultSession.setPermissionCheckHandler(() => false);
  defaultSession.setDevicePermissionHandler(() => false);
}

const workerAddress = () => (state.state === 'ready' ? state.address : null);
const workerKey = () => readKey(keyFile(process.env, os.homedir()));
// One for the keeper's looks at the port and the page's requests, so that both use one pass.
const workerProof = createWorkerProof(workerKey);

function refuseOtherRequests(): void {
  session.defaultSession.webRequest.onBeforeRequest((details, decide) => {
    decide({ cancel: !mayRequest(details.url, workerAddress()) });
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
    probe: workerProof.probe,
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
      // The ids are kept, so what came up while the worker was away is announced when it is back.
      if (next.state === 'ready') pings?.follow(next.address);
      else pings?.stop();
    },
    log: (line) => console.log(line),
    record: (event, facts, error) => log.write(event, facts, error),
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
  watchPageErrors(opened.webContents, log);
  opened.once('ready-to-show', () => opened.show());
  const first = pageAddress(state);
  opened.webContents.once('did-finish-load', () => {
    loaded = true;
    if (pageAddress(state) !== first || clicked !== undefined) tellPage();
  });
  await opened.loadURL(first);
}

const showFirstWindow = () => bringToFront(window);

function openCard(card: string): void {
  clicked = card;
  showFirstWindow();
  tellPage();
}

// Quits only after the worker the app started has ended.
function stopWorkerBeforeQuitting(): void {
  let stopped = false;
  app.on('will-quit', (event) => {
    if (stopped || !keeper) return;
    event.preventDefault();
    pings?.stop();
    keeper.stop()
      .catch((error: unknown) => console.error(`the worker was not stopped: ${String(error)}`))
      .finally(() => {
        stopped = true;
        // With nothing to stop this runs while the quit is still being turned down, and would be ignored.
        setImmediate(() => app.quit());
      });
  });
}

const NO_LOG: AppLog = { write: () => {}, place: () => null, noteLastRun: () => {}, closeToOthers: () => {} };

// The log lies beside the worker's settings, under HARNESS_HOME. The window the screenshot command opens
// writes none: it may run beside the app, whose log would then tell of a run that ended badly.
function openLog(): AppLog {
  if (app.commandLine.hasSwitch(NEVER_START_SWITCH)) return NO_LOG;
  const made = createLog({
    folder: path.resolve(harnessHome(process.env, os.homedir()), 'logs'),
    version: app.getVersion(),
    now: () => Date.now(),
  });
  watchMainErrors({ log: made, process, windowOpen: () => loaded, exit: (code) => app.exit(code) });
  // With HARNESS_HOME set, the folders are the person's to share.
  made.closeToOthers(!process.env['HARNESS_HOME']);
  made.noteLastRun();
  made.write('app-started', { system: `${process.platform} ${os.release()}`, pid: process.pid });
  // By now the worker the app started has ended: quitting waits for it.
  app.on('quit', () => made.write('app-closed'));
  return made;
}

function run(): void {
  log = openLog();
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
      sendWorkerPass(session.defaultSession.webRequest, workerProof, workerAddress,
        () => session.defaultSession.closeAllConnections());
      serveScheme();
      const opening = openWindow();
      // The screenshot command's window may run beside the app, and announces nothing.
      if (!app.commandLine.hasSwitch(NEVER_START_SWITCH)) pings = createSystemPings(openCard, workerKey);
      keeper = keepWorker();
      keeper.start();
      return opening;
    })
    .catch((error: unknown) => {
      log.write('app-error', {}, error);
      console.error(`Harness could not open its window: ${String(error)}`);
      app.exit(1);
    });
}

// Only one app at a time: a second one shows the first one's window and ends.
if (app.requestSingleInstanceLock()) run();
else app.quit();
