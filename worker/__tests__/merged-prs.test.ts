// The merge lookups: a "merged" answer stays as long as the worker runs, and only a few lookups run at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { askMerged, doubtMerged, dropWaitingLookups, keepMergedAnswersFor, KEPT_MS, peekMerged } from '../lib/merged-prs.js';
import { cleanup, tempDir } from './helpers.js';
import { lookupStandIn } from './queue-helpers.js';

test('a known "merged" answer is not looked up again, so a failing lookup cannot turn it back', async () => {
  const folder = tempDir('worker-merged-');
  const lookup = lookupStandIn(folder);
  lookup.merged('feature/a');
  keepMergedAnswersFor(0);
  const project = { id: 'proj', path: folder };
  try {
    assert.equal((await askMerged(project, 'feature/a')).state, 'merged');
    lookup.fail(true);
    assert.equal(peekMerged(project, 'feature/a')?.state, 'merged');
    assert.equal((await askMerged(project, 'feature/a')).state, 'merged');
    assert.equal(lookup.calls().length, 1);
    assert.equal((await askMerged(project, 'feature/b')).state, 'failed', 'companion: the lookup does fail now');
  } finally {
    keepMergedAnswersFor(KEPT_MS);
    cleanup(folder);
  }
});

test('only a few lookups run at once, and all of them are answered', async () => {
  const folder = tempDir('worker-merged-');
  const dir = path.join(folder, '.claude', 'code-platform', 'active');
  fs.mkdirSync(dir, { recursive: true });
  // Each records how many are on while it is.
  fs.writeFileSync(path.join(dir, 'get-merged-pr.sh'), [
    '#!/bin/bash',
    'here="$(dirname "$0")"',
    'mkdir -p "$here/on"',
    ': > "$here/on/$$"',
    'ls "$here/on" | wc -l >> "$here/counts.log"',
    'sleep 1',
    'rm "$here/on/$$"',
    "echo '[]'",
    '',
  ].join('\n'), { mode: 0o755 });
  const project = { id: 'proj', path: folder };
  try {
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => askMerged(project, `feature/n${i}`)));
    assert.deepEqual(answers.map((a) => a.state), Array.from({ length: 12 }, () => 'open'));
    const counts = fs.readFileSync(path.join(dir, 'counts.log'), 'utf8').trim().split(/\s+/).map(Number);
    assert.equal(counts.length, 12);
    assert.ok(Math.max(...counts) <= 4, `at most 4 at once, saw ${Math.max(...counts)}`);
  } finally {
    cleanup(folder);
  }
});

test('a doubted "merged" answer is asked again, and a failed lookup then does not take it back', async () => {
  const folder = tempDir('worker-merged-');
  const lookup = lookupStandIn(folder);
  const project = { id: 'proj', path: folder };
  const head = async () => (await askMerged(project, 'feature/a')).prs?.[0]?.headSha;
  lookup.merged('feature/a', 'older');
  keepMergedAnswersFor(0);
  try {
    assert.equal(await head(), 'older');
    lookup.merged('feature/a', 'newer');
    assert.equal(await head(), 'older', 'companion: a "merged" answer is kept until it is doubted');
    doubtMerged(project, 'feature/a');
    assert.equal(await head(), 'newer');
    assert.equal(lookup.calls().length, 2);

    lookup.fail(true);
    doubtMerged(project, 'feature/a');
    assert.equal(await head(), 'newer');
    assert.equal(peekMerged(project, 'feature/a')?.state, 'merged');
    assert.equal(lookup.calls().length, 3, 'companion: it was asked again, and that lookup failed');
  } finally {
    keepMergedAnswersFor(KEPT_MS);
    cleanup(folder);
  }
});

test('a stop drops the lookups that wait for a turn: they never run', async () => {
  const folder = tempDir('worker-merged-');
  const lookup = lookupStandIn(folder);
  // Slow, so that the first ones are still on when the rest are dropped.
  lookup.slow();
  const project = { id: 'proj', path: folder };
  try {
    const asked = Array.from({ length: 6 }, (_, i) => askMerged(project, `feature/n${i}`));
    dropWaitingLookups();
    const answers = await Promise.all(asked);
    const stopped = { state: 'failed', why: 'the worker is stopping' };
    assert.deepEqual(answers.slice(4), [stopped, stopped]);
    assert.deepEqual(answers.slice(0, 4).map((a) => a.state), ['open', 'open', 'open', 'open']);
    assert.deepEqual([...lookup.calls()].sort(), ['feature/n0', 'feature/n1', 'feature/n2', 'feature/n3']);
  } finally {
    cleanup(folder);
  }
});
