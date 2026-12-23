// Opens the built app, or with HARNESS_APP=packaged the packaged one, with its own --user-data-dir and a
// temp HARNESS_HOME, and closes it again.
import { _electron, type ElectronApplication } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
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

export interface OpenApp { readonly app: ElectronApplication; readonly close: () => Promise<void> }

export async function openApp(): Promise<OpenApp> {
  const userData = tempDir('harness-userdata-');
  const home = tempDir('harness-home-');
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  // Port 0: whatever the app does with a worker, it never meets one already running on the real port.
  env['HARNESS_HOME'] = home;
  env['HARNESS_WORKER_PORT'] = '0';
  const flag = `--user-data-dir=${userData}`;
  const cleanUp = () => { removeDir(userData); removeDir(home); };
  if (!packaged && !fs.existsSync(path.join(desktopDir, 'dist', 'main', 'main.js'))) {
    cleanUp();
    throw new Error('the app is not built: run "npm run build" first');
  }
  const app = await _electron.launch(packaged
    ? { executablePath: packagedExecutable(), args: [flag], env }
    : { args: [desktopDir, flag], cwd: desktopDir, env });
  const close = async () => {
    const child = app.process();
    const force = setTimeout(() => child.kill('SIGKILL'), 15_000);
    try {
      await app.close();
    } finally {
      clearTimeout(force);
      cleanUp();
    }
  };
  return { app, close };
}
