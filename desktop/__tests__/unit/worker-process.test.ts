// @vitest-environment node
// How the app starts and stops its worker. The child is a stand-in that only records what is asked of it,
// so no process is started or ended here (the one real program is a stand-in login shell).
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { SpawnOptions } from 'node:child_process';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { createWorkerProcess, type SpawnWorker, type WorkerProcessOptions } from '../../lib/main/worker-process.js';

class FakeChild extends EventEmitter {
  // Above any real process id, so even a stray process.kill(pid) finds nothing.
  readonly pid = 2_147_483_646;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly kills: (NodeJS.Signals | undefined)[] = [];
  kill(signal?: NodeJS.Signals): boolean {
    this.kills.push(signal);
    return true;
  }
  started(): void {
    this.stdout.write('worker listening on http://127.0.0.1:4123\n');
  }
  exit(code: number): void {
    this.exitCode = code;
    this.emit('exit', code, null);
    this.stdout.end();
    this.stderr.end();
    this.emit('close', code, null);
  }
}

interface Spawned { readonly command: string; readonly args: readonly string[]; readonly options: SpawnOptions; readonly child: FakeChild }

let folder: string;
beforeAll(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-process-'));
  fs.writeFileSync(path.join(folder, 'main.js'), '');
});
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));
afterEach(() => vi.useRealTimers());

function subject(more: Partial<WorkerProcessOptions> = {}) {
  const spawned: Spawned[] = [];
  const spawn: SpawnWorker = (command, args, options) => {
    const child = new FakeChild();
    spawned.push({ command, args, options, child });
    return child;
  };
  const worker = createWorkerProcess({
    spawn,
    execPath: '/opt/sample/Harness',
    mainFile: path.join(folder, 'main.js'),
    baseEnv: { PATH: '/usr/bin:/bin', HARNESS_HOME: '/home/sample/.harness' },
    platform: 'linux',
    fromTerminal: true,
    ...more,
  });
  return { worker, spawned };
}

// Lets real input and output happen, without moving the faked clock, until the condition holds or 2 s pass.
async function settle(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!condition() && Date.now() < deadline) await new Promise((done) => setImmediate(done));
}

async function startedWorker() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const { worker, spawned } = subject();
  worker.start();
  await settle(() => spawned.length > 0);
  expect(spawned, 'the worker was started').toHaveLength(1);
  const { child } = spawned[0]!;
  child.started();
  await vi.advanceTimersByTimeAsync(0);
  return { worker, child };
}

test('closing closes its standard input, and a worker that ends in time is never ended by force (AC2)', async () => {
  const { worker, child } = await startedWorker();
  expect(child.stdin.writableEnded, 'its input is open while the app runs').toBe(false);
  let done = false;
  const stopped = worker.stop().then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(0);
  expect(child.stdin.writableEnded, 'its input is closed').toBe(true);

  await vi.advanceTimersByTimeAsync(14_999);
  expect(done, 'still waiting for it').toBe(false);
  child.exit(0);
  await vi.advanceTimersByTimeAsync(0);
  await stopped;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(child.kills).toEqual([]);
});

test('a worker that does not end is ended by force once, at 15 s (AC2)', async () => {
  const { worker, child } = await startedWorker();
  const stopped = worker.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(child.stdin.writableEnded, 'its input is closed first').toBe(true);

  // The 15 seconds themselves are the criterion.
  await vi.advanceTimersByTimeAsync(14_999);
  expect(child.kills).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(child.kills).toEqual(['SIGKILL']);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(child.kills, 'only once').toEqual(['SIGKILL']);
  child.exit(1);
  await stopped;
});

// The stand-in shell is an sh script, which Windows cannot run.
test.skipIf(process.platform === 'win32')(
  "the worker is started as plain Node with the terminal's PATH, with an argument list and no shell (AC8)", async () => {
    const shell = path.join(folder, 'shell');
    fs.writeFileSync(shell,
      '#!/bin/sh\nPATH=/opt/stand-in/bin:/usr/bin:/bin; export PATH\nfor command; do :; done\nexec /bin/sh -c "$command"\n',
      { mode: 0o755 });
    const { worker, spawned } = subject({
      platform: 'darwin',
      fromTerminal: false,
      baseEnv: { PATH: '/usr/bin:/bin', SHELL: shell, HARNESS_HOME: '/home/sample/.harness' },
    });
    worker.start();
    await vi.waitFor(() => expect(spawned).toHaveLength(1), { timeout: 5_000 });
    const [{ command, args, options, child }] = spawned as [Spawned];
    expect(command).toBe('/opt/sample/Harness');
    expect(args).toEqual([path.join(folder, 'main.js')]);
    expect(options.shell ?? false).toBe(false);
    expect(options.env).toMatchObject({
      PATH: '/opt/stand-in/bin:/usr/bin:/bin',
      HARNESS_HOME: '/home/sample/.harness',
      ELECTRON_RUN_AS_NODE: '1',
      HARNESS_STOP_ON_STDIN_END: '1',
    });
    child.started();
    const stopped = worker.stop();
    child.exit(0);
    await stopped;
  });

test('it is started on the port it is given, 0 for a free one (AC9)', async () => {
  for (const port of [0, 4555]) {
    const { worker, spawned } = subject({
      baseEnv: { PATH: '/usr/bin:/bin', HARNESS_HOME: '/home/sample/.harness', HARNESS_WORKER_PORT: '4000' },
    });
    let started: { port: number; pid: number } | undefined;
    void worker.listening.then((value) => { started = value; });
    worker.start(port);
    await settle(() => spawned.length > 0);
    expect(spawned, 'the worker was started').toHaveLength(1);
    const { options, child } = spawned[0]!;
    expect(options.env?.['HARNESS_WORKER_PORT']).toBe(String(port));
    child.started();
    await settle(() => started !== undefined);
    expect(started, 'the port on its start line').toEqual({ port: 4123, pid: 2_147_483_646 });
    const stopped = worker.stop();
    child.exit(0);
    await stopped;
  }
});

test('the last error line is the message, not a line of the stack (AC4)', async () => {
  // What Node prints for an error nobody catches, and one very long line.
  const crash = [
    'file:///opt/sample/worker/dist/lib/main.js:12',
    "    throw new Error('the disk is full');",
    '    ^',
    '',
    'Error: the disk is full',
    '    at listen (file:///opt/sample/worker/dist/lib/main.js:12:11)',
    '    at file:///opt/sample/worker/dist/lib/main.js:20:1',
    '    at ModuleJob.run (node:internal/modules/esm/module_job:262:25)',
    '',
    'Node.js v24.15.0',
    '',
  ].join('\n');
  const cases: [string, string][] = [
    [crash, 'Error: the disk is full'],
    [`an earlier line\n${'x'.repeat(400)}\n`, 'x'.repeat(300)],
  ];
  for (const [printed, expected] of cases) {
    const { worker, spawned } = subject();
    const ends: unknown[] = [];
    void worker.ended.then((value) => { ends.push(value); });
    worker.start(0);
    await settle(() => spawned.length > 0);
    expect(spawned, 'the worker was started').toHaveLength(1);
    const { child } = spawned[0]!;
    child.stderr.write(printed);
    await settle(() => child.stderr.readableLength === 0);
    child.exit(1);
    await settle(() => ends.length > 0);
    expect(ends, 'its end is reported once').toEqual([{ code: 1, lastError: expected }]);
  }
});

// The stand-in shell is an sh script, which Windows cannot run.
test.skipIf(process.platform === 'win32')('closing while PATH is still being read starts no worker (AC2)', async () => {
  const asked = path.join(folder, 'asked');
  const release = path.join(folder, 'release');
  const shell = path.join(folder, 'held-shell');
  // It answers only once the test lets it, so closing is certain to come during the look-up.
  fs.writeFileSync(shell,
    `#!/bin/sh\n: > '${asked}'\nwhile [ ! -f '${release}' ]; do sleep 0.05; done\n`
    + 'for command; do :; done\nexec /bin/sh -c "$command"\n',
    { mode: 0o755 });
  const { worker, spawned } = subject({
    platform: 'darwin',
    fromTerminal: false,
    baseEnv: { PATH: '/usr/bin:/bin', SHELL: shell, HARNESS_HOME: '/home/sample/.harness' },
  });
  worker.start(0);
  await vi.waitFor(() => expect(fs.existsSync(asked), 'the look-up is under way').toBe(true), { timeout: 4_000 });
  let closed = false;
  const stopped = worker.stop().then(() => { closed = true; });
  fs.writeFileSync(release, '');
  // A worker started here would never end by itself, so what is waited for is either of the two.
  await vi.waitFor(() => expect(closed || spawned.length > 0).toBe(true), { timeout: 4_000 });
  expect(spawned, 'no worker was started').toEqual([]);
  await stopped;
  expect(await worker.ended).toEqual({ code: null });
});
