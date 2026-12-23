// How the screenshot command opens the app: which folder, with which arguments.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface LaunchOptions { readonly args: string[]; readonly cwd: string }

export function launchOptions(scriptUrl: string, userData: string): LaunchOptions {
  // No trailing separator: on Windows Playwright launches through a shell, where a closing "\" would
  // escape the argument's closing quote.
  const appDir = path.resolve(fileURLToPath(new URL('../..', scriptUrl)));
  return { args: [appDir, `--user-data-dir=${userData}`], cwd: appDir };
}
