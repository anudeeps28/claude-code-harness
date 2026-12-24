// The stand-in claude when the system gives a new program the id of one that has ended, as Windows does at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { messageOf, newRun, pids } from './control-helpers.js';
import { cleanup, tempDir } from './helpers.js';
import type { Rig } from './run-helpers.js';
import { makeStub } from './stub.js';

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
