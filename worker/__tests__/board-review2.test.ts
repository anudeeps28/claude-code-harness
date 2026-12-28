// Review round 3: each test reproduces one defect found in the board data story.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import type { Board } from '../lib/board.js';
import { cleanup, makeFolder, tempDir } from './helpers.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const none: ReadonlySet<string> = new Set();

function build(folder: string): Promise<Board> {
  return buildBoard([{ id: 'proj', path: folder }], { now: new Date(NOW), workerRuns: none });
}

function gitAt(folder: string, when: number, args: readonly string[]): string {
  const date = new Date(when).toISOString();
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid'];
  return execFileSync('git', ['-C', folder, ...identity, ...args], { encoding: 'utf8', env }).trim();
}

function commitFile(folder: string, when: number, name: string): string {
  fs.writeFileSync(path.join(folder, name), `${name}\n`);
  gitAt(folder, when, ['add', '-A']);
  gitAt(folder, when, ['commit', '-q', '-m', name]);
  return gitAt(folder, when, ['rev-parse', 'HEAD']);
}

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

test('the date of merge is that of the merge into the base, not an earlier merge of the base into the Feature branch (AC3, defect A)', async () => {
  const parent = tempDir('worker-merge-');
  const folder = makeFolder(parent, 'proj');
  try {
    gitAt(folder, NOW - 6 * DAY, ['init', '-q', '-b', 'main']);
    commitFile(folder, NOW - 6 * DAY, 'base.txt');
    gitAt(folder, NOW - 5 * DAY, ['checkout', '-q', '-b', 'feature/work']);
    const first = commitFile(folder, NOW - 5 * DAY, 'one.txt');
    gitAt(folder, NOW - 4 * DAY, ['checkout', '-q', 'main']);
    commitFile(folder, NOW - 4 * DAY, 'main-change.txt');
    gitAt(folder, NOW - 3 * DAY, ['checkout', '-q', 'feature/work']);
    gitAt(folder, NOW - 3 * DAY, ['merge', '-q', '--no-ff', '-m', 'merge main into feature', 'main']);
    const last = commitFile(folder, NOW - 2 * DAY, 'two.txt');
    gitAt(folder, NOW - 2 * HOUR, ['checkout', '-q', 'main']);
    gitAt(folder, NOW - 2 * HOUR, ['merge', '-q', '--no-ff', '-m', 'merge feature', 'feature/work']);
    const state = [
      '# Feature state — fm', '', 'feature: fm', 'title: Merged feature', 'plan-approved: yes', 'base: main',
      'feature-branch: feature/work', 'phase: shipping', `panel-head: ${first}`, 'gate-shown: yes', '', '## Stories', '',
      `story s1: status=committed title=First blockers= commit=${first} attempts=1`,
      `story s2: status=committed title=Second blockers=s1 commit=${last} attempts=1`, '',
    ].join('\n');
    write(path.join(folder, 'tasks', 'features', 'fm', 'feature-state.md'), state);
    write(path.join(folder, 'tasks', 'features', 'fm', 'progress.log'), `[harness] ts=${new Date(NOW - 2 * DAY).toISOString().replace(/\.\d+Z$/, 'Z')} feature=fm event=pr-opened phase=shipping detail="PR #1"\n`);
    const board = await build(folder);
    const card = board.columns.merged.find((c) => c.fid === 'fm');
    assert.ok(card, `fm is in Merged: ${JSON.stringify(board.counts)}`);
    assert.equal(card.status, 'Merged 2 h ago');
  } finally {
    cleanup(parent);
  }
});

test('a non-ENOENT failure reading tasks/issues is a warning naming it, with a code and no absolute path (AC1, defect B)', async () => {
  const parent = tempDir('worker-issues-file-');
  const folder = makeFolder(parent, 'proj');
  try {
    write(path.join(folder, 'tasks', 'issues'), 'not a folder\n');
    write(path.join(folder, 'tasks', 'features', 'fx', 'feature-state.md'), '# Feature state — fx\n\nfeature: fx\ntitle: X\nplan-approved: no\nbase: main\nphase: planning\ngate-shown: no\n\n## Stories\n\nstory s1: status=pending title=One blockers= attempts=0\n');
    const board = await build(folder);
    assert.equal(board.columns.upNext.some((c) => c.fid === 'fx'), true, 'companion: the board still builds');
    const warning = board.warnings.find((w) => w.includes('tasks/issues'));
    assert.ok(warning, `a warning names tasks/issues: ${JSON.stringify(board.warnings)}`);
    assert.match(warning, /\b[A-Z]{3,}\b/, 'it carries an error code');
    for (const w of board.warnings) assert.ok(!w.includes(parent), `warning leaks a path: ${w}`);
  } finally {
    cleanup(parent);
  }
});
