// Panel findings F2 (git never runs a project's textconv driver) and F5 (one branch-name rule on the board and the detail).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildBoard } from '../lib/board.js';
import type { Board } from '../lib/board.js';
import { branchChanges } from '../lib/git.js';
import { isAncestor } from '../lib/readers/git.js';
import { FIXTURE_TIME, cleanup, git, gitFixtureProject, tempDir, tempRepoWithBranch } from './helpers.js';

const T0 = Date.parse(FIXTURE_TIME);

function posix(file: string): string {
  return file.split(path.sep).join('/');
}

test('the Feature detail never runs a textconv driver from the project config (18.x, panel F2)', async () => {
  const repo = tempRepoWithBranch({ '.gitattributes': '* diff=x\n' }, false);
  const scripts = tempDir('worker-textconv-');
  try {
    const marker = path.join(scripts, 'ran.txt');
    const script = path.join(scripts, 'convert.js');
    fs.writeFileSync(script, `const fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(marker)}, 'ran');\nprocess.stdout.write(fs.readFileSync(process.argv[2]));\n`);
    git(repo.folder, ['config', 'diff.x.textconv', `"${posix(process.execPath)}" "${posix(script)}"`]);

    // Companion: a plain `git diff` of the same range does run the driver, so the setup really triggers it.
    execFileSync('git', ['-C', repo.folder, 'diff', '--no-color', 'main...feature/work'], { encoding: 'utf8' });
    assert.ok(fs.existsSync(marker), 'companion: a default git diff runs the textconv driver');
    fs.rmSync(marker);

    const result = await branchChanges(repo.folder, 'main', 'feature/work');
    assert.ok(result.changes, 'the branch has changes');
    assert.match(result.changes.patch, /work\.txt/, 'companion: the patch is still produced');
    assert.equal(fs.existsSync(marker), false, 'the project\'s textconv command ran during the detail');
  } finally {
    cleanup(path.dirname(repo.folder), scripts);
  }
});

// Names the detail path refuses (git.ts isBranchName). The board path must refuse each the same way.
const REFUSED = ['HEAD', 'a..b', '-x', 'a@{1}'];

function boardOf(folder: string, id: string): Promise<Board> {
  return buildBoard([{ id, path: folder }], { now: new Date(T0 + 2 * 60 * 60 * 1000), workerRuns: new Set() });
}

test('a base name the detail refuses is refused on the board too, with a warning (20.x, panel F5)', async () => {
  const control = gitFixtureProject('merged-today', true);
  try {
    const ok = await boardOf(control.folder, 'merged-today');
    assert.ok(ok.columns.merged.some((c) => c.fid === 'fdone'), 'companion: with base main the Feature is merged');
    assert.equal(await isAncestor(control.folder, control.sha, 'main'), true, 'companion: the sha is on main');
  } finally {
    cleanup(path.dirname(control.folder));
  }
  for (const base of REFUSED) {
    const project = gitFixtureProject('merged-today', true);
    try {
      const file = path.join(project.folder, 'tasks', 'features', 'fdone', 'feature-state.md');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('base: main', `base: ${base}`));
      assert.equal((await branchChanges(project.folder, base, 'feature/work')).changes, null, `${base}: the detail path refuses it`);
      assert.equal(await isAncestor(project.folder, project.sha, base), false, `${base}: the board's ancestor check refuses it`);
      const board = await boardOf(project.folder, 'merged-today');
      assert.equal(board.columns.merged.some((c) => c.fid === 'fdone'), false, `${base}: the Feature is not placed as merged`);
      assert.ok(board.columns.inPr.some((c) => c.fid === 'fdone'), `${base}: companion: the Feature is still on the board, in PR`);
      assert.ok(board.warnings.some((w) => w.includes(base)), `${base}: a warning names the refused base: ${JSON.stringify(board.warnings)}`);
    } finally {
      cleanup(path.dirname(project.folder));
    }
  }
});
