// The line of the lookups: 4 at once, and one that something waits for goes before the ones nobody waits for (AC7, AC11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { askPrs, peekPrs } from '../lib/branch-prs.js';
import { askMerged, peekMerged } from '../lib/merged-prs.js';
import { cleanup, tempDir } from './helpers.js';
import { isolateHome } from './proof-helpers.js';
import { eventually } from './queue-helpers.js';

isolateHome();

// Both lookup scripts of a project: each call is noted when it begins and is held until its branch is let go.
function heldScripts() {
  const folder = tempDir('worker-line-');
  const dir = path.join(folder, '.claude', 'code-platform', 'active');
  fs.mkdirSync(dir, { recursive: true });
  const lines = ['#!/bin/bash', 'here="$(dirname "$0")"', 'echo "$1" >> "$here/calls.log"',
    'while [ ! -f "$here/go-$1" ]; do sleep 0.05; done', "echo '[]'", ''];
  for (const name of ['get-branch-prs.sh', 'get-merged-pr.sh']) fs.writeFileSync(path.join(dir, name), lines.join('\n'), { mode: 0o755 });
  const log = path.join(dir, 'calls.log');
  return {
    project: { id: 'proj', path: folder },
    calls: (): readonly string[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []),
    go: (branch: string): void => fs.writeFileSync(path.join(dir, `go-${branch}`), ''),
    dispose: (): void => cleanup(folder),
  };
}

test('AC11 a lookup that something waits for goes before the others, and one already in line moves up', async () => {
  const made = heldScripts();
  const { project, calls, go } = made;
  const branches = ['a', 'b', 'c', 'd', 'queued', 'wanted', 'old-queued', 'old-wanted', 'new'];
  const begun = (count: number) => eventually(() => (calls().length === count ? true : undefined), `${count} lookups have begun`);
  try {
    // Four are on; the rest are in line in this order.
    for (const branch of ['a', 'b', 'c', 'd', 'queued', 'wanted']) peekPrs(project, branch);
    peekMerged(project, 'old-queued');
    peekMerged(project, 'old-wanted');
    await begun(4);
    const waited = [askPrs(project, 'wanted'), askMerged(project, 'old-wanted'), askPrs(project, 'new')];
    const next: string[] = [];
    for (const [i, done] of ['a', 'b', 'c', 'd', 'wanted'].entries()) {
      go(done);
      await begun(5 + i);
      next.push(calls()[4 + i] as string);
    }
    assert.deepEqual(next, ['wanted', 'old-wanted', 'new', 'queued', 'old-queued']);
    for (const branch of branches) go(branch);
    await Promise.all(waited);
    assert.deepEqual([...calls()].sort(), [...branches].sort(), 'each branch was asked about once');
  } finally {
    for (const branch of branches) go(branch);
    made.dispose();
  }
});
