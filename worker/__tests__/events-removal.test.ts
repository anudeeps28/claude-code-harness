// A project removed while a board for the event stream is being built gets no event afterwards (AC4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findOnPath, resetGitPathCache } from '../lib/git.js';
import { startServer } from '../lib/server.js';
import { cleanup, request, tempDir, tempHome, useToken } from './helpers.js';
import { featureState, featureStatePath, now, openEvents, tempProject, waitFor, writeProjectsFile, RUNNING_S1, PENDING_S1 } from './sse.js';
import type { SseClient, SseFrame } from './sse.js';

// A `git` that keeps a reading of the branches of a folder with a file `hold` waiting until the file is gone, and says
// with a file `held` that one waits. A shell script cannot stand in for git.exe.
function heldGit(): () => void {
  const real = findOnPath(['git'], process.env.PATH ?? '') as string;
  const bin = tempDir('worker-git-');
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    'case "$*" in *for-each-ref*)',
    '  if [ -f "$2/hold" ]; then : > "$2/held"; while [ -f "$2/hold" ]; do sleep 0.02; done; fi;;',
    'esac',
    `exec '${real}' "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  resetGitPathCache();
  return () => {
    process.env.PATH = before;
    resetGitPathCache();
    cleanup(bin);
  };
}

const hold = (folder: string): void => fs.writeFileSync(path.join(folder, 'hold'), '');
const release = (folder: string): void => fs.rmSync(path.join(folder, 'hold'), { force: true });
const isHeld = (folder: string): true | undefined => (fs.existsSync(path.join(folder, 'held')) ? true : undefined);
const about = (frame: SseFrame, id: string): boolean => (frame.data as { project?: string }).project === id;

test('a project removed while a board is being built gets no event from it (AC4)', { skip: process.platform === 'win32' }, async () => {
  const home = tempHome();
  const kept = tempProject('proja', [PENDING_S1]);
  const removed = tempProject('projc', [PENDING_S1]);
  writeProjectsFile(home, [{ id: 'proja', path: kept }, { id: 'projc', path: removed }]);
  const restore = heldGit();
  // No refresh of its own: only the writes below have a board built.
  const server = await startServer({ home, port: 0, timings: { catchUpMs: [] } });
  useToken(server.port, home);
  let client: SseClient | undefined;
  try {
    client = await openEvents(server.port);
    const open = client;
    await waitFor(() => open.parser.frames[0], 3000, 'the board greeting');
    // Timing is the criterion: the OS watch needs a moment to be live.
    await new Promise((r) => setTimeout(r, 600));
    // The board that is built for this write has read projc's files and waits for its branches.
    hold(removed);
    const started = now();
    fs.writeFileSync(featureStatePath(removed), featureState([RUNNING_S1]));
    await waitFor(() => isHeld(removed), 5000, 'a board is being built');
    // The board that is built after the removal waits too, so that the older one is done first.
    hold(kept);
    assert.equal((await request(server.port, 'DELETE', '/api/projects/projc')).status, 204);
    await waitFor(() => isHeld(kept), 5000, 'the board after the removal is being built');
    release(removed);
    // Timing is the criterion: what the older board would send, it sends within this window.
    await new Promise((r) => setTimeout(r, 1000));
    release(kept);
    await waitFor(() => open.parser.frames.find((f) => f.at >= started && f.event === 'board'), 5000, 'the board without projc');
    // Timing is the criterion: an absence needs a window, past the debounce.
    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual(open.parser.frames.filter((f) => f.at >= started && f.event !== 'board' && about(f, 'projc')), []);
  } finally {
    release(kept);
    release(removed);
    client?.close();
    await server.close();
    restore();
    cleanup(home, path.dirname(kept), path.dirname(removed));
  }
});
