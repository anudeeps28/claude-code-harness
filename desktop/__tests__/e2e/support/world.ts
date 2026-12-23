// The world around the app in an end-to-end test: a temp HARNESS_HOME, fixture projects, a worker started
// as its Interface says, and the screenshot command. Nothing here touches the real ~/.harness or port 4000,
// and everything it starts it also stops.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const repoRoot = path.resolve(desktopDir, '..');

export const tempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
export const removeDir = (dir: string): void => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });

// A project with no Feature yet, listed in the home's projects.json.
export function writeProject(home: string, id: string): string {
  const project = path.join(home, 'fixtures', id);
  fs.mkdirSync(path.join(project, 'tasks', 'features'), { recursive: true });
  fs.writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ projects: [{ id, path: project }] }));
  return project;
}

// A port nothing listens on: taken from the system, then released.
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

export function isListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

export interface Worker { readonly port: number; readonly pid: number; readonly stop: () => Promise<void> }

export async function startWorker(home: string, onPort = 0): Promise<Worker> {
  const main = path.join(repoRoot, 'worker', 'dist', 'lib', 'main.js');
  if (!fs.existsSync(main)) throw new Error(`${main} is missing: run "npm --prefix worker run build" first`);
  const child = spawn(process.execPath, [main], {
    env: { ...process.env, HARNESS_HOME: home, HARNESS_WORKER_PORT: String(onPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  };
  let output = '';
  const port = new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the worker printed no start line: ${output}`)), 15_000);
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const line = /worker listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (line) { clearTimeout(timer); resolve(Number(line[1])); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`the worker exited ${code}: ${output}`)); });
  });
  try {
    return { port: await port, pid: child.pid!, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

// Ends a process this file started, with everything it started itself (npm, node, Electron).
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // The whole group has already ended.
  }
}

export interface Run { readonly code: number | null; readonly output: string }

const spawnOptions = (cwd: string, env: Record<string, string>) =>
  ({ cwd, env: { ...process.env, ...env }, detached: process.platform !== 'win32' });

// `npm run screenshot -- <args>` in desktop/.
export function runScreenshot(args: readonly string[], env: Record<string, string>): Promise<Run> {
  const npmCli = process.env['npm_execpath'];
  const npmArgs = ['run', 'screenshot', '--', ...args];
  const options = spawnOptions(desktopDir, env);
  return collect(npmCli
    ? spawn(process.execPath, [npmCli, ...npmArgs], options)
    : spawn('npm', npmArgs, { ...options, shell: process.platform === 'win32' }));
}

// The same command as built into another app folder.
export function runScreenshotIn(appDir: string, args: readonly string[], env: Record<string, string>): Promise<Run> {
  const script = path.join(appDir, 'dist', 'screenshot', 'screenshot.js');
  return collect(spawn(process.execPath, [script, ...args], spawnOptions(appDir, env)));
}

// A copy of the built app whose page has the word "Harness" in the colour of its background, so it draws
// nothing. It lies under desktop/dist/, where it finds desktop's installed packages.
export function writeBlankApp(): string {
  const dist = path.join(desktopDir, 'dist');
  const appDir = fs.mkdtempSync(path.join(dist, 'blank-app-'));
  fs.copyFileSync(path.join(desktopDir, 'package.json'), path.join(appDir, 'package.json'));
  for (const folder of ['main', 'screenshot']) {
    fs.cpSync(path.join(dist, folder), path.join(appDir, 'dist', folder), { recursive: true });
  }
  const renderer = path.join(appDir, 'dist', 'renderer');
  fs.mkdirSync(renderer);
  fs.writeFileSync(path.join(renderer, 'blank.css'), 'html, body { margin: 0; background: #000; color: #000; }\n');
  fs.writeFileSync(path.join(renderer, 'index.html'),
    '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./blank.css"><body>Harness</body>\n');
  return appDir;
}

function collect(child: ChildProcess): Promise<Run> {
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      killTree(child);
      reject(new Error(`the screenshot command did not end within 60 s: ${output}`));
    }, 60_000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timer);
      killTree(child);
      resolve({ code, output });
    });
  });
}
