// The wait for a step to finish listens to its own Feature's files only (lib/step-watch.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { watchStep } from '../lib/step-watch.js';
import type { WatchListener } from '../lib/watch.js';
import { cleanup, tempDir } from './helpers.js';

test('a change to F10 does not make the wait on F1 look; a change to F1 does', () => {
  const project = tempDir('worker-step-watch-');
  const folder = path.join(project, 'tasks', 'features', 'F1');
  fs.mkdirSync(folder, { recursive: true });
  const log = path.join(folder, 'progress.log');
  fs.writeFileSync(log, '');
  let listener: WatchListener = () => assert.fail('nothing has subscribed');
  let steps = 0;
  const stop = watchStep({
    projectDir: project,
    projectId: 'proj',
    fid: 'F1',
    subscribe: (given) => {
      listener = given;
      return () => undefined;
    },
    onStep: () => void (steps += 1),
  });
  try {
    fs.appendFileSync(log, '[harness] ts=2026-12-23T10:00:00Z feature=F1 story=S1 event=step phase=coding detail="code"\n');
    // Both calls are answered before they return, so nothing here waits for the timer's own look.
    listener({ project: 'proj', relPath: 'tasks/features/F10/progress.log' });
    assert.equal(steps, 0, "F10's change is not F1's");
    listener({ project: 'proj', relPath: 'tasks/features/F1/progress.log' });
    assert.equal(steps, 1, 'the line is there to be seen');
  } finally {
    stop();
    cleanup(project);
  }
});
