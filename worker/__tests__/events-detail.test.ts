// The stamps behind the `detail` event.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import { createStamps } from '../lib/events-detail.js';
import { cleanup } from './helpers.js';
import { PENDING_S1, tempProject } from './sse.js';

test('a review folder that can no longer be looked at counts as a change, as any other file does (AC3)', async () => {
  const folder = tempProject('proj', [PENDING_S1]);
  try {
    const board = await buildBoard([{ id: 'proj', path: folder }], { now: new Date(), workerRuns: new Set() });
    const stamps = createStamps();
    stamps.join(board, true);
    const refresh = { kind: 'project', project: 'proj' } as const;
    assert.deepEqual(stamps.changed(board, refresh), [], 'nothing changed yet');

    // Stood in for, because no file mode does this on Windows.
    const real = fs.lstatSync;
    const refused = mock.method(fs, 'lstatSync', (file: fs.PathLike, options?: fs.StatSyncOptions) => {
      if (path.basename(String(file)) === 'review') throw Object.assign(new Error('refused'), { code: 'EACCES' });
      return real(file, options);
    });
    try {
      assert.deepEqual(stamps.changed(board, refresh), [{ project: 'proj', fid: 'F1' }]);
    } finally {
      refused.mock.restore();
    }
  } finally {
    cleanup(path.dirname(folder));
  }
});
