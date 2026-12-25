// lib/spawn.ts on its own, on every platform: what it starts, how it ends a tree and what it reads of a process.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { claudeAdapter } from '../lib/agents/claude.js';
import type { AgentEvent } from '../lib/agents/events.js';
import { commandLineOf, endTree, startOf, startProcess } from '../lib/spawn.js';
import { cleanup, pathWithoutClaude, tempDir } from './helpers.js';
import { waitFor } from './sse.js';
import { isAlive, killQuietly, makeStub } from './stub.js';

// A program that starts one child, prints that child's process id and stays.
const PARENT = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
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

test('endTree signals nothing for process 1 or lower', async () => {
  // Mocked, so that a broken guard reaches no real process.
  const kill = mock.method(process, 'kill', () => true);
  try {
    for (const pid of [1, 0, -1]) assert.equal(await endTree(pid), null);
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
    /taskkill\.exe$/.test(program) ? spawn(process.execPath, ['-e', 'process.exit(1)'], options) : spawn(program, args, options)) as typeof spawn;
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
    const failed: unknown = await withDeadKill(() => endTree(child.pid as number));
    assert.equal(typeof failed, 'string', 'the failure is reported');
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
