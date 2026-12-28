// `npm run screenshot -- --out <folder> [--feature <project>/<fid>]`: writes pictures of the app as it shows a
// running worker: board.png, and run.png of the named Feature's run, else of the first one in Running.
// It never starts a worker, and is not part of the packaged app.
import { _electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { NEVER_START_SWITCH } from '../main/launch-flags.js';
import { keyFile, readKey } from '../main/worker-key.js';
import { workerPort } from '../main/worker-port.js';
import { createWorkerProof } from '../main/worker-proof.js';
import { launchOptions } from './launch-options.js';

// How long the window may take to say Connected.
const CONNECTED_LIMIT_MS = 20_000;
// How long the board may take to arrive once the window is connected.
const BOARD_LIMIT_MS = 10_000;
const FIRST_ANSWER_LIMIT_MS = 5_000;

// Says at once why there is no picture to take, before a window is opened.
async function requireWorker(port: number): Promise<void> {
  const address = `http://127.0.0.1:${port}`;
  const proof = createWorkerProof(() => readKey(keyFile(process.env, os.homedir())));
  const found = await proof.probe(port, FIRST_ANSWER_LIMIT_MS);
  if (found === 'usable') return;
  if (found === 'not-proven') {
    throw new Error(`the program at ${address} cannot prove that it is your worker: stop it, or set another port in settings.json`);
  }
  if (found === 'too-old') {
    throw new Error(`the worker at ${address} is older than the app: stop it and start this one`);
  }
  throw new Error(`no worker answers at ${address}: start one first (npm --prefix worker start)`);
}

// Resolves with why the window is not connected, or with nothing once it is.
function waitUntilConnected(page: Page): Promise<string | undefined> {
  return page.getByText('Connected', { exact: true }).waitFor({ state: 'visible', timeout: CONNECTED_LIMIT_MS })
    .then(() => undefined, async () => {
      const shown = (await page.locator('body').innerText()).replace(/\s+/g, ' ').trim();
      return `the window did not say Connected within ${CONNECTED_LIMIT_MS / 1_000} s, it shows: ${shown}`;
    });
}

// Resolves once the columns are on the screen; else with what is missing, and with why when the window says.
function waitForBoard(page: Page): Promise<string | undefined> {
  return page.locator('main section[aria-label="Board"]').waitFor({ state: 'visible', timeout: BOARD_LIMIT_MS })
    .then(() => undefined, async () => {
      const said = await page.locator('main [data-board-problem]').allInnerTexts();
      const missing = `the window did not show the board within ${BOARD_LIMIT_MS / 1_000} s`;
      return [missing, ...said].join(', it shows: ').replace(/\s+/g, ' ');
    });
}

// True when every pixel of the picture is the same, which is what a page that drew nothing gives.
function isBlank(app: ElectronApplication, picture: Buffer): Promise<boolean> {
  return app.evaluate(({ nativeImage }, base64) => {
    const pixels = nativeImage.createFromBuffer(Buffer.from(base64, 'base64')).toBitmap();
    const first = pixels.subarray(0, 4);
    for (let at = 4; at < pixels.length; at += 4) {
      if (!first.equals(pixels.subarray(at, at + 4))) return false;
    }
    return true;
  }, picture.toString('base64'));
}

// What opens the named Feature's run on the Board: its card in a column, else its name on its Needs-you card or in the
// Parked row, where a click anywhere else could press a button.
function openerOf(feature: string): string {
  const card = JSON.stringify(`card:${feature}`);
  const name = JSON.stringify(`name:${feature}`);
  return `main button[data-place=${card}], main button[data-place=${name}]`;
}

// Opens the run of the named Feature of the Board, else of the first one in Running; false when none is running.
async function openRun(page: Page, feature: string | undefined): Promise<boolean> {
  const board = page.locator('main section[aria-label="Board"]');
  const card = page.locator(feature === undefined
    ? 'main section[aria-label="Board"] [aria-label="Running"] button[data-place^="card:"]'
    : openerOf(feature));
  await board.waitFor({ state: 'visible', timeout: BOARD_LIMIT_MS });
  if (await card.count() === 0) {
    if (feature !== undefined) throw new Error(`the board has no card of the feature ${feature}`);
    return false;
  }
  await card.first().click();
  await page.locator('main [data-screen="run"]').locator('aside[aria-label="At a glance"], .run-note').first()
    .waitFor({ state: 'visible', timeout: BOARD_LIMIT_MS });
  return true;
}

interface Pictures { readonly board: Buffer; readonly run?: Buffer }

async function takePictures(userData: string, feature: string | undefined): Promise<Pictures> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // Set by some editors' terminals, it would run Electron as plain Node.
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  const { args, cwd } = launchOptions(import.meta.url, userData);
  // The command never starts a worker, and neither does the app it opens, whatever that one finds.
  const app = await _electron.launch({ args: [...args, `--${NEVER_START_SWITCH}`], cwd, env });
  try {
    const page = await app.firstWindow();
    const missing = await waitUntilConnected(page) ?? await waitForBoard(page);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const picture = await page.screenshot();
    // A page that drew nothing never says Connected either, and being blank is then the reason.
    if (await isBlank(app, picture)) throw new Error('the picture of the window is blank');
    if (missing !== undefined) throw new Error(missing);
    if (!await openRun(page, feature)) return { board: picture };
    return { board: picture, run: await page.screenshot() };
  } finally {
    await app.close();
  }
}

async function writePicture(folder: string, name: string, picture: Buffer): Promise<string> {
  const file = path.join(folder, name);
  try {
    await writeFile(file, picture);
  } catch (error) {
    throw new Error(`cannot write ${file}: ${(error as Error).message}`);
  }
  return file;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { out: { type: 'string' }, feature: { type: 'string' } } });
  // npm runs the script in desktop/; a relative folder is meant from where the person ran it.
  const folder = path.resolve(process.env['INIT_CWD'] ?? process.cwd(), values.out ?? os.tmpdir());
  await requireWorker(await workerPort(process.env, os.homedir()));
  try {
    await mkdir(folder, { recursive: true });
  } catch (error) {
    throw new Error(`cannot use the folder ${folder}: ${(error as Error).message}`);
  }
  const userData = await mkdtemp(path.join(os.tmpdir(), 'harness-screenshot-'));
  try {
    const pictures = await takePictures(userData, values.feature);
    console.log(await writePicture(folder, 'board.png', pictures.board));
    if (pictures.run === undefined) console.log('no feature is running: no run.png (name one with --feature <project>/<fid>)');
    else console.log(await writePicture(folder, 'run.png', pictures.run));
  } finally {
    await rm(userData, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch((error: unknown) => {
  console.error(`screenshot failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
