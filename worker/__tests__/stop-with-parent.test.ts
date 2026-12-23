// The worker the desktop app starts must not outlive it: it stops when its standard input closes, but
// only when asked to, so a worker started in a terminal (or with its input closed) lives on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cleanup, request, tempDir, tempGitProject, tempHome, workerDir } from './helpers.js';

const START_TIMEOUT_MS = 15000;

interface Started {
  readonly child: ChildProcessWithoutNullStreams;
  readonly port: number;
  readonly home: string;
  readonly exited: Promise<number | null>;
}

// helpers.ts gives its workers no standard input, so this file starts its own.
function start(asked: string | null, home = tempHome(), extra: NodeJS.ProcessEnv = {}): Promise<Started> {
  const env: NodeJS.ProcessEnv = { ...process.env, HARNESS_HOME: home, HARNESS_WORKER_PORT: '0', ...extra };
  if (asked === null) delete env['HARNESS_STOP_ON_STDIN_END'];
  else env['HARNESS_STOP_ON_STDIN_END'] = asked;
  const child = spawn(process.execPath, [path.join(workerDir, 'dist', 'lib', 'main.js')], { env, stdio: 'pipe' });
  const exited = new Promise<number | null>((done) => child.once('exit', (code) => done(code)));
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`no start line: ${output}`)); }, START_TIMEOUT_MS);
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const line = /worker listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (line) {
        clearTimeout(timer);
        resolve({ child, port: Number(line[1]), home, exited });
      }
    });
  });
}

const running = (worker: Started) => worker.child.exitCode === null && worker.child.signalCode === null;
const health = (worker: Started) => request(worker.port, 'GET', '/api/health').then((r) => r.status, () => 0);

test('stops when its standard input closes, only when asked to (AC5)', async () => {
  const workers: Started[] = [];
  try {
    for (const asked of [null, '0', '1']) workers.push(await start(asked));
    const [unasked, zero, asked] = workers as [Started, Started, Started];
    for (const worker of workers) assert.equal(await health(worker), 200, 'every worker answers before');

    for (const worker of workers) worker.child.stdin.end();

    const code = await Promise.race([asked.exited, sleep(5000, 'still running' as const, { ref: false })]);
    assert.equal(code, 0, 'the worker that was asked to ends by itself when its input closes');
    assert.equal(await health(asked), 0, 'and nothing answers on its port');

    // A worker that must stay gives no event to wait for, so it gets a moment in which it could have gone.
    await sleep(500);
    for (const [name, worker] of [['not asked', unasked], ['set to 0', zero]] as const) {
      assert.equal(running(worker), true, `${name}: still running`);
      assert.equal(await health(worker), 200, `${name}: still answers`);
    }
  } finally {
    for (const worker of workers) {
      if (running(worker)) worker.child.kill();
      await worker.exited;
      cleanup(path.dirname(worker.home));
    }
  }
});

async function end(worker: Started | undefined): Promise<void> {
  if (worker === undefined) return;
  if (running(worker)) worker.child.kill();
  await worker.exited;
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, what);
    await sleep(20);
  }
}

// The stand-in git is an sh script, which Windows cannot run as git.
test('what the worker runs does not inherit the two variables the app set for it (AC5)', { skip: process.platform === 'win32' }, async () => {
  const project = tempGitProject();
  // The detail of a Feature that names its branches is what makes the worker run git.
  fs.writeFileSync(path.join(project, 'tasks', 'features', 'f1', 'feature-state.md'),
    'status: planned\nbase: main\nfeature-branch: feature/f1\n');
  const bin = tempDir('worker-bin-');
  const seen = path.join(bin, 'seen-env');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nenv > '${seen}.part' && mv '${seen}.part' '${seen}'\nexit 1\n`, { mode: 0o755 });
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ projects: [{ id: 'proj', path: project }] }));
  let worker: Started | undefined;
  try {
    worker = await start('1', home, {
      ELECTRON_RUN_AS_NODE: '1',
      PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}`,
    });
    await request(worker.port, 'GET', '/api/features/proj/f1');
    await until(() => fs.existsSync(seen), 'the worker ran the stand-in git');
    const names = fs.readFileSync(seen, 'utf8').split('\n').map((line) => line.split('=')[0]);
    assert.ok(names.includes('HARNESS_HOME'), 'companion: the record holds what git was given');
    assert.deepEqual(
      names.filter((name) => name === 'HARNESS_STOP_ON_STDIN_END' || name === 'ELECTRON_RUN_AS_NODE'), [],
      'neither variable reaches a program the worker runs');
  } finally {
    await end(worker);
    cleanup(path.dirname(home), path.dirname(project), bin);
  }
});

// Loaded into the worker before it starts: notes each time its server is closed (which is what stopping
// does), and holds the close back a moment so that every other request to stop arrives while it is stopping.
const COUNT_CLOSES = `
const fs = require('node:fs');
const http = require('node:http');
const close = http.Server.prototype.close;
http.Server.prototype.close = function (done) {
  fs.appendFileSync(process.env.CLOSES_FILE, 'close\\n');
  return close.call(this, (error) => setTimeout(() => done && done(error), 500));
};
`;

// Windows has no SIGTERM to send: child.kill() there ends the process outright.
test('stop runs once, however often and however it is asked (AC5)', { skip: process.platform === 'win32' }, async () => {
  const folder = tempDir('worker-closes-');
  const spy = path.join(folder, 'count-closes.cjs');
  const closes = path.join(folder, 'closes');
  fs.writeFileSync(spy, COUNT_CLOSES);
  let worker: Started | undefined;
  try {
    worker = await start('1', tempHome(), { NODE_OPTIONS: `--require "${spy}"`, CLOSES_FILE: closes });
    let errors = '';
    worker.child.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString(); });

    // Its input ends and the signals arrive together.
    worker.child.stdin.end();
    worker.child.kill('SIGTERM');
    worker.child.kill('SIGINT');

    const code = await Promise.race([worker.exited, sleep(5000, 'still running' as const, { ref: false })]);
    assert.equal(code, 0, 'it ends by itself');
    assert.equal(fs.readFileSync(closes, 'utf8'), 'close\n', 'stopping ran once');
    assert.equal(errors, '', 'no error output');
  } finally {
    await end(worker);
    cleanup(folder, ...(worker === undefined ? [] : [path.dirname(worker.home)]));
  }
});

// Loaded into the worker before it starts: holds the whole process still right after it has written its
// start line, so whatever the line's reader sends arrives before the worker runs another statement.
const HOLD_AT_START_LINE = `
const fs = require('node:fs');
const write = process.stdout.write;
process.stdout.write = function (chunk, ...rest) {
  const wrote = write.call(this, chunk, ...rest);
  if (String(chunk).includes('worker listening on')) {
    const still = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(process.env.RELEASE_FILE) && Date.now() < deadline) Atomics.wait(still, 0, 0, 10);
    if (!fs.existsSync(process.env.RELEASE_FILE)) fs.writeFileSync(process.env.GAVE_UP_FILE, 'gave up');
  }
  return wrote;
};
`;

// Windows has no SIGTERM to send: child.kill() there ends the process outright.
test('a stop sent as soon as the start line is read is not lost (AC5)', { skip: process.platform === 'win32' }, async () => {
  const folder = tempDir('worker-hold-');
  const hold = path.join(folder, 'hold-at-start-line.cjs');
  const release = path.join(folder, 'release');
  const gaveUp = path.join(folder, 'gave-up');
  fs.writeFileSync(hold, HOLD_AT_START_LINE);
  let worker: Started | undefined;
  try {
    worker = await start('1', tempHome(), {
      NODE_OPTIONS: `--require "${hold}"`, RELEASE_FILE: release, GAVE_UP_FILE: gaveUp,
    });
    worker.child.kill('SIGTERM');
    fs.writeFileSync(release, '');

    const code = await Promise.race([worker.exited, sleep(5000, 'still running' as const, { ref: false })]);
    assert.equal(fs.existsSync(gaveUp), false, 'the line was read while the worker was held still');
    assert.equal(code, 0, 'it stops by itself, not by the signal');
  } finally {
    await end(worker);
    cleanup(folder, ...(worker === undefined ? [] : [path.dirname(worker.home)]));
  }
});
