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
import {
  createWorkerProcess, type SpawnWorker, type WorkerEnd, type WorkerProcessOptions,
} from '../../lib/main/worker-process.js';
import { createWorkerKeeper, type KeeperState } from '../../lib/main/worker-keeper.js';
import { FalseClock, sleepSignals } from './support/false-clock.js';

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
    this.end(code, null);
  }
  end(code: number | null, signal: NodeJS.Signals | null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
    this.stdout.end();
    this.stderr.end();
    this.emit('close', code, signal);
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
    [`an earlier line\nharness-worker: ended by this error:\n${'x'.repeat(400)}\n`, 'x'.repeat(300)],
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
    expect(ends, 'its end is reported once').toHaveLength(1);
    expect(ends[0]).toMatchObject({ code: 1, lastError: expected });
  }
});

// A worker that was started, printed this on standard error, and then ended this way.
async function endOfWorker(printed: string, code: number | null, signal: NodeJS.Signals | null): Promise<WorkerEnd> {
  const { worker, spawned } = subject();
  let end: WorkerEnd | undefined;
  void worker.ended.then((value) => { end = value; });
  worker.start(0);
  await settle(() => spawned.length > 0);
  expect(spawned, 'the worker was started').toHaveLength(1);
  const { child } = spawned[0]!;
  child.stderr.write(printed);
  await settle(() => child.stderr.readableLength === 0);
  child.end(code, signal);
  await settle(() => end !== undefined);
  expect(end, 'its end is reported').toBeDefined();
  return end!;
}

test('the whole error that ended the worker is reported, and nothing it printed before (AC1)', async () => {
  const printed = [
    'an earlier line that is part of no error',
    'harness-worker: ended by this error:',
    'Error: the disk is full',
    '    at listen (file:///opt/sample/worker/dist/lib/main.js:12:11)',
    'Caused by: Error: the volume is gone',
    '    at mount (file:///opt/sample/worker/dist/lib/disk.js:3:9)',
    '',
  ].join('\n');
  const end = await endOfWorker(printed, 1, null);
  for (const part of [
    'Error: the disk is full', 'at listen (file:///opt/sample/worker/dist/lib/main.js:12:11)',
    'Caused by: Error: the volume is gone', 'at mount (file:///opt/sample/worker/dist/lib/disk.js:3:9)',
  ]) expect(end.error ?? '', part).toContain(part);
  expect(end.error).not.toContain('an earlier line');
  expect(end.lastError, "the screen's line stays the message").toBe('Error: the disk is full');
});

test("a death with no error of its own is reported with its signal and Node's FATAL ERROR line (AC1)", async () => {
  const fatal = 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory';
  const printed = `<--- Last few GCs --->\n[123:0x1] 100 ms: Mark-Compact 2000.0 MB\n\n${fatal}\n`;
  const end = await endOfWorker(printed, null, 'SIGABRT');
  expect(end).toMatchObject({ code: null, signal: 'SIGABRT' });
  expect(end.error ?? '').toContain(fatal);
  expect(end.error).not.toContain('Mark-Compact');
});

test('an end by force is reported as one, and an end by itself is not (AC1)', async () => {
  for (const forced of [false, true]) {
    const { worker, child } = await startedWorker();
    let end: WorkerEnd | undefined;
    void worker.ended.then((value) => { end = value; });
    const stopped = worker.stop();
    // The 15 seconds themselves are the criterion.
    await vi.advanceTimersByTimeAsync(forced ? 15_000 : 1_000);
    expect(child.kills, 'whether it was ended by force').toEqual(forced ? ['SIGKILL'] : []);
    child.exit(forced ? 1 : 0);
    await stopped;
    expect(end?.forced ?? false, `ended by force: ${forced}`).toBe(forced);
    vi.useRealTimers();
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

// What console.error prints for an error the worker handled and went on after.
const HANDLED = [
  'Error: no plan for zqtitleplanted',
  'and git said zqtitleplanted',
  '    at readPlan (file:///opt/sample/worker/dist/lib/detail.js:12:11)',
  '    at async route (file:///opt/sample/worker/dist/lib/server.js:90:5) {',
  "  stdout: 'zqtitleplanted'",
  '}',
  '',
].join('\n');

test('a worker that is killed is not said to have ended by an error it handled earlier (AC1, AC3)', async () => {
  // Killed by a signal, and as Windows reports it.
  for (const [code, signal] of [[null, 'SIGKILL'], [1, null]] as const) {
    const end = await endOfWorker(HANDLED, code, signal);
    expect(end.error, `${signal}: no error of its own`).toBeUndefined();
    expect(JSON.stringify(end), `${signal}: the title is nowhere`).not.toContain('zqtitleplanted');
  }
  const after = await endOfWorker(`${HANDLED}harness-worker: ended by this error:\nport 4555 is taken\n`, 1, null);
  expect(after.lastError, 'the error printed after it is the line').toBe('port 4555 is taken');
});

test('what follows the marker line of the worker is the error, whatever it printed before (AC1)', async () => {
  const printed = `${HANDLED}harness-worker: ended by this error:\nthe volume is gone\nand more of the message\n`;
  const end = await endOfWorker(printed, 1, null);
  expect(end.error).toBe('the volume is gone\nand more of the message');
  expect(end.lastError).toBe('the volume is gone');
});

test('an error longer than 256 KB keeps its first part (AC1)', async () => {
  const printed = `an earlier line\nharness-worker: ended by this error:\nError: begin-of-it\n${
    '    at frame (file:///opt/sample/main.js:1:1)\n'.repeat(8_000)}`;
  expect(printed.length, 'companion: it is that long').toBeGreaterThan(256 * 1024);
  const end = await endOfWorker(printed, 1, null);
  expect(end.lastError).toBe('Error: begin-of-it');
  expect(end.error ?? '').toContain('at frame (file:///opt/sample/main.js:1:1)');
  expect((end.error ?? '').length, 'bounded').toBeLessThanOrEqual(256 * 1024);
  expect(end.error).not.toContain('an earlier line');
});

// The keeper on the real worker process. Each start's child is the test's own, and prints what the test says.
function keptWorker() {
  const clock = new FalseClock();
  const children: FakeChild[] = [];
  const states: KeeperState[] = [];
  const records: { event: string; facts: unknown; error: string | undefined }[] = [];
  const keeper = createWorkerKeeper({
    port: async () => 4000,
    built: () => true,
    probe: async (port) => (port === 4123 && children.at(-1)?.exitCode === null
      && children.at(-1)?.signalCode === null ? 'usable' : 'none'),
    createProcess: () => createWorkerProcess({
      spawn: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      execPath: '/opt/sample/Harness',
      mainFile: path.join(folder, 'main.js'),
      baseEnv: { PATH: '/usr/bin:/bin', HARNESS_HOME: '/home/sample/.harness' },
      platform: 'linux',
      fromTerminal: true,
    }),
    clock,
    sleep: sleepSignals().signals,
    changed: (state) => states.push(state),
    record: (event, facts, error) => { records.push({ event, facts, error }); },
  });
  const reason = () => { const last = states.at(-1); return last && last.state !== 'ready' ? last.reason : undefined; };
  // The next child, which prints this on standard error and ends; before that it answers, when told to.
  const dies = async (number: number, answers: boolean, printed: string, signal: NodeJS.Signals | null) => {
    expect(await clock.runUntil(() => children.length === number, 120_000), `start ${number}`).toBe(true);
    const child = children[number - 1]!;
    if (answers) {
      child.started();
      expect(await clock.runUntil(() => states.at(-1)?.state === 'ready', 10_000), `start ${number} connects`).toBe(true);
    }
    child.stderr.write(printed);
    await settle(() => child.stderr.readableLength === 0);
    const before = records.length;
    child.end(signal ? null : 1, signal);
    expect(await clock.runUntil(() => records.slice(before).some((r) => r.event === 'worker-restarting'), 1_000),
      `end ${number} is seen`).toBe(true);
  };
  keeper.start();
  return { keeper, states, records, reason, dies };
}

const WARNING = 'events: sample/f1: Command failed: git log zqtitleplanted\n';

test('a warning the worker handled, then a kill, is in no log record and no screen line (AC3)', async () => {
  // Killed after it answered, up to keeps-stopping, and killed before the first answer.
  for (const [answers, last] of [[true, 'keeps-stopping'], [false, 'start-failed']] as const) {
    const w = keptWorker();
    for (let number = 1; number <= 4; number += 1) await w.dies(number, answers, WARNING, 'SIGKILL');
    expect(w.reason(), 'companion: the screen got that far').toBe(last);
    expect(w.records.filter((r) => r.event === 'worker-crashed'), `${last}: companion, the ends are logged`).toHaveLength(4);
    expect(JSON.stringify(w.records), `${last}: the log`).not.toContain('zqtitleplanted');
    expect(JSON.stringify(w.states), `${last}: what the page gets`).not.toContain('zqtitleplanted');
    await w.keeper.stop();
  }
});

test('a taken port gives its text to the log and to the screen (AC5)', async () => {
  const taken = 'port 4000 is taken: change "port" in /home/sample/.harness/settings.json or set HARNESS_WORKER_PORT';
  const w = keptWorker();
  await w.dies(1, false, `${WARNING}harness-worker: ended by this error:\n${taken}\n`, null);
  expect(w.records.find((r) => r.event === 'worker-crashed')?.error).toBe(taken);
  expect(w.states.at(-1)).toEqual({ state: 'starting', reason: 'start-failed', error: taken });
  await w.keeper.stop();
});

// What Node prints when it will not start at all: no marker, no error head, only its own path before the reason.
test('a start that Node itself refuses gives its line to the log and to the screen (AC1, AC5)', async () => {
  const refused = '/opt/sample/Harness: --no-such-flag is not allowed in NODE_OPTIONS';
  const w = keptWorker();
  await w.dies(1, false, `${refused}\n`, null);
  expect(w.records.find((r) => r.event === 'worker-crashed')?.error).toBe(refused);
  expect(w.states.at(-1)).toEqual({ state: 'starting', reason: 'start-failed', error: refused });
  await w.keeper.stop();
});

test('the line that begins with the path of the program is taken alone, and only when nothing better is there (AC1, AC3)', async () => {
  const execPath = 'C:\\Program Files\\Harness (x64)\\Harness.exe';
  const refused = `${execPath}: --no-such-flag is not allowed in NODE_OPTIONS`;
  const endWith = async (printed: string) => {
    const { worker, spawned } = subject({ execPath, platform: 'win32' });
    worker.start();
    await settle(() => spawned.length > 0);
    const { child } = spawned[0]!;
    child.stderr.write(printed);
    child.exit(9);
    return worker.ended;
  };
  const alone = await endWith(`${HANDLED.replaceAll('\n', '\r\n')}${refused}\r\n`);
  expect(alone.error, 'that line and nothing printed before it').toBe(refused);
  expect(alone.lastError).toBe(refused);
  // For a value it cannot read, Electron names the option that was set, and then two of its own.
  const badOption = `${execPath}: bad option: --max-old-space-size=x`;
  const several = await endWith(['Error: illegal value for flag --max-old-space-size=x of type size_t', 'Try --help for options',
    badOption, `${execPath}: bad option: --harmony-import-attributes`, `${execPath}: bad option: --js-source-phase-imports`,
    ''].join('\r\n'));
  expect(several.error, 'the option that was set').toBe(badOption);
  expect(several.lastError).toBe(badOption);
  expect((await endWith(`${refused}\r\nharness-worker: ended by this error:\r\nthe volume is gone\r\n`)).error)
    .toBe('the volume is gone');
  expect((await endWith(`${refused}\r\nFATAL ERROR: out of memory\r\n`)).error).toBe('FATAL ERROR: out of memory');
  expect((await endWith(`${refused}\r\nError: a better one\r\n    at x (a.js:1:1)\r\n\r\nNode.js v22.0.0\r\n`)).lastError)
    .toBe('Error: a better one');
  expect((await endWith(`git said ${execPath}: zqtitleplanted\r\n`)).error, 'not at the start of the line').toBeUndefined();
});
