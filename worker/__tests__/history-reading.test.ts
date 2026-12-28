// Reading a long history (Feature panel, round 2): an answer for a tip that has moved on is not kept, a reading that
// failed is not tried again at once, a slow one gets 30 s, the board says so, and a wide merge commit is read.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findOnPath, resetGitPathCache } from '../lib/git.js';
import { arrivalsAt } from '../lib/readers/git-history.js';
import { readRefs, storySaves } from '../lib/readers/git-proof.js';
import { cleanup, tempDir } from './helpers.js';
import {
  branchOf, branchPrs, feature, gitAt, isolateHome, localWorker, mergeCommit, pr, prOpened, repo, save, settles,
  shownBoard, stirs,
} from './proof-helpers.js';

isolateHome();

// What tells the two readings of a whole history from every other git command.
const HISTORY = '--format=%H %ct %P';
const SAVES = '-z --format=%H%n%B';
// A shell script cannot stand in for git.exe.
const posix = { skip: process.platform === 'win32' };

const head = (folder: string): string => gitAt(folder, ['rev-parse', 'HEAD']);
const move = (folder: string, ref = 'main'): void => {
  gitAt(folder, ['checkout', '-q', ref]);
  gitAt(folder, ['commit', '-q', '--allow-empty', '-m', `${ref} moves on`]);
  gitAt(folder, ['checkout', '-q', 'main']);
};

// A `git` that is the real one, but for the commands holding `what`: it counts them, and while it is switched on it
// does `instead` first.
function standIn(t: TestContext, what: string, instead: string) {
  const real = findOnPath(['git'], process.env.PATH ?? '') as string;
  const bin = tempDir('worker-git-');
  const at = (name: string): string => path.join(bin, name);
  fs.writeFileSync(at('git'), [
    '#!/bin/sh',
    'case "$*" in',
    `  *"${what}"*)`,
    `    echo x >> '${at('calls.log')}'`,
    `    if [ -f '${at('on')}' ]; then ${instead}; fi;;`,
    'esac',
    `exec '${real}' "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  resetGitPathCache();
  t.after(() => {
    process.env.PATH = before;
    resetGitPathCache();
    cleanup(bin);
  });
  return {
    set: (on: boolean): void => (on ? fs.writeFileSync(at('on'), '') : fs.rmSync(at('on'), { force: true })),
    calls: (): number => (fs.existsSync(at('calls.log')) ? fs.readFileSync(at('calls.log'), 'utf8').trim().split('\n').length : 0),
  };
}

const FAILS = "echo 'the stand-in fails' >&2; exit 1";

test('a reading of a tip that no branch is at any more is given, and not kept', posix, async (t) => {
  const folder = repo();
  t.mock.method(console, 'warn', () => undefined);
  const history = standIn(t, HISTORY, FAILS);
  const saves = standIn(t, SAVES, FAILS);
  try {
    const old = head(folder);
    await readRefs(folder);
    move(folder);
    await readRefs(folder);
    // As a board still being built for the old tip asks for it again.
    assert.equal((await arrivalsAt(folder, old))?.has(old), true, 'companion: the one who waits gets it');
    assert.ok(await storySaves(folder, [old]), 'companion: the saves too');
    history.set(true);
    saves.set(true);
    assert.equal(await arrivalsAt(folder, old), null, 'the history of the old tip was kept');
    assert.equal(await storySaves(folder, [old]), null, 'the saves of the old tip were kept');
  } finally {
    cleanup(path.dirname(folder));
  }
});

test('a history reading that failed is not tried again while its tip stays, but is after some minutes', posix, async (t) => {
  const folder = repo();
  t.mock.method(console, 'warn', () => undefined);
  const history = standIn(t, HISTORY, FAILS);
  const saves = standIn(t, SAVES, FAILS);
  try {
    const tip = head(folder);
    await readRefs(folder);
    history.set(true);
    saves.set(true);
    for (let i = 0; i < 2; i += 1) {
      assert.equal(await arrivalsAt(folder, tip), null);
      assert.equal(await storySaves(folder, [tip]), null);
    }
    assert.deepEqual([history.calls(), saves.calls()], [1, 1], 'each was run once');
    history.set(false);
    saves.set(false);
    const later = Date.now() + 10 * 60 * 1000;
    t.mock.method(Date, 'now', () => later);
    assert.equal((await arrivalsAt(folder, tip))?.has(tip), true, 'a passing fault heals');
    assert.ok(await storySaves(folder, [tip]));
    assert.deepEqual([history.calls(), saves.calls()], [2, 2]);
  } finally {
    cleanup(path.dirname(folder));
  }
});

function merged(folder: string): void {
  mergeCommit(folder, save(folder, branchOf('F1'), 'S1'));
  feature(folder, 'F1', { stories: ['S1'] });
  stirs(folder, 'F1');
}

const WARNING = /^proj: git took too long or failed/;

async function seen(port: number): Promise<{ column: string | undefined; warned: boolean }> {
  const board = await shownBoard(port);
  return { column: board.cards.find((c) => c.fid === 'F1')?.column, warned: board.warnings.some((w) => WARNING.test(w)) };
}

test('a history git cannot read is tried once, and the merged Feature stays in Merged', posix, async (t) => {
  const folder = repo();
  t.mock.method(console, 'warn', () => undefined);
  merged(folder);
  const history = standIn(t, HISTORY, FAILS);
  history.set(true);
  const worker = await localWorker({ proj: folder });
  try {
    // The date is then that of the log's last line.
    assert.equal((await seen(worker.port)).column, 'merged');
    assert.equal((await seen(worker.port)).column, 'merged');
    assert.equal(history.calls(), 1, 'the history was read again and again');
  } finally {
    await worker.dispose();
  }
});

test('saves git cannot read: the board says so, tries once, and a Feature known as merged stays so', posix, async (t) => {
  const folder = repo();
  t.mock.method(console, 'warn', () => undefined);
  merged(folder);
  const saves = standIn(t, SAVES, FAILS);
  const worker = await localWorker({ proj: folder });
  try {
    assert.deepEqual(await seen(worker.port), { column: 'merged', warned: false }, 'companion: proven with git working');
    saves.set(true);
    move(folder);
    const before = saves.calls();
    assert.deepEqual(await seen(worker.port), { column: 'merged', warned: true });
    const once = saves.calls();
    assert.ok(once > before, 'companion: they were read');
    assert.deepEqual(await seen(worker.port), { column: 'merged', warned: true });
    assert.equal(saves.calls(), once, 'the saves were read again and again');
    // The last good answer is of another branch: it says nothing about this one.
    move(folder, branchOf('F1'));
    assert.notEqual((await seen(worker.port)).column, 'merged', 'a new commit on the branch');
  } finally {
    await worker.dispose();
  }
});

type Platform = ReturnType<typeof branchPrs>;

// One change each to what a Feature known as merged had, and the column it is then shown in.
const CHANGES: ReadonlyArray<{ what: string; change: (folder: string, platform: Platform) => void; column: string }> = [
  {
    what: 'a story is added',
    change: (folder) => {
      feature(folder, 'F1', { stories: ['S1', 'S2'] });
      stirs(folder, 'F1');
    },
    column: 'upNext',
  },
  {
    what: 'the log says a PR was opened',
    change: (folder) => {
      feature(folder, 'F1', { stories: ['S1'], log: [prOpened(7)] });
      stirs(folder, 'F1');
    },
    column: 'upNext',
  },
  {
    what: 'a PR of its branch is open',
    change: (folder, platform) => platform.set(branchOf('F1'), [pr(7, 'open', gitAt(folder, ['rev-parse', branchOf('F1')]))]),
    column: 'inPr',
  },
];

for (const { what, change, column } of CHANGES) {
  test(`saves git cannot read: a Feature known as merged does not stay so once ${what}`, posix, async (t) => {
    const folder = repo();
    t.mock.method(console, 'warn', () => undefined);
    merged(folder);
    const platform = branchPrs(folder);
    const saves = standIn(t, SAVES, FAILS);
    // An answer of the code platform is kept 1 ms, so that a new PR is seen by the next look.
    const worker = await localWorker({ proj: folder }, 1);
    try {
      assert.deepEqual(await seen(worker.port), { column: 'merged', warned: false }, 'companion: proven with git working');
      saves.set(true);
      move(folder);
      assert.deepEqual(await seen(worker.port), { column: 'merged', warned: true }, 'companion: merged with git failing');
      change(folder, platform);
      await settles(() => seen(worker.port), { column, warned: true }, what);
    } finally {
      await worker.dispose();
    }
  });
}

// Waits 11 s: longer than the 10 s any other reading has.
test('the saves of a history have longer than 10 s to be read', { ...posix, timeout: 60000 }, async (t) => {
  const folder = repo();
  const saves = standIn(t, SAVES, 'sleep 11');
  saves.set(true);
  try {
    assert.ok(await storySaves(folder, [head(folder)]), 'cut off too soon');
  } finally {
    cleanup(path.dirname(folder));
  }
});

test('a merge commit of 121 parents is read, and all behind it', async () => {
  const folder = repo();
  try {
    const root = head(folder);
    const tree = gitAt(folder, ['rev-parse', 'HEAD^{tree}']);
    const commit = (message: string, parents: readonly string[]): string =>
      gitAt(folder, ['commit-tree', ...parents.flatMap((p) => ['-p', p]), '-m', message, tree]);
    const sides = Array.from({ length: 120 }, (_, i) => commit(`side ${i}`, [root]));
    const wide = commit('wide', [root, ...sides]);
    const found = await arrivalsAt(folder, wide);
    assert.equal(found?.size, 122, 'the merge, its 120 sides and the root');
    assert.equal(found?.has(sides[119] as string), true);
  } finally {
    cleanup(path.dirname(folder));
  }
});
