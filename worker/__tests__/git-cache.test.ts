// How git is asked for proofs (story 6jG5GQHcrpg29Qp2: AC7, AC11): only real answers are kept, old ones are dropped, big
// messages are read, a failure is logged once, and only a few git programs run at once.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findOnPath, resetGitPathCache } from '../lib/git.js';
import { entered, holds, readRefs, storySaves, usableBase } from '../lib/readers/git-proof.js';
import { cleanup, tempDir } from './helpers.js';
import { gitAt, repo } from './proof-helpers.js';

const done = (folder: string): void => cleanup(path.dirname(folder));
const head = (folder: string): string => gitAt(folder, ['rev-parse', 'HEAD']);

function commit(folder: string, message: string): string {
  const file = path.join(tempDir('worker-message-'), 'message');
  fs.writeFileSync(file, message);
  gitAt(folder, ['commit', '-q', '--allow-empty', '-F', file]);
  cleanup(path.dirname(file));
  return head(folder);
}

// Moves .git away, so that git fails in the folder; gives back how to put it back.
function broken(folder: string): () => void {
  const at = path.join(folder, '.git');
  fs.renameSync(at, `${at}-away`);
  return () => fs.renameSync(`${at}-away`, at);
}

// The warnings of this test that name the folder.
function warnings(t: TestContext, folder: string): () => readonly string[] {
  const warn = t.mock.method(console, 'warn', () => undefined);
  return () => warn.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.includes(folder));
}

test('AC7 a check of the base name that failed is not kept, and decides for no other project', async () => {
  const folder = repo();
  try {
    assert.notEqual(await usableBase(path.join(folder, 'gone'), 'trunk'), true);
    assert.equal(await usableBase(folder, 'trunk'), true);
    assert.equal(await usableBase(folder, 'a..b'), false, 'companion: a real "no" is still one');
    assert.equal(await usableBase(folder, 'HEAD'), false);
  } finally {
    done(folder);
  }
});

test('AC7 story commits with very big messages are read, with the Story lines alone', async () => {
  const folder = repo();
  const big = `${'x'.repeat(99)}\n`.repeat(60000);
  const first = commit(folder, `Big\n\n${big}\nStory: #S1\r\n`);
  const second = commit(folder, `Two\n\nStory: #S2  \n${'y'.repeat(100000)}\nStory: #S3\nnot Story: #S4\n`);
  try {
    const saves = await storySaves(folder, [second]);
    assert.deepEqual(saves, [{ sha: second, stories: ['S2', 'S3'] }, { sha: first, stories: ['S1'] }]);
  } finally {
    done(folder);
  }
});

test('AC7 a git failure is logged with the folder and the command, once until it works again', async (t) => {
  const folder = repo();
  const said = warnings(t, folder);
  try {
    const mend = broken(folder);
    assert.equal(await readRefs(folder), null);
    assert.equal(await readRefs(folder), null);
    assert.equal(said().length, 1, `once, saw: ${said().join(' | ')}`);
    assert.match(said()[0] as string, /for-each-ref/);
    mend();
    assert.ok(await readRefs(folder));
    broken(folder);
    await readRefs(folder);
    assert.equal(said().length, 2, 'it is said again after it worked');
    assert.equal(await storySaves(folder, ['0'.repeat(40)]), null);
    assert.match(said()[2] ?? '', /git log/);
  } finally {
    done(folder);
  }
});

test('AC11 answers that belong to a tip that is gone are dropped, the others are kept', async (t) => {
  const folder = repo();
  t.mock.method(console, 'warn', () => undefined);
  try {
    gitAt(folder, ['checkout', '-q', '-b', 'other']);
    const other = commit(folder, 'Work\n\nStory: #S2');
    gitAt(folder, ['checkout', '-q', 'main']);
    const old = commit(folder, 'Work\n\nStory: #S1');
    await readRefs(folder);
    assert.ok(await storySaves(folder, [old]));
    assert.ok(await storySaves(folder, [other]));
    commit(folder, 'main moves on');
    await readRefs(folder);
    broken(folder);
    // With git gone only a kept answer can come.
    assert.deepEqual(await storySaves(folder, [other]), [{ sha: other, stories: ['S2'] }], 'its branch has not moved');
    assert.equal(await storySaves(folder, [old]), null, 'main has left that tip');
  } finally {
    done(folder);
  }
});

// A `git` that notes how many of it are on, stays on for a moment so that those started together overlap, and then is
// the real one. A shell script cannot stand in for git.exe.
test('AC11 no more than 8 git programs run at once for the proofs', { skip: process.platform === 'win32' }, async () => {
  const folder = repo();
  const shas = Array.from({ length: 24 }, (_, i) => commit(folder, `c${i}`));
  const real = findOnPath(['git'], process.env.PATH ?? '') as string;
  const bin = tempDir('worker-git-');
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    `here='${bin}'`,
    'mkdir -p "$here/on"',
    ': > "$here/on/$$"',
    'ls "$here/on" | wc -l >> "$here/counts.log"',
    'sleep 0.2',
    'unlink "$here/on/$$"',
    `exec '${real}' "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  resetGitPathCache();
  try {
    const dates = Promise.all(shas.map((sha) => entered(folder, sha, [shas[23] as string])));
    const held = Promise.all(shas.map((sha) => holds(folder, sha, shas[23] as string)));
    const names = Promise.all(shas.map((_, i) => usableBase(folder, `base-${i}`)));
    assert.equal((await dates).filter((at) => at !== null).length, 24, 'companion: every commit has its date');
    assert.equal((await held).filter((is) => is === true).length, 24);
    assert.equal((await names).filter((ok) => ok === true).length, 24);
    const counts = fs.readFileSync(path.join(bin, 'counts.log'), 'utf8').trim().split(/\s+/).map(Number);
    assert.ok(counts.length > 48, `companion: the stand-in was git, ${counts.length} calls`);
    assert.ok(Math.max(...counts) <= 8, `at most 8 at once, saw ${Math.max(...counts)}`);
  } finally {
    process.env.PATH = before;
    resetGitPathCache();
    cleanup(bin, path.dirname(folder));
  }
});
