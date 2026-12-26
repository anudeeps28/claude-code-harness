// lib/spawn.ts on its own, on every platform: what it starts, how it ends a tree and what it reads of a process.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { claudeAdapter } from '../lib/agents/claude.js';
import type { AgentEvent } from '../lib/agents/events.js';
import { bootId, commandLineOf, endTree, exitOf, groupInTable, runScript, startOf, startProcess, taskkill, titlesNow, trackTree } from '../lib/spawn.js';
import { killScript, readKilled } from '../lib/windows-kill.js';
import { cleanup, pathWithoutClaude, tempDir } from './helpers.js';
import { waitFor } from './sse.js';
import { isAlive, killQuietly, makeStub, noteStarted } from './stub.js';

// A program that starts one child, prints that child's process id and stays.
// On Windows a child that is not detached ends with its Node parent, so it would show nothing about what ended it.
const PARENT = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true, detached: process.platform === 'win32' });
console.log(c.pid); setTimeout(() => {}, 60000);`;

async function printedPid(child: ReturnType<typeof startProcess>): Promise<number> {
  let out = '';
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
  return waitFor(() => (out.includes('\n') ? Number(out) : undefined), 10000, 'the child pid is printed');
}

test('startProcess, commandLineOf and endTree: the program runs, is read, and ends with its child', async () => {
  const child = startProcess(process.execPath, ['-e', PARENT, 'marker-3f9c'], {});
  const pid = child.pid as number;
  let grandchild = 0;
  try {
    grandchild = await printedPid(child);
    for (const id of [pid, grandchild]) noteStarted(id, Date.now());
    const found = await commandLineOf(pid);
    assert.ok(found !== null && JSON.stringify(found).includes('marker-3f9c'), `the command line is read: ${JSON.stringify(found)}`);
    assert.ok(isAlive(pid) && isAlive(grandchild), 'both run before the end');
    await endTree(pid);
    await waitFor(() => (!isAlive(pid) && !isAlive(grandchild) ? true : undefined), 10000, 'both are gone');
  } finally {
    killQuietly(pid);
    if (grandchild > 0) killQuietly(grandchild);
  }
});

test('commandLineOf says a process that is not there is gone', async () => {
  const child = startProcess(process.execPath, ['-e', ''], {});
  await new Promise((resolve) => child.once('close', resolve));
  assert.deepEqual(await commandLineOf(child.pid as number), { state: 'gone' });
});

// In a container the worker itself can be process 1.
test('startOf reads the start time of process 1', { skip: process.platform === 'win32' ? 'Windows has no process 1' : false }, async () => {
  const found = await startOf(1);
  assert.equal(found.state, 'read', JSON.stringify(found));
});

test('bootId names this start of the computer the same each time; on Windows it is not known', async () => {
  const [first, second] = [await bootId(), await bootId()];
  if (process.platform === 'win32') assert.equal(first, undefined);
  else assert.match(String(first), /^[0-9a-f-]{36}$/i);
  assert.equal(second, first);
});

const NO_GROUPS = { skip: process.platform === 'win32' ? 'Windows has no process groups' : false };

test('groupInTable finds a group that this user may not signal, and none that the table does not show', NO_GROUPS, async () => {
  const child = startProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {});
  const pid = child.pid as number;
  const code = (name: string) => Object.assign(new Error(name), { code: name });
  const kill = mock.method(process, 'kill', () => {
    throw code('EPERM');
  });
  try {
    assert.equal(await groupInTable(pid), true, 'its leader is in the real table');
    const others = [{ pid: pid + 1, ppid: 1, pgid: pid + 1, started: 5 }];
    assert.equal(await groupInTable(pid, async () => others), false);
    assert.equal(await groupInTable(pid, async () => null), true, 'a table that cannot be read does not show that none is left');
    kill.mock.mockImplementation(() => {
      throw code('ESRCH');
    });
    assert.equal(await groupInTable(pid, async () => null), false, 'the system says that there is no such group');
  } finally {
    kill.mock.restore();
    child.kill('SIGKILL');
  }
});

const WINDOWS_ONLY = { skip: process.platform === 'win32' ? false : 'taskkill is on Windows only' };

test('taskkill ends the process that has both the id and the start, and says which ids it held', WINDOWS_ONLY, async () => {
  const child = startProcess(process.execPath, ['-e', PARENT], {});
  const pid = child.pid as number;
  let grandchild = 0;
  try {
    grandchild = await printedPid(child);
    for (const id of [pid, grandchild]) noteStarted(id, Date.now());
    const start = await startOf(pid);
    assert.ok(start.started !== undefined, JSON.stringify(start));
    // As if the id had been another process's when the table was read, a minute earlier.
    const other = await taskkill([{ pid, started: start.started - 60 * 10000000 }]);
    assert.deepEqual([other.held, isAlive(pid), isAlive(grandchild)], [[], true, true], other.stderr);
    assert.match(other.stderr, new RegExp(`process ${pid} is not held: .*another time`));
    assert.ok(other.table?.some((p) => p.pid === pid), 'and the whole table was read');

    // The child was not named: it is found in the table read while the id of its parent is kept.
    const own = await taskkill([{ pid, started: start.started }]);
    assert.deepEqual(own.held, [pid], own.stderr);
    assert.ok(own.table !== null, own.stderr);
    const left = own.table.find((p) => p.pid === grandchild);
    assert.deepEqual([left?.ppid, left?.name?.toLowerCase()], [pid, path.basename(process.execPath).toLowerCase()]);
    await waitFor(() => (isAlive(pid) ? undefined : true), 10000, 'the process is gone');
    assert.ok(isAlive(grandchild), 'and only that one');

    const none = await taskkill([{ pid, started: start.started }]);
    assert.deepEqual(none.held, []);
    assert.match(none.stderr, new RegExp(`process ${pid} is not held: \\S`), 'it says why, also for one that has gone');
  } finally {
    killQuietly(pid);
    if (grandchild > 0) killQuietly(grandchild);
  }
});

test('the name of a program arrives whole, with its spaces and accents, from both queries', WINDOWS_ONLY, async () => {
  const folder = tempDir('worker-names-');
  const program = path.join(folder, 'Café 1.exe');
  fs.copyFileSync(process.execPath, program);
  const child = startProcess(program, ['-e', 'setTimeout(() => {}, 60000)'], {});
  const ended = new Promise((resolve) => child.once('exit', resolve));
  const pid = child.pid as number;
  try {
    noteStarted(pid, Date.now());
    assert.ok((await titlesNow())?.has(`Café 1 (process ${pid})`), 'the query of the table');
    // No process has this id, so nothing is ended.
    const killed = await taskkill([{ pid: 2 ** 30, started: 10 }]);
    assert.equal(killed.table?.find((p) => p.pid === pid)?.name, 'Café 1.exe', `the kill script: ${killed.stderr}`);
  } finally {
    killQuietly(pid);
    await ended;
    cleanup(folder);
  }
});

test('a query that fails in the kill script prints only its message, never the script', WINDOWS_ONLY, async () => {
  // No process has this id, and there is no such class.
  const script = killScript([{ pid: 2 ** 30, started: 10 }], 'taskkill.exe').replaceAll('Win32_Process', 'Win32_NoSuchClass');
  const shell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const run = await runScript(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 60000 });
  assert.equal(run.code, 1, run.stderr);
  const lines = run.stderr.trim().split(/\r?\n/);
  assert.equal(lines.length, 2, `why the id is not held, then why the query failed: ${run.stderr}`);
  assert.doesNotMatch(run.stderr, /Get-CimInstance|foreach|\$want/, 'no part of the script');
  assert.equal(readKilled(run.stdout).table, null);
});

// The same, but it ends once its child is on. On Windows only a detached child outlives a Node parent.
const PASSING = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true, detached: process.platform === 'win32' });
c.unref(); console.log(c.pid);`;

test('what a program that has ended left behind is ended: on Windows it still names the ended one as its parent', async () => {
  const before = Date.now();
  const child = startProcess(process.execPath, ['-e', PASSING], {});
  const ended = new Promise((resolve) => child.once('exit', resolve));
  const tree = trackTree(child.pid as number, exitOf(child), before);
  let orphan = 0;
  try {
    orphan = await printedPid(child);
    noteStarted(orphan, Date.now());
    await ended;
    assert.ok(isAlive(orphan), 'companion: it outlives its parent');
    assert.deepEqual(await tree.end(), { why: null, leftOn: [] });
    await waitFor(() => (isAlive(orphan) ? undefined : true), 10000, 'the orphan is gone');
  } finally {
    if (orphan > 0) killQuietly(orphan);
  }
});

test('endTree signals nothing for process 1 or lower', async () => {
  // Mocked, so that a broken guard reaches no real process.
  const kill = mock.method(process, 'kill', () => true);
  try {
    for (const pid of [1, 0, -1]) assert.deepEqual(await endTree(pid), { why: null, leftOn: [] });
    assert.equal(kill.mock.callCount(), 0);
  } finally {
    kill.mock.restore();
  }
});

// Makes both ways of ending a tree do nothing: the group signal outside Windows, taskkill on Windows.
function withDeadKill<T>(work: () => Promise<T>): Promise<T> {
  const kill = process.kill.bind(process);
  const spawn = childProcess.spawn;
  process.kill = ((pid: number, signal?: string | number) => (pid < 0 && signal !== 0 ? true : kill(pid, signal))) as typeof process.kill;
  childProcess.spawn = ((program: string, args: string[], options: object) =>
    [program, ...args].some((part) => /taskkill\.exe/.test(part)) ? spawn(process.execPath, ['-e', 'process.exit(1)'], options) : spawn(program, args, options)) as typeof spawn;
  syncBuiltinESMExports();
  return work().finally(() => {
    process.kill = kill;
    childProcess.spawn = spawn;
    syncBuiltinESMExports();
  });
}

test('endTree says why when the tree could not be ended', async () => {
  const child = startProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {});
  try {
    const { why } = await withDeadKill(() => endTree(child.pid as number));
    assert.equal(typeof why, 'string', 'the failure is reported');
  } finally {
    killQuietly(child.pid as number);
  }
});

test('a run whose program cannot be killed does not hang end()', async () => {
  const stub = makeStub({ stayAlive: true });
  const cwd = tempDir('worker-spawn-');
  const events: AgentEvent[] = [];
  const env = { ...process.env, PATH: pathWithoutClaude() };
  const run = claudeAdapter({ claudePath: stub.path }).start({ cwd, sessionId: '11111111-2222-4333-8444-555555555555', resume: false, env }, (e) => events.push(e));
  try {
    await waitFor(() => stub.runs()[0], 10000, 'the stand-in runs');
    let settled = false;
    await withDeadKill(async () => {
      void run.end().then(() => (settled = true));
      await waitFor(() => (settled ? true : undefined), 20000, 'end() returns though the program lives');
    });
    assert.ok(isAlive(run.pid), 'companion: the program really was not ended');
  } finally {
    killQuietly(run.pid);
    stub.dispose();
    cleanup(cwd);
  }
});
