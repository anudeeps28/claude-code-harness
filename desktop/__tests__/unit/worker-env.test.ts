// @vitest-environment node
// The environment of the worker the app starts. The login shells are stand-in scripts; every case starts
// from the short PATH a Mac app opened from Finder gets.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startedFromTerminal, workerEnv } from '../../lib/main/worker-env.js';

const FINDER_PATH = '/usr/bin:/bin';
const SHELL_PATH = '/opt/stand-in/bin:/usr/bin:/bin';

let folder: string;
beforeAll(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-shell-')); });
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

function shell(name: string, script: string): string {
  const file = path.join(folder, name);
  fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return file;
}

// The stand-in shells are sh scripts, which Windows cannot run.
test.skipIf(process.platform === 'win32')('PATH comes from the login shell on a Mac opened from Finder (AC8)', async () => {
  // Like a real one: the profile greets, sets PATH, and then the command it was given runs.
  const good = shell('good', [
    'echo "welcome back"',
    `PATH=${SHELL_PATH}; export PATH`,
    'for command; do :; done',
    'exec /bin/sh -c "$command"',
  ].join('\n'));
  const slow = shell('slow', 'exec sleep 30');
  const failing = shell('failing', 'echo broken profile >&2\nexit 1');

  // The short limit is only for the shell that is meant to be too slow.
  const ask = async (
    label: string, loginShell: string, platform: NodeJS.Platform, fromTerminal: boolean, shellTimeoutMs = 20_000,
  ) => {
    const base = Object.freeze({ PATH: FINDER_PATH, SHELL: loginShell, HARNESS_HOME: '/home/sample/.harness' });
    const before = Date.now();
    const env = await workerEnv(base, { platform, fromTerminal, shellTimeoutMs });
    console.log(`${label}: PATH=${env['PATH']} after ${Date.now() - before} ms`);
    expect(env['HARNESS_HOME'], `${label}: other variables are kept`).toBe('/home/sample/.harness');
    return { path: env['PATH'], took: Date.now() - before };
  };

  expect((await ask('opened from Finder', good, 'darwin', false)).path).toBe(SHELL_PATH);
  const slowly = await ask('a slow shell', slow, 'darwin', false, 1_000);
  expect(slowly.path).toBe(FINDER_PATH);
  expect(slowly.took, 'a slow shell is not waited for').toBeLessThan(5_000);
  expect((await ask('a failing shell', failing, 'darwin', false)).path).toBe(FINDER_PATH);
  expect((await ask('started from a terminal', good, 'darwin', true)).path).toBe(FINDER_PATH);
  expect((await ask('Linux', good, 'linux', false)).path).toBe(FINDER_PATH);
  expect((await ask('Windows', good, 'win32', false)).path).toBe(FINDER_PATH);
  // Shells are started one after another, each allowed 20 s on a loaded machine.
}, 30_000);

test('an app opened from Finder is told apart from one started in a terminal (AC8)', () => {
  // What launchd gives an app opened from Finder, and what a terminal adds.
  const finder = { PATH: FINDER_PATH, HOME: '/Users/sample', SHELL: '/bin/zsh', USER: 'sample' };
  const terminal = { ...finder, TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal', SHLVL: '2' };
  expect(startedFromTerminal(terminal), 'started in a terminal').toBe(true);
  expect(startedFromTerminal(finder), 'opened from Finder').toBe(false);
});

// A stand-in login shell that sets PATH and then runs the command it was given.
const ANSWERS = [`PATH=${SHELL_PATH}; export PATH`, 'for command; do :; done', 'exec /bin/sh -c "$command"'].join('\n');
const fromFinder = (loginShell: string) => Object.freeze({ PATH: FINDER_PATH, SHELL: loginShell });
const read = async (base: Readonly<Record<string, string>>) =>
  (await workerEnv(base, { platform: 'darwin', fromTerminal: false, shellTimeoutMs: 4_000 }))['PATH'];

test.skipIf(process.platform === 'win32')('a profile that leaves a background program does not lose the answer (AC8)', async () => {
  // The program keeps the shell's output open for longer than the limit, and ends by itself.
  const leaves = shell('leaves', `sleep 8 &\n${ANSWERS}`);
  expect(await read(fromFinder(leaves))).toBe(SHELL_PATH);
}, 20_000);

test.skipIf(process.platform === 'win32')('a PATH with a letter split across two outputs is read whole (AC8)', async () => {
  // The pause makes the two bytes of the letter arrive apart.
  const split = shell('split', [
    'echo __HARNESS_ENV__', "printf 'PATH=/opt/caf\\303'", 'sleep 0.5', "printf '\\251/bin\\n'",
  ].join('\n'));
  expect(await read(fromFinder(split))).toBe('/opt/caf\u00e9/bin');
}, 20_000);

test.skipIf(process.platform === 'win32')('PATH is looked up once per app run, and again only after a failure (AC8)', async () => {
  const count = path.join(folder, 'count');
  const counted = shell('counted', `echo x >> '${count}'\n${ANSWERS}`);
  const runs = () => fs.readFileSync(count, 'utf8').split('\n').filter(Boolean).length;
  // The app hands the same environment to every start.
  const base = fromFinder(counted);
  expect(await read(base)).toBe(SHELL_PATH);
  expect(await read(base)).toBe(SHELL_PATH);
  expect(runs(), 'the shell ran once').toBe(1);

  const later = fromFinder(path.join(folder, 'later'));
  expect(await read(later), 'no such shell yet').toBe(FINDER_PATH);
  shell('later', ANSWERS);
  expect(await read(later), 'tried again').toBe(SHELL_PATH);
});

test.skipIf(process.platform === 'win32')('a look-up that cannot even start leaves PATH as it was, and is tried again (AC8)', async () => {
  // A NUL in the shell's name makes starting it throw at once. The same environment is handed to every
  // start, as the app does, so it is changed in place.
  const base = { PATH: FINDER_PATH, SHELL: 'no\0shell' };
  await expect(read(base), 'PATH unchanged, not a failure').resolves.toBe(FINDER_PATH);
  base.SHELL = shell('mended', ANSWERS);
  expect(await read(base), 'tried again').toBe(SHELL_PATH);
});
