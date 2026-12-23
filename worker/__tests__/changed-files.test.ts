// What a shell command changed, also when it moved HEAD (story 6j2VRfxPc5RRR6W2: AC1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { changedSince, takeSnapshot } from '../lib/changed-files.js';
import type { Snapshot } from '../lib/changed-files.js';
import { cleanup, git, tempDir } from './helpers.js';

const put = (folder: string, name: string, text: string): void => fs.writeFileSync(path.join(folder, name), text);

// A repo with one commit of a.txt, b.txt and c.txt.
function repo(): string {
  const folder = tempDir('worker-changed-');
  git(folder, ['init', '-q', '-b', 'main']);
  for (const name of ['a.txt', 'b.txt', 'c.txt']) put(folder, name, `${name}\n`);
  git(folder, ['add', '.']);
  git(folder, ['commit', '-q', '-m', 'base']);
  return folder;
}

async function snapshot(folder: string): Promise<Snapshot> {
  const taken = await takeSnapshot(folder);
  assert.ok(taken, 'git can list the folder');
  return taken;
}

const commit = (folder: string): void => {
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', 'more']);
};

test('AC1 a command that changes clean files and commits them in one go lists them; a commit of earlier changes lists none', async () => {
  const folder = repo();
  try {
    put(folder, 'a.txt', 'changed earlier\n');
    const dirty = await snapshot(folder);
    commit(folder);
    assert.deepEqual(await changedSince(dirty), [], 'the file was changed before the command, which only committed it');

    const clean = await snapshot(folder);
    put(folder, 'b.txt', 'changed and committed\n');
    put(folder, 'new.txt', 'new\n');
    fs.rmSync(path.join(folder, 'c.txt'));
    commit(folder);
    assert.deepEqual(await changedSince(clean), ['b.txt', 'c.txt', 'new.txt']);
  } finally {
    cleanup(folder);
  }
});

test('AC1 a branch switch lists the files that differ between the two branches, relative to the work folder', async () => {
  const folder = repo();
  try {
    fs.mkdirSync(path.join(folder, 'sub'));
    put(folder, 'sub/d.txt', 'd\n');
    commit(folder);
    git(folder, ['checkout', '-q', '-b', 'other']);
    put(folder, 'sub/d.txt', 'other\n');
    put(folder, 'a.txt', 'other\n');
    commit(folder);
    const whole = await snapshot(folder);
    const inside = await snapshot(path.join(folder, 'sub'));
    git(folder, ['checkout', '-q', 'main']);
    assert.deepEqual(await changedSince(whole), ['a.txt', 'sub/d.txt']);
    assert.deepEqual(await changedSince(inside), ['d.txt']);
  } finally {
    cleanup(folder);
  }
});

test('AC1 a command that writes a file and makes the first commit lists it', async () => {
  const folder = tempDir('worker-first-commit-');
  try {
    git(folder, ['init', '-q', '-b', 'main']);
    fs.mkdirSync(path.join(folder, 'sub'));
    put(folder, 'sub/earlier.txt', 'there before the command\n');
    const whole = await snapshot(folder);
    const inside = await snapshot(path.join(folder, 'sub'));
    put(folder, 'sub/new.txt', 'new\n');
    commit(folder);
    assert.deepEqual(await changedSince(whole), ['sub/new.txt']);
    assert.deepEqual(await changedSince(inside), ['new.txt']);
  } finally {
    cleanup(folder);
  }
});

test('AC1 a folder git cannot list is warned about, not passed off as unchanged', async (t) => {
  const folder = tempDir('worker-no-repo-');
  const warn = t.mock.method(console, 'warn', () => {});
  try {
    assert.equal(await takeSnapshot(folder), null);
    const said = warn.mock.calls.map((call) => String(call.arguments[0]));
    assert.ok(said.some((line) => line.includes(folder)), `a warning names the folder: ${JSON.stringify(said)}`);
  } finally {
    cleanup(folder);
  }
});
