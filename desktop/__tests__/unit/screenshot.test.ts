// @vitest-environment node
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { launchOptions } from '../../lib/screenshot/launch-options.js';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// On Windows Playwright launches through a shell and wraps each argument in quotes, so an argument that
// ends in "\" turns its closing quote into a literal one and swallows the next argument.
test('the screenshot command hands the launch no path that ends in a separator (AC3)', () => {
  const script = pathToFileURL(path.join(desktopDir, 'dist', 'screenshot', 'screenshot.js')).href;
  const userData = path.join(os.tmpdir(), 'harness-screenshot-sample');
  const { args, cwd } = launchOptions(script, userData);
  expect(args).toEqual([desktopDir, `--user-data-dir=${userData}`]);
  expect(cwd).toBe(desktopDir);
  expect(args.filter((arg) => /[\\/]$/.test(arg))).toEqual([]);
});
