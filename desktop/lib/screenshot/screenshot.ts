// `npm run screenshot -- --out <folder>`: writes a picture of the app as it shows a running worker.
// It never starts a worker, and is not part of the packaged app.
import { _electron, type ElectronApplication } from '@playwright/test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { workerPort } from '../main/worker-port.js';
import { launchOptions } from './launch-options.js';

async function requireWorker(port: number): Promise<void> {
  const address = `http://127.0.0.1:${port}`;
  const answered = await fetch(`${address}/api/health`, { signal: AbortSignal.timeout(5_000) })
    .then((response) => response.ok, () => false);
  if (!answered) {
    throw new Error(`no worker answers at ${address}: start one first (npm --prefix worker start)`);
  }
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

async function takePicture(userData: string): Promise<Buffer> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // Set by some editors' terminals, it would run Electron as plain Node.
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  const app = await _electron.launch({ ...launchOptions(import.meta.url, userData), env });
  try {
    const page = await app.firstWindow();
    await page.getByText('Harness').first().waitFor({ state: 'visible' });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const picture = await page.screenshot();
    if (await isBlank(app, picture)) throw new Error('the picture of the window is blank');
    return picture;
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
  const { values } = parseArgs({ options: { out: { type: 'string' } } });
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
    console.log(await writePicture(folder, 'board.png', await takePicture(userData)));
  } finally {
    await rm(userData, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch((error: unknown) => {
  console.error(`screenshot failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
