// What a board costs in git programs: every start of a worker proves every Feature again, and the app gives up on a
// board after 15 s. The dates of merge are those of the merges that brought each commit in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findOnPath, resetGitPathCache } from '../lib/git.js';
import { entered, usableBase } from '../lib/readers/git-proof.js';
import { cleanup, tempDir } from './helpers.js';
import {
  branchOf, DAY, feature, gitAt, isolateHome, localWorker, mergeCommit, repo, save, shownBoard, stateFile,
} from './proof-helpers.js';

isolateHome();

const head = (folder: string, ref = 'HEAD'): string => gitAt(folder, ['rev-parse', ref]);

test('the date a commit reached the base is that of the merge that brought it, else its own', async () => {
  const folder = repo();
  // git keeps whole seconds.
  const now = Math.floor(Date.now() / 1000) * 1000;
  const ago = (days: number): number => now - days * DAY;
  try {
    const plain = save(folder, 'one', 'S1', ago(20));
    mergeCommit(folder, 'one', ago(19));
    // Two commits in one branch, which also takes main in before it is merged.
    const first = save(folder, 'two', 'S2', ago(18));
    gitAt(folder, ['commit', '-q', '--allow-empty', '-m', 'main moves'], ago(17));
    gitAt(folder, ['checkout', '-q', 'two']);
    mergeCommit(folder, 'main', ago(16));
    gitAt(folder, ['checkout', '-q', 'main']);
    const second = save(folder, 'two', 'S3', ago(15));
    mergeCommit(folder, 'two', ago(14));
    // Brought in by a fast-forward, with a merge right after it and with none.
    const forwarded = save(folder, 'three', 'S4', ago(13));
    gitAt(folder, ['merge', '-q', '--ff-only', 'three']);
    const inner = save(folder, 'four', 'S5', ago(12));
    mergeCommit(folder, 'four', ago(11));
    const last = save(folder, 'five', 'S6', ago(10));
    gitAt(folder, ['merge', '-q', '--ff-only', 'five']);
    const open = save(folder, 'six', 'S7', ago(9));
    const root = head(folder, gitAt(folder, ['rev-list', '--max-parents=0', 'main']));
    const tip = head(folder);
    // Days ago; null for one that is not there. `forwarded` has the merge of 'four' right after it, `root` that of 'one'.
    const expected = { plain: 19, first: 14, second: 14, forwarded: 11, inner: 11, last: 10, open: null, root: 19, tip: 10 };
    const shas = { plain, first, second, forwarded, inner, last, open, root, tip };
    for (const [name, days] of Object.entries(expected)) {
      assert.equal(await entered(folder, shas[name as keyof typeof shas], [tip]), days === null ? null : ago(days), name);
    }
  } finally {
    cleanup(path.dirname(folder));
  }
});

// A `git` that notes each call and then is the real one. A shell script cannot stand in for git.exe.
test('a board costs one git program for each merged Feature of six stories, not some for each story', { skip: process.platform === 'win32' }, async () => {
  // The programs of a first board of a project with `count` merged Features.
  const programs = async (count: number): Promise<number> => {
    const folder = repo();
    for (let f = 0; f < count; f += 1) {
      // Its own names for each measurement: what git said of a branch name is kept for the whole process.
      const fid = `P${count}F${f}`;
      const stories = Array.from({ length: 6 }, (_, s) => `${fid}S${s}`);
      for (const sid of stories) save(folder, branchOf(fid), sid);
      mergeCommit(folder, branchOf(fid));
      feature(folder, fid, { stories });
      // The worker has its copy of the plan already: else it asks git about one in the background as it starts, which
      // is no part of a board and may or may not be over when the board is shown.
      const dir = path.dirname(stateFile(folder, fid));
      fs.copyFileSync(path.join(dir, 'plan.md'), path.join(dir, 'plan.v1.md'));
    }
    // The name of the base is asked of git once in a process, so it is asked before either measurement.
    assert.equal(await usableBase(folder, 'main'), true);
    const real = findOnPath(['git'], process.env.PATH ?? '') as string;
    const bin = tempDir('worker-git-');
    const log = path.join(bin, 'calls.log');
    fs.writeFileSync(path.join(bin, 'git'), ['#!/bin/sh', `echo "$*" >> '${log}'`, `exec '${real}' "$@"`, ''].join('\n'), { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${before}`;
    resetGitPathCache();
    const worker = await localWorker({ proj: folder });
    try {
      const board = await shownBoard(worker.port);
      assert.deepEqual(board.cards.map((c) => c.column), Array(count).fill('merged'), 'companion: all were proven merged');
      return fs.readFileSync(log, 'utf8').trim().split('\n').length;
    } finally {
      process.env.PATH = before;
      resetGitPathCache();
      await worker.dispose();
      cleanup(bin);
    }
  };
  const [one, four] = [await programs(1), await programs(4)];
  assert.equal((four - one) / 3, 1, `git programs for 1 Feature: ${one}, for 4: ${four}`);
});
