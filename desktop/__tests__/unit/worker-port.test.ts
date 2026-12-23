// @vitest-environment node
// Which port the worker is on. Nothing here connects to, starts or stops anything.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { workerPort } from '../../lib/main/worker-port.js';

let userHome: string;
let harnessHome: string;

beforeEach(() => {
  userHome = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-port-'));
  harnessHome = path.join(userHome, 'harness');
  fs.mkdirSync(harnessHome);
});
afterEach(() => fs.rmSync(userHome, { recursive: true, force: true }));

const writeSettings = (folder: string, text: string) => {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'settings.json'), text);
};
const env = (port?: string) => ({ HARNESS_HOME: harnessHome, HARNESS_WORKER_PORT: port });

test('HARNESS_WORKER_PORT comes before the settings file (AC3)', async () => {
  writeSettings(harnessHome, '{"port": 4111}');
  expect(await workerPort(env('4222'), userHome)).toBe(4222);
});

test('without the variable the port is read from <HARNESS_HOME>/settings.json (AC3)', async () => {
  writeSettings(harnessHome, '{"port": 4111}');
  writeSettings(path.join(userHome, '.harness'), '{"port": 4333}');
  expect(await workerPort(env(), userHome)).toBe(4111);
});

test('HARNESS_HOME defaults to .harness in the person\'s home folder (AC3)', async () => {
  writeSettings(path.join(userHome, '.harness'), '{"port": 4333}');
  expect(await workerPort({}, userHome)).toBe(4333);
});

test('with no settings file, or none that names a port, the port is 4000 (AC3)', async () => {
  expect(await workerPort(env(), userHome)).toBe(4000);
  writeSettings(harnessHome, '{"slots": 5}');
  expect(await workerPort(env(), userHome)).toBe(4000);
});

test('a settings file that cannot be read is an error that names it (AC3)', async () => {
  writeSettings(harnessHome, 'not json');
  const file = path.join(harnessHome, 'settings.json');
  await expect(workerPort(env(), userHome)).rejects.toThrow(`cannot read the worker's port from ${file}`);
});

test('a value that is not a port is an error, from the variable or the settings file (AC3)', async () => {
  for (const given of ['abc', '0', '70000', '40.5']) {
    await expect(workerPort(env(given), userHome), given).rejects.toThrow(`${given} is not a worker port`);
  }
  writeSettings(harnessHome, '{"port": 70000}');
  await expect(workerPort(env(), userHome)).rejects.toThrow('70000 is not a worker port');
});
