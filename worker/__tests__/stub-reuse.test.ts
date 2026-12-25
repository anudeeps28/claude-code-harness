// The stand-in claude when the system gives a new program the id of one that has ended, as Windows does at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { messageOf, newRun, pids } from './control-helpers.js';
import { programsOn } from './gate-helpers.js';
import { cleanup, tempDir } from './helpers.js';
import { eventually } from './queue-helpers.js';
import type { Rig } from './run-helpers.js';
import { aliveOf, isAlive, makeStub } from './stub.js';
import type { StubRun } from './stub.js';

test('two runs with one process id stay two runs, each with its own files', async () => {
  // Far above any id a system gives out, so nothing real has it when `dispose` ends the runs.
  const pid = 999999999;
  const stub = makeStub({ pid, script: [{ claim: true }] });
  const rig = { stub } as unknown as Rig;
  const folders = { F1: tempDir(), F2: tempDir() };
  const build = (fid: 'F1' | 'F2') => {
    const input = `${JSON.stringify({ message: { content: `/implement --resume ${fid}` } })}\n`;
    const ended = spawnSync(process.execPath, [stub.path], { cwd: folders[fid], input, encoding: 'utf8' });
    assert.equal(ended.status, 0, ended.stderr);
  };
  try {
    build('F1');
    const before = pids(rig);
    build('F2');
    assert.deepEqual(stub.runs().map((r) => [r.pid, r.cwd]), [[pid, folders.F1], [pid, folders.F2]]);
    assert.deepEqual(stub.runs().map((r) => messageOf(rig, r)), ['/implement --resume F1', '/implement --resume F2']);
    // The project has no feature-state.js, so each claim names the folder it looked in.
    for (const run of stub.runs()) assert.ok(stub.claimOutput(run).includes(path.basename(run.cwd)), stub.claimOutput(run));
    assert.match(stub.stdin(pid), /F2/, 'a bare id is the newest run that has it');
    assert.equal((await newRun(rig, 'F2', before)).cwd, folders.F2);
    assert.equal((await newRun(rig, 'F1')).cwd, folders.F1);
    assert.deepEqual(stub.runs(pids(rig)), [], 'both have been seen');
  } finally {
    stub.dispose();
    cleanup(folders.F1, folders.F2);
  }
});

test('a later program with the id of an ended run is not taken for that run, and is not ended with it', async () => {
  const stub = makeStub({ hold: true, stayAlive: true });
  stub.noteOthers();
  const stranger = spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)']);
  const write = (run: StubRun) => fs.writeFileSync(path.join(stub.dir, `run-${run.pid}.${run.nth}.json`), JSON.stringify(run));
  const started = () => {
    const { pid } = spawn(process.execPath, [stub.path], { stdio: ['pipe', 'ignore', 'ignore'] });
    return eventually(() => stub.runs().find((r) => r.pid === pid), 'the stand-in runs');
  };
  try {
    const on = await started();
    // Runs of a minute ago: the stranger has the id of one now, and the run that is on that of the other.
    const old = { ...on, recordedAt: Date.now() - 60000 };
    for (const run of [{ ...old, pid: stranger.pid as number }, old, { ...on, nth: 1 }]) write(run);
    const alive = stub.runs().filter(isAlive);
    assert.deepEqual(alive.map((r) => [r.pid, r.nth]), [[on.pid, 1]]);
    assert.deepEqual([isAlive(stranger.pid as number), isAlive(on.pid), await programsOn({ stub })], [false, true, 1], 'also by its id alone');
    // All in one look, which does not hold up a server in this process.
    let turns = 0;
    const turn = setInterval(() => (turns += 1), 1);
    try {
      const looked = await aliveOf([stranger.pid as number, on.pid, ...stub.runs()]);
      assert.deepEqual(looked.map((ref) => (typeof ref === 'number' ? ref : [ref.pid, ref.nth])), [on.pid, [on.pid, 1]]);
      assert.ok(turns > 0, 'the event loop went on during the look');
    } finally {
      clearInterval(turn);
    }
    assert.deepEqual((await started()).alive, [on.pid], 'the next run sees only the one that is on');
  } finally {
    stub.dispose();
    stranger.stdin.on('error', () => undefined);
    stranger.stdin.write('still here');
    const [said] = await Promise.race([once(stranger.stdout, 'data'), once(stranger, 'exit')]);
    assert.equal(String(said), 'still here', 'the stranger is left alone');
    stranger.kill('SIGKILL');
  }
});
