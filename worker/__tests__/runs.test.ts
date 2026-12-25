// The worker owns its runs: a stop or a crash leaves no process behind (AC11), and no test reaches a real claude (AC13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, defaultStub, pathWithoutClaude, request, spawnWorker, tempHome, workerDir } from './helpers.js';
import { allGone } from './control-helpers.js';
import { claimFeature, runEvents, runProject, saveFirstRun, standInLeftover, startRig } from './run-helpers.js';
import { requireHook } from './hooks.js';
import { DONE } from './step-helpers.js';
import type { Rig } from './run-helpers.js';
import { waitFor, writeProjectsFile } from './sse.js';
import { isAlive, killQuietly, makeStub } from './stub.js';
import type { StubRun } from './stub.js';

const HELD = { hold: true, stayAlive: true, grandchild: true } as const;

function tree(record: StubRun): readonly number[] {
  assert.ok(record.grandchildPid !== null, 'the stub started a grandchild');
  return [record.pid, record.grandchildPid];
}

const runsFile = (rig: Rig) => path.join(rig.home, 'runs.json');

test('AC11 stop ends the tree and shows the run as ended', async () => {
  const rig = await startRig({ stub: HELD });
  try {
    const { run, record } = await rig.started('proj', 'F1');
    const pids = tree(record);
    assert.ok(pids.every(isAlive), 'both are running before the stop');
    assert.ok(fs.existsSync(runsFile(rig)), 'the run is saved in runs.json');
    const saved = fs.readFileSync(runsFile(rig), 'utf8');
    for (const part of ['proj', 'F1', run, String(record.pid)]) assert.ok(saved.includes(part), `runs.json holds ${part}: ${saved}`);
    const { boot } = (JSON.parse(saved) as { runs: { boot?: string }[] }).runs[0] ?? {};
    if (process.platform === 'win32') assert.equal(boot, undefined, 'Windows does not name its starts');
    else assert.match(String(boot), /^[0-9a-f-]{36}$/i, 'the start of the computer is saved');

    const client = await rig.stream('proj', 'F1');
    try {
      await rig.worker.stop();
      await allGone(pids, 'after a normal stop');
      // Windows ends a process without letting it say anything, so only the processes can be checked there.
      if (process.platform !== 'win32') {
        await waitFor(() => (runEvents(client).some((e) => e.kind === 'ended' && e.run === run) ? true : undefined), 5000, 'the stream says the run ended');
      }
    } finally {
      client.close();
    }
  } finally {
    await rig.dispose();
  }
});

test('AC11 a crash leaves nothing behind: the next start ends the leftover only, spares a reused id, does not carry the run on', async () => {
  const project = runProject('proj', { F1: {}, F2: {} });
  const rig = await startRig({ stub: HELD, projects: { proj: project } });
  const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 60000);'], { stdio: 'ignore', detached: process.platform !== 'win32' });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    const first = (await rig.started('proj', 'F1')).record;
    const second = (await rig.started('proj', 'F2')).record;
    const leftover = tree(second);
    await rig.worker.crash();
    // Not on Windows: the run's program is not detached there (lib/spawn.ts), so Node ends it together with the worker.
    if (process.platform !== 'win32') assert.ok(leftover.every(isAlive), 'companion: the crash left the run behind');

    // F1's program is gone and its saved id now belongs to an unrelated process.
    for (const pid of tree(first)) killQuietly(pid);
    const saved = fs.readFileSync(runsFile(rig), 'utf8');
    const reused = saved.replace(new RegExp(`\\b${first.pid}\\b`, 'g'), String(bystander.pid));
    assert.notEqual(reused, saved, 'runs.json saved the process id');
    fs.writeFileSync(runsFile(rig), reused);

    next = await rig.again();
    await allGone(leftover, 'after the next start');
    // An absence: give a wrong kill or a restart time to happen.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal(bystander.exitCode ?? bystander.signalCode, null, 'a process without a saved session id is left alone');
    assert.equal(rig.stub.runs().length, 2, 'nothing was started again');
    assert.equal((await request(next.port, 'GET', '/api/health')).status, 200);
  } finally {
    await next?.stop();
    bystander.kill('SIGKILL');
    await rig.dispose();
  }
});

// A working stand-in that the lookup of `claude` on PATH would find, in a folder put first on this process's PATH.
function plantedClaude() {
  const stub = makeStub();
  if (process.platform === 'win32') fs.writeFileSync(path.join(stub.dir, 'claude.cmd'), `@node "%~dp0\\${path.basename(stub.path)}" %*\r\n`);
  else fs.writeFileSync(path.join(stub.dir, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${stub.path}" "$@"\n`, { mode: 0o755 });
  const before = process.env.PATH ?? '';
  process.env.PATH = `${stub.dir}${path.delimiter}${before}`;
  return { stub, restore: () => ((process.env.PATH = before), stub.dispose()) };
}

// With no claudePath the worker takes the claude on its own PATH, so it must find none there, not even a planted one.
test('AC13 a worker started by the helper finds no claude on its PATH', async () => {
  const planted = plantedClaude();
  const home = tempHome();
  const project = runProject('proj');
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  fs.writeFileSync(path.join(home, 'settings.json'), '{}');
  let worker: Awaited<ReturnType<typeof spawnWorker>> | undefined;
  try {
    worker = await spawnWorker({ home, env: { HOME: path.dirname(project), USERPROFILE: path.dirname(project) } });
    const reply = await request(worker.port, 'POST', '/api/features/proj/F1/start');
    assert.equal(reply.status, 409, `the worker can reach a claude on its PATH: ${reply.text}`);
    assert.match(reply.text, /claude was not found on PATH/);
    assert.deepEqual(planted.stub.runs(), []);
  } finally {
    await worker?.stop();
    planted.restore();
    cleanup(path.dirname(home), path.dirname(project));
  }
});

test('AC13 tests never reach the real claude: the helper names the stand-in and its PATH holds none', async () => {
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd', 'claude.bat', 'claude'] : ['claude'];
  const entries = pathWithoutClaude().split(path.delimiter);
  assert.ok(entries.length > 0);
  assert.deepEqual(entries.filter((e) => names.some((n) => fs.existsSync(path.join(e, n)))), []);

  const home = tempHome();
  const project = runProject('proj');
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  const worker = await spawnWorker({ home, env: { HOME: path.dirname(project), USERPROFILE: path.dirname(project) } });
  try {
    const reply = await request(worker.port, 'POST', '/api/features/proj/F1/start');
    assert.equal(reply.status, 202, reply.text);
    const record = await waitFor(() => defaultStub().runs().find((r) => r.cwd === project), 20000, 'the stand-in is what ran');
    assert.equal(record.script, defaultStub().path);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), path.dirname(project));
  }
});

// A test that launches the built worker itself would skip the helper's stand-in.
const LAUNCHES = /\bmainFile\b|dist[\\/]lib[\\/]main\.js|['"]dist['"]\s*,\s*['"]lib['"]\s*,\s*['"]main\.js['"]/;

test('AC13 no test launches the worker except through the helper', () => {
  assert.ok(LAUNCHES.test("spawn(process.execPath, [path.join(workerDir, 'dist', 'lib', 'main.js')])"), 'the check can fail');
  const dir = path.join(workerDir, '__tests__');
  const sources = fs.readdirSync(dir).filter((n) => n.endsWith('.ts'));
  assert.ok(sources.includes('helpers.ts') && sources.includes('server.test.ts'), sources.join(', '));
  const found = sources.filter((n) => n !== 'runs.test.ts' && LAUNCHES.test(fs.readFileSync(path.join(dir, n), 'utf8')));
  assert.deepEqual(found, ['helpers.ts']);
});

// An absence: time for a wrong kill to happen.
const settle = () => new Promise((resolve) => setTimeout(resolve, 1000));
const savedRuns = (rig: Rig) => (JSON.parse(fs.readFileSync(runsFile(rig), 'utf8')) as { runs: { fid: string; state: string }[] }).runs;

test('AC11 a second worker on the same home leaves the first one\'s live run alone and does not start it again', async () => {
  const project = runProject('proj', { F1: {}, F2: {} });
  const rig = await startRig({ stub: HELD, projects: { proj: project } });
  let second: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    const pids = tree((await rig.started('proj', 'F1')).record);
    second = await rig.again();
    await settle();
    assert.ok(pids.every(isAlive), 'the first worker\'s run is still alive');
    assert.deepEqual(savedRuns(rig).map((r) => [r.fid, r.state]), [['F1', 'running']]);

    const reply = await request(second.port, 'POST', '/api/features/proj/F1/start');
    assert.equal(reply.status, 409, reply.text);
    assert.match(reply.text, /already|another worker/i);

    assert.equal((await request(second.port, 'POST', '/api/features/proj/F2/start')).status, 202);
    await waitFor(() => (savedRuns(rig).length === 2 ? true : undefined), 20000, 'F2 leaves Up next and its run is saved');
    assert.deepEqual(savedRuns(rig).map((r) => r.fid).sort(), ['F1', 'F2'], 'both workers\' runs are saved');
  } finally {
    await second?.stop();
    await rig.dispose();
  }
});

test('AC11 workers that save at the same moment lose no run', async () => {
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  const module = new URL('../lib/runs-file.js', import.meta.url).href;
  // Each save is one a start makes: under the lock of runs.json, of a Feature with no saved run.
  const script = `const { startRunIfUnchanged } = await import(${JSON.stringify(module)});
for (let i = 0; i < 40; i += 1) {
  const entry = { project: 'proj', fid: process.argv[2] + '-' + i, run: '11111111-2222-4333-8444-555555555555', pid: 999, state: 'ended' };
  if (startRunIfUnchanged(process.argv[1], entry, undefined, undefined, () => entry) === null) process.exit(1);
}`;
  try {
    const codes = await Promise.all(
      ['a', 'b', 'c', 'd'].map((who) => new Promise((resolve) => spawn(process.execPath, ['--input-type=module', '-e', script, home, who], { stdio: 'inherit' }).once('close', resolve))),
    );
    assert.deepEqual(codes, [0, 0, 0, 0]);
    saveFirstRun(home, { project: 'proj', fid: 'last', run: '11111111-2222-4333-8444-555555555555', pid: 999, state: 'ended' });
    const saved = (JSON.parse(fs.readFileSync(path.join(home, 'runs.json'), 'utf8')) as { runs: unknown[] }).runs;
    assert.equal(saved.length, 161);
  } finally {
    cleanup(path.dirname(home));
  }
});

test('AC11 a leftover whose command line cannot be read stays saved as running, and stderr says so', async () => {
  const rig = await startRig({ stub: HELD });
  try {
    const { record } = await rig.started('proj', 'F1');
    await rig.worker.crash();
    const leftover = standInLeftover(rig.home, record);
    const next = await spawnWorker({ home: rig.home, env: { HOME: rig.userHome, USERPROFILE: rig.userHome, NODE_OPTIONS: requireHook('unread-command-line.cjs') } });
    try {
      assert.deepEqual(savedRuns(rig).map((r) => r.state), ['running']);
      await waitFor(() => (/could not be read/.test(next.output().stderr) ? true : undefined), 5000, `stderr says so: ${next.output().stderr}`);
    } finally {
      await next.stop();
      leftover.stop();
    }
  } finally {
    await rig.dispose();
  }
});

test('a run that cannot be ended after a failed save does not take the worker down', async () => {
  const rig = await startRig({ stub: { stayAlive: true }, env: { NODE_OPTIONS: requireHook('broken-kill.cjs') } });
  try {
    // A folder where the temp file is written: the run cannot be saved.
    fs.mkdirSync(`${runsFile(rig)}.${rig.worker.pid}.tmp`);
    // The request only queues it; the save and the kill fail when it is started from Up next.
    assert.equal((await rig.start('proj', 'F1')).status, 202);
    await waitFor(() => (/broken kill/.test(rig.worker.output().stderr) ? true : undefined), 20000, `stderr says so: ${rig.worker.output().stderr}`);
    await settle();
    assert.equal((await request(rig.worker.port, 'GET', '/api/health')).status, 200);
  } finally {
    await rig.dispose();
  }
});

test('two starts at once for one Feature give one run and one 409', async () => {
  const rig = await startRig({ stub: { hold: true } });
  try {
    const replies = await Promise.all([rig.start('proj', 'F1'), rig.start('proj', 'F1')]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [202, 409], replies.map((r) => r.text).join(' '));
    await waitFor(() => (rig.stub.runs().length > 0 ? true : undefined), 20000, 'a run is started');
    // An absence: time for a second one to start.
    await settle();
    assert.equal(rig.stub.runs().length, 1);
  } finally {
    await rig.dispose();
  }
});

test('a live claim of the worker\'s own earlier session is carried on with --resume', async () => {
  const project = runProject('proj');
  // The run ends by itself: one that a stop of the worker ended would be Paused, and only Resume carries that on.
  const rig = await startRig({ stub: { script: [DONE] }, projects: { proj: project } });
  let next: Awaited<ReturnType<Rig['again']>> | undefined;
  try {
    const { run } = await rig.started('proj', 'F1');
    await waitFor(() => (savedRuns(rig).some((r) => r.state === 'ended') ? true : undefined), 20000, 'the run has ended and is saved so');
    await rig.worker.stop();
    claimFeature(project, run);
    next = await rig.again();
    const reply = await request(next.port, 'POST', '/api/features/proj/F1/start');
    assert.equal(reply.status, 202, reply.text);
    const second = await waitFor(() => rig.stub.runs().find((r) => r.argv.includes('--resume')), 20000, 'it is resumed');
    assert.equal(second.argv[second.argv.indexOf('--resume') + 1], run);
  } finally {
    await next?.stop();
    await rig.dispose();
  }
});

// Windows has no SIGHUP.
test('AC11 a hang-up of the worker\'s terminal ends the tree', { skip: process.platform === 'win32' }, async () => {
  const rig = await startRig({ stub: HELD });
  try {
    const pids = tree((await rig.started('proj', 'F1')).record);
    process.kill(rig.worker.pid, 'SIGHUP');
    await allGone(pids, 'after SIGHUP');
  } finally {
    await rig.dispose();
  }
});
