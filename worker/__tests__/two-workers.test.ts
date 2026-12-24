// Two workers on one home: neither loses, doubles or ends the other's run, and a dead one's run is ended (AC11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, request, spawnWorker, tempDir, tempHome, workerDir } from './helpers.js';
import type { Worker } from './helpers.js';
import { runEvents, standInLeftover, startRig } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { requireHook } from './hooks.js';
import { eventually } from './queue-helpers.js';
import { waitFor } from './sse.js';
import { isAlive, killQuietly } from './stub.js';
import type { StubRun } from './stub.js';

const HELD = { hold: true, stayAlive: true, grandchild: true } as const;
const START = '/api/features/proj/F1/start';
// A leftover ended when a worker starts is shown as Paused, and only Resume carries it on.
const RESUME = '/api/features/proj/F1/resume';

interface Saved {
  readonly fid: string;
  readonly run: string;
  readonly pid: number;
  readonly owner?: number;
  readonly state: string;
}

const runsFile = (home: string) => path.join(home, 'runs.json');
const saved = (home: string) => (JSON.parse(fs.readFileSync(runsFile(home), 'utf8')) as { runs: Saved[] }).runs;
const tree = (record: StubRun): readonly number[] => [record.pid, record.grandchildPid as number];
// An absence: time for a wrong kill, start or write to happen.
const settle = () => new Promise((resolve) => setTimeout(resolve, 1000));
const dead = (pids: readonly number[], what: string) =>
  waitFor(() => (pids.every((pid) => !isAlive(pid)) ? true : undefined), 15000, `${what}: still alive: ${pids.filter(isAlive).join(', ')}`);
const another = (rig: Rig, extra: { env?: Record<string, string>; entry?: string } = {}) =>
  spawnWorker({ home: rig.home, ...extra, env: { HOME: rig.userHome, USERPROFILE: rig.userHome, ...extra.env } });

test('AC11 a start on a worker that was already up ends what a crashed worker left; only Resume carries it on', async () => {
  const rig = await startRig({ stub: HELD });
  let second: Worker | undefined;
  try {
    const first = (await rig.started('proj', 'F1')).record;
    // Up before the crash, and after the start: a worker that is up while the entry waits in Up next may start it itself.
    second = await another(rig);
    await rig.worker.crash();
    const start = await request(second.port, 'POST', START);
    assert.equal(start.status, 409, start.text);
    assert.match(start.text, /paused: press Resume/);
    await dead(tree(first), 'the leftover of the crashed worker');
    await settle();
    assert.equal(rig.stub.runs().length, 1, 'the start carried nothing on');
    const reply = await request(second.port, 'POST', RESUME);
    assert.equal(reply.status, 202, reply.text);
    const next = await waitFor(() => rig.stub.runs().find((r) => r.pid !== first.pid), 10000, 'the new run');
    assert.deepEqual(saved(rig.home).map((r) => [r.pid, r.state]), [[next.pid, 'running']]);
  } finally {
    await second?.stop();
    await rig.dispose();
  }
});

test('AC11 a leftover that cannot be ended refuses the start with 409 and stays saved', async () => {
  const rig = await startRig({ stub: HELD });
  let second: Worker | undefined;
  let leftover: ReturnType<typeof standInLeftover> | undefined;
  try {
    const { record } = await rig.started('proj', 'F1');
    await rig.worker.crash();
    leftover = standInLeftover(rig.home, record);
    second = await another(rig, { env: { NODE_OPTIONS: requireHook('unread-command-line.cjs') } });
    const reply = await request(second.port, 'POST', START);
    assert.equal(reply.status, 409, reply.text);
    assert.match(reply.text, /still saved as running/);
    await settle();
    assert.equal(rig.stub.runs().length, 1);
    assert.deepEqual(saved(rig.home).map((r) => [r.pid, r.state]), [[leftover.pid, 'running']]);
  } finally {
    await second?.stop();
    leftover?.stop();
    await rig.dispose();
  }
});

test('AC11 a dead worker\'s process id reused by another main.js does not keep its run', async () => {
  const rig = await startRig({ stub: HELD });
  const folder = tempDir('worker-other-');
  fs.writeFileSync(path.join(folder, 'main.js'), 'setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 60000);');
  let bystander: ReturnType<typeof spawn> | undefined;
  let second: Worker | undefined;
  try {
    const first = (await rig.started('proj', 'F1')).record;
    await rig.worker.crash();
    // A reused id names a later process, and macOS reports start times to the second.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    bystander = spawn(process.execPath, [path.join(folder, 'main.js')], { stdio: 'ignore' });
    const before = fs.readFileSync(runsFile(rig.home), 'utf8');
    const reused = before.replace(new RegExp(`("owner":\\s*)${rig.worker.pid}\\b`), `$1${bystander.pid}`);
    assert.notEqual(reused, before, 'runs.json saved the owner');
    fs.writeFileSync(runsFile(rig.home), reused);

    second = await another(rig);
    const reply = await request(second.port, 'POST', RESUME);
    assert.equal(reply.status, 202, reply.text);
    await dead(tree(first), 'the leftover of the dead worker');
    assert.ok(isAlive(bystander.pid as number), 'the unrelated process is left alone');
  } finally {
    await second?.stop();
    if (bystander?.pid !== undefined) killQuietly(bystander.pid);
    await rig.dispose();
    cleanup(folder);
  }
});

test('AC11 one failed read of its own start time does not leave a dead worker\'s run refused for ever', async () => {
  const rig = await startRig({ stub: HELD });
  const folder = tempDir('worker-other-');
  fs.writeFileSync(path.join(folder, 'main.js'), 'setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 60000);');
  let bystander: ReturnType<typeof spawn> | undefined;
  let first: Worker | undefined;
  let second: Worker | undefined;
  try {
    await rig.worker.stop();
    first = await another(rig, { env: { NODE_OPTIONS: requireHook('unread-start.cjs'), START_READS_REFUSED: '1' } });
    assert.equal((await request(first.port, 'POST', START)).status, 202);
    const run = await waitFor(() => rig.stub.runs()[0], 10000, 'the run');
    await first.crash();
    // A reused id names a later process, and macOS reports start times to the second.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    bystander = spawn(process.execPath, [path.join(folder, 'main.js')], { stdio: 'ignore' });
    const before = fs.readFileSync(runsFile(rig.home), 'utf8');
    const reused = before.replace(new RegExp(`("owner":\\s*)${first.pid}\\b`), `$1${bystander.pid}`);
    assert.notEqual(reused, before, 'runs.json saved the owner');
    fs.writeFileSync(runsFile(rig.home), reused);

    second = await another(rig);
    const reply = await request(second.port, 'POST', RESUME);
    assert.equal(reply.status, 202, reply.text);
    await dead(tree(run), 'the leftover of the dead worker');
    assert.ok(isAlive(bystander.pid as number), 'the unrelated process is left alone');
  } finally {
    await second?.stop();
    await first?.stop();
    if (bystander?.pid !== undefined) killQuietly(bystander.pid);
    for (const run of rig.stub.runs()) tree(run).forEach(killQuietly);
    await rig.dispose();
    cleanup(folder);
  }
});

test('AC11 the live run of a worker started as `node dist/lib/main` is left alone', async () => {
  const rig = await startRig({ stub: HELD });
  let first: Worker | undefined;
  let second: Worker | undefined;
  try {
    await rig.worker.stop();
    first = await another(rig, { entry: 'dist/lib/main' });
    assert.equal((await request(first.port, 'POST', START)).status, 202);
    const pids = tree(await waitFor(() => rig.stub.runs()[0], 10000, 'the run'));
    second = await another(rig);
    await settle();
    assert.ok(pids.every(isAlive), 'the run is still alive');
    const reply = await request(second.port, 'POST', START);
    assert.equal(reply.status, 409, reply.text);
    assert.ok(pids.every(isAlive), 'and still alive after the refused start');
  } finally {
    await second?.stop();
    await first?.stop();
    await rig.dispose();
  }
});

test('AC11 an owner that cannot be read is never taken for dead', async () => {
  const rig = await startRig({ stub: HELD });
  let second: Worker | undefined;
  try {
    const pids = tree((await rig.started('proj', 'F1')).record);
    // Only the owner's start time is unreadable: the run's command line is read, so nothing but the owner keeps it.
    second = await another(rig, { env: { NODE_OPTIONS: requireHook('unread-start.cjs') } });
    const reply = await request(second.port, 'POST', START);
    assert.equal(reply.status, 409, reply.text);
    assert.match(reply.text, /another worker on this home is running F1/);
    await settle();
    assert.ok(pids.every(isAlive), 'the run is still alive');
  } finally {
    await second?.stop();
    await rig.dispose();
  }
});

// A process that saves one run, stopped where `hook` says (fixtures/pause-save.cjs).
function saver(home: string, signals: string, name: string, hook: string) {
  const module = new URL('../lib/runs-file.js', import.meta.url).href;
  // The save a start makes: under the lock of runs.json, of a Feature with no saved run.
  const script = `const { startRunIfUnchanged } = await import(${JSON.stringify(module)});
const entry = { project: 'proj', fid: process.argv[2], run: '11111111-2222-4333-8444-555555555555', pid: 999, state: 'ended' };
if (startRunIfUnchanged(process.argv[1], entry, undefined, undefined, () => entry) === null) process.exit(1);`;
  const hookFile = path.join(workerDir, '__tests__', 'fixtures', 'pause-save.cjs');
  const env = { ...process.env, SAVE_HOOK: hook, SAVE_NAME: name, SAVE_SIGNALS: signals };
  const child = spawn(process.execPath, ['--require', hookFile, '--input-type=module', '-e', script, home, name], { stdio: 'inherit', env });
  const exited = new Promise<number | null>((resolve) => child.once('close', resolve));
  return {
    child,
    exited,
    paused: () => waitFor(() => (fs.existsSync(path.join(signals, `at-${name}`)) ? true : undefined), 10000, `${name} pauses`),
    go: () => fs.writeFileSync(path.join(signals, `go-${name}`), ''),
  };
}

function age(target: string): void {
  if (fs.statSync(target).isDirectory()) for (const name of fs.readdirSync(target)) age(path.join(target, name));
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(target, old, old);
}

// The lock a waiter has ready beside the real one, with its time, which each try renews; '' when there is none.
function waiting(home: string): string {
  const name = fs.readdirSync(home).find((n) => n.startsWith('runs.json.lock.'));
  if (name === undefined) return '';
  try {
    const [holder = ''] = fs.readdirSync(path.join(home, name));
    return `${name} ${fs.statSync(path.join(home, name, holder)).mtimeMs}`;
  } catch {
    // Moved into place, or removed, in the meantime.
    return '';
  }
}

test('AC11 two waiters that both find a crashed holder\'s lock stale lose no run', async () => {
  const home = tempHome();
  const signals = tempDir('worker-signals-');
  const started: ReturnType<typeof saver>[] = [];
  const save = (name: string, hook: string) => {
    const one = saver(home, signals, name, hook);
    started.push(one);
    return one;
  };
  try {
    assert.equal(await save('crashed', 'die').exited, 7);
    const lock = path.join(home, 'runs.json.lock');
    assert.ok(fs.existsSync(lock), 'the crashed holder left its lock');
    age(lock);

    const late = save('late', 'takeover');
    await late.paused();
    const holder = save('holder', 'write');
    await holder.paused();
    const before = waiting(home);
    assert.match(before, /^runs\.json\.lock\./, 'the late waiter has its own lock ready');
    late.go();
    await waitFor(() => (waiting(home) !== before ? true : undefined), 10000, 'the late waiter tries again');
    // An absence: time for the late waiter to take the holder's lock from it.
    await Promise.race([late.exited, settle()]);
    holder.go();
    assert.deepEqual(await Promise.all([late.exited, holder.exited]), [0, 0]);
    assert.deepEqual(saved(home).map((r) => r.fid).sort(), ['holder', 'late']);
    assert.ok(!fs.existsSync(lock), 'the lock is released');
  } finally {
    for (const one of started) one.child.kill('SIGKILL');
    cleanup(path.dirname(home), signals);
  }
});

test('AC11 two workers that start one Feature at the same instant give one run and one 409', async () => {
  const rig = await startRig({ stub: { hold: true } });
  let second: Worker | undefined;
  try {
    second = await another(rig);
    const replies = await Promise.all([rig.start('proj', 'F1'), request(second.port, 'POST', START)]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [202, 409], replies.map((r) => r.text).join(' '));
    const told = () => rig.stub.runs().filter((r) => rig.stub.stdin(r.pid) !== '');
    await waitFor(() => (told().length > 0 ? true : undefined), 20000, 'a program is sent the message');
    // An absence: time for a second one to be sent it.
    await settle();
    assert.equal(told().length, 1, 'only one program is sent the message');
    const pid = (told()[0] as StubRun).pid;
    assert.ok(isAlive(pid), 'the winner still runs');
    assert.deepEqual(saved(rig.home).map((r) => [r.pid, r.state]), [[pid, 'running']]);
  } finally {
    await second?.stop();
    await rig.dispose();
  }
});

test('AC11 the end of a run does not mark another run\'s entry as ended', async () => {
  const rig = await startRig({ stub: { hold: true, tail: [{ type: 'result', subtype: 'success', result: 'done' }] } });
  try {
    await rig.started('proj', 'F1');
    assert.equal(saved(rig.home).length, 1, 'the run is saved');
    // Owned by this process, which is there: the worker takes it for another worker's and leaves it alone.
    const other = { project: 'proj', fid: 'F1', run: '11111111-2222-4333-8444-555555555555', pid: 999999, owner: process.pid, state: 'running' };
    fs.writeFileSync(runsFile(rig.home), JSON.stringify({ runs: [other] }));
    const client = await rig.stream('proj', 'F1');
    try {
      rig.stub.release();
      await waitFor(() => (runEvents(client).some((e) => e.kind === 'ended') ? true : undefined), 10000, 'the run ends');
      // The worker saves the end after it tells of it. Once it no longer counts the run as its own, it has.
      await eventually(async () => (/this worker is running/.test((await rig.start('proj', 'F1')).text) ? undefined : true), 'the end of the run is dealt with');
      await settle();
      assert.deepEqual(saved(rig.home), [other]);
    } finally {
      client.close();
    }
  } finally {
    await rig.dispose();
  }
});
