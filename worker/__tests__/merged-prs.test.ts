// The merge lookups: a "merged" answer stays as long as the worker runs, and only a few lookups run at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { askMerged, keepMergedAnswersFor, KEPT_MS, peekMerged } from '../lib/merged-prs.js';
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
