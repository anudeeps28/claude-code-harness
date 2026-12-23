// Review round 1: each test reproduces one defect found in the board data story. Names carry the criterion id and the defect number.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import type { Board, BoardCard } from '../lib/board.js';
import { isAncestor } from '../lib/readers/git.js';
import { readFeatureState } from '../lib/readers/feature-state.js';
import { FIXTURE_TIME, cleanup, copyFixture, fixturesDir, git, gitFixtureProject, tempDir } from './helpers.js';

const T0 = Date.parse(FIXTURE_TIME);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const none: ReadonlySet<string> = new Set();
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');

function allCards(board: Board): BoardCard[] {
  return [...Object.values(board.columns).flat(), ...board.completed];
}

function build(folder: string, id: string, nowMs: number, runs: ReadonlySet<string> = none): Promise<Board> {
  return buildBoard([{ id, path: folder }], { now: new Date(nowMs), workerRuns: runs });
}

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function marker(updated: string, feature: string, phase = 'coding'): string {
  return ['schemaVersion: 1', `phase: ${phase}`, 'role: builder', `updated: ${updated}`, 'skill: implement', 'detail: step', `feature: ${feature}`, ''].join('\n');
}

// A planning copy of the up-next fixture: all stories pending, plan not approved.
function planningProject(gateShown: boolean): string {
  const folder = copyFixture('up-next', 'plan');
  const file = path.join(folder, 'tasks', 'features', 'fup', 'feature-state.md');
  const text = fs.readFileSync(file, 'utf8').replace('plan-approved: yes', 'plan-approved: no').replace('gate-shown: yes', `gate-shown: ${gateShown ? 'yes' : 'no'}`);
  fs.writeFileSync(file, text);
  return folder;
}

function stateText(fid: string, title: string, stories: string): string {
  return `# Feature state — ${fid}\n\nfeature: ${fid}\ntitle: ${title}\nplan-approved: no\nbase: main\nphase: planning\ngate-shown: no\n\n## Stories\n\n${stories}\n`;
}

function issue(id: string, title: string, blockedBy: string, type = 'Feature'): string {
  return `---\nid: ${id}\ntitle: ${title}\nstate: open\nlabels: [x]\ntype: ${type}\nblocked_by: [${blockedBy}]\n---\n\nBody.\n`;
}

test('Merged N ago and the move to completed come from git, not the progress.log (AC3, defect 1)', async () => {
  // The merge commit is dated FIXTURE_TIME; the log's last line is 2 days (today case) or 1 day 23 h (old case) different.
  const today = gitFixtureProject('merged-today', true);
  const old = gitFixtureProject('merged-old', true);
  try {
    const a = await build(today.folder, 'merged-today', T0 + 2 * HOUR);
    const card = a.columns.merged.find((c) => c.fid === 'fdone');
    assert.ok(card, `fdone is in Merged: ${JSON.stringify(a.columns.merged)}`);
    assert.equal(card.status, 'Merged 2 h ago');
    const b = await build(old.folder, 'merged-old', T0 + 3 * 24 * HOUR);
    assert.equal(b.completed.filter((c) => c.fid === 'fold').length, 1, 'merged 3 days ago by git: Completed');
    assert.equal(b.columns.merged.length, 0);
  } finally {
    cleanup(path.dirname(today.folder), path.dirname(old.folder));
  }
});

test('a commit merged only on origin/main counts as merged when local main is behind (AC3, defect 2)', async () => {
  const origin = gitFixtureProject('merged-today', true);
  const parent = tempDir('worker-clone-');
  const clone = path.join(parent, 'clone');
  try {
    execFileSync('git', ['clone', '-q', origin.folder, clone]);
    git(clone, ['reset', '-q', '--hard', 'HEAD~1']);
    assert.notEqual(git(clone, ['rev-parse', 'main']), git(origin.folder, ['rev-parse', 'main']), 'local main is behind origin/main');
    assert.equal(git(clone, ['rev-parse', 'origin/main']), git(origin.folder, ['rev-parse', 'main']), 'origin/main has the merge');
    assert.equal(await isAncestor(clone, origin.sha, 'main'), true);
    const file = path.join(clone, 'tasks', 'features', 'fdone', 'feature-state.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('@SHA@').join(origin.sha));
    const board = await build(clone, 'clone', T0 + 2 * HOUR);
    assert.equal(board.columns.merged.filter((c) => c.fid === 'fdone').length, 1, `columns: ${JSON.stringify(board.counts)}`);
  } finally {
    cleanup(path.dirname(origin.folder), parent);
  }
});

test('a Feature still being planned in a terminal stays in Up next or Needs you, never Running (AC3, defect 3)', async () => {
  const now = T0 + 5 * MINUTE;
  const fresh = iso(now - 2 * MINUTE);
  const folders: string[] = [];
  try {
    for (const gate of [false, true]) {
      const folder = planningProject(gate);
      folders.push(path.dirname(folder));
      write(path.join(folder, 'tasks', 'features', 'fup', 'progress.log'), `[harness] ts=${fresh} feature=fup event=phase phase=planning\n`);
      write(path.join(folder, 'tasks', 'features', 'fup', 'phase.md'), marker(fresh, 'fup', 'planning'));
      const board = await build(folder, 'plan', now);
      assert.equal(board.columns.running.length, 0, `gate shown ${gate}: a planning Feature is not Running`);
      const where = gate ? board.columns.needsYou : board.columns.upNext;
      assert.equal(where.length, 1, `gate shown ${gate}: one card in ${gate ? 'needsYou' : 'upNext'}`);
      assert.equal(where[0]?.status, gate ? 'Plan gate' : 'Planning');
    }
  } finally {
    cleanup(...folders);
  }
});

test('a Feature folder with no feature-state.md is Planning; an unreadable one is a warning (AC3, defect 4)', async () => {
  const project = tempDir('worker-nostate-');
  try {
    write(path.join(project, 'tasks', 'features', 'fplan', 'plan.md'), '# Plan\n');
    const board = await build(project, 'nostate', T0);
    const cards = allCards(board);
    assert.equal(cards.length, 1, 'one card for the folder');
    assert.equal(board.columns.upNext.length, 1);
    assert.equal(board.columns.upNext[0]?.fid, 'fplan');
    assert.equal(board.columns.upNext[0]?.status, 'Planning');
  } finally {
    cleanup(project);
  }
  const folder = copyFixture('up-next', 'broken');
  try {
    const file = path.join(folder, 'tasks', 'features', 'fup', 'feature-state.md');
    fs.rmSync(file);
    fs.mkdirSync(file);
    const board = await build(folder, 'broken', T0);
    assert.equal(board.warnings.length, 1, `warnings: ${JSON.stringify(board.warnings)}`);
    assert.match(board.warnings[0] ?? '', /fup/);
  } finally {
    cleanup(path.dirname(folder));
  }
});

test('a fresh heartbeat or claim keeps a run with an old log and marker from being stale (AC4, defect 5)', async () => {
  const now = T0 + 45 * MINUTE;
  const folders: string[] = [];
  try {
    const quiet = copyFixture('stale', 'stale');
    folders.push(path.dirname(quiet));
    assert.equal((await build(quiet, 'stale', now)).columns.running[0]?.stale, true, 'companion: with no heartbeat the run is stale');

    const heartbeat = copyFixture('stale', 'stale');
    folders.push(path.dirname(heartbeat));
    const beat = path.join(heartbeat, 'tasks', 'features', 'fstale', 'heartbeat');
    write(beat, '');
    fs.utimesSync(beat, new Date(now - 5 * MINUTE), new Date(now - 5 * MINUTE));
    const a = await build(heartbeat, 'stale', now);
    assert.equal(a.columns.running[0]?.stale, false, 'a heartbeat 5 min old is activity');

    const claimed = copyFixture('stale', 'stale');
    folders.push(path.dirname(claimed));
    write(path.join(claimed, 'tasks', 'features', 'fstale', 'claim.md'), `session: s1\nclaimed: ${iso(now - 5 * MINUTE)}\n`);
    const b = await build(claimed, 'stale', now);
    assert.equal(b.columns.running[0]?.stale, false, 'a claim 5 min old is activity');
  } finally {
    cleanup(...folders);
  }
});

test('a started Feature with no log lines and no markers is stale, not live (AC4, defect 6)', async () => {
  const folder = copyFixture('stale', 'quiet');
  try {
    const dir = path.join(folder, 'tasks', 'features', 'fstale');
    for (const f of ['progress.log', 'phase.md']) fs.rmSync(path.join(dir, f));
    fs.rmSync(path.join(folder, 'tasks', 'stories'), { recursive: true });
    const file = path.join(dir, 'feature-state.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('status=running step=code', 'status=pending'));
    const board = await build(folder, 'quiet', T0 + 5 * MINUTE);
    assert.equal(board.columns.running.length, 1, 'it has a committed story, so it stays in Running');
    assert.equal(board.columns.running[0]?.stale, true);
  } finally {
    cleanup(path.dirname(folder));
  }
});

test('tracker-only and planning cards are not read-only; a running terminal Feature is (AC2, defect 7)', async () => {
  const tracker = await build(path.join(fixturesDir, 'tracker-only'), 'tracker-only', T0 + 5 * MINUTE);
  const trackerCards = tracker.columns.upNext.filter((c) => c.fid === '7' || c.fid === '13');
  assert.equal(trackerCards.length, 2, 'companion: the tracker cards are there');
  for (const c of trackerCards) {
    assert.equal(c.readOnly, false, `tracker card ${c.fid}`);
    assert.equal(c.readOnlyReason, null);
  }
  const folder = planningProject(false);
  try {
    const planning = await build(folder, 'plan', T0 + 5 * MINUTE);
    assert.equal(planning.columns.upNext[0]?.fid, 'fup');
    assert.equal(planning.columns.upNext[0]?.readOnly, false);
    assert.equal(planning.columns.upNext[0]?.readOnlyReason, null);
  } finally {
    cleanup(path.dirname(folder));
  }
  const running = await build(path.join(fixturesDir, 'running-terminal'), 'running-terminal', T0 + 5 * MINUTE);
  assert.equal(running.columns.running[0]?.readOnly, true);
  assert.equal(running.columns.running[0]?.readOnlyReason, 'started in a terminal');
});

test('a warning for an unreadable file carries no absolute path (AC5, defect 8)', async (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) {
    t.skip('file permissions cannot make a file unreadable here (Windows or root)');
    return;
  }
  const folder = copyFixture('question', 'question');
  const file = path.join(folder, 'tasks', 'features', 'fques', 'questions.json');
  try {
    fs.chmodSync(file, 0);
    const board = await build(folder, 'question', T0 + 5 * MINUTE);
    assert.ok(board.warnings.length >= 1, 'companion: the unreadable file is reported');
    assert.match(board.warnings.join('\n'), /questions\.json/);
    for (const w of board.warnings) assert.ok(!w.includes(folder) && !w.includes(path.dirname(folder)), `warning leaks a path: ${w}`);
  } finally {
    fs.chmodSync(file, 0o644);
    cleanup(path.dirname(folder));
  }
});

test("a story phase.md naming another Feature is not this Feature's activity (AC4, defect 9)", async () => {
  const now = T0 + 45 * MINUTE;
  const folders: string[] = [];
  try {
    const own = copyFixture('stale', 'stale');
    folders.push(path.dirname(own));
    write(path.join(own, 'tasks', 'stories', 's2', 'phase.md'), marker(iso(now - 5 * MINUTE), 'fstale'));
    assert.equal((await build(own, 'stale', now)).columns.running[0]?.stale, false, 'companion: its own fresh marker counts');

    const other = copyFixture('stale', 'stale');
    folders.push(path.dirname(other));
    write(path.join(other, 'tasks', 'stories', 's2', 'phase.md'), marker(iso(now - 5 * MINUTE), 'fother'));
    const board = await build(other, 'stale', now);
    assert.equal(board.columns.running[0]?.stale, true, 'another Feature\'s marker is ignored');
  } finally {
    cleanup(...folders);
  }
});

test('a symlinked tracker item is skipped and an unreadable one is a warning (AC1, defect 10)', async (t) => {
  const folder = copyFixture('tracker-only', 'tracker-only');
  const outside = tempDir('worker-outside-');
  try {
    fs.mkdirSync(path.join(folder, 'tasks', 'issues', '51.md'));
    const dirBoard = await build(folder, 'tracker-only', T0 + 5 * MINUTE);
    assert.ok(dirBoard.columns.upNext.some((c) => c.fid === '7'), 'companion: the readable items are still there');
    assert.ok(dirBoard.warnings.some((w) => w.includes('51')), `an unreadable item is reported: ${JSON.stringify(dirBoard.warnings)}`);

    write(path.join(outside, 'secret.md'), issue('50', 'Linked item', ''));
    try {
      fs.symlinkSync(path.join(outside, 'secret.md'), path.join(folder, 'tasks', 'issues', '50.md'));
    } catch (error) {
      console.log(`symlink case skipped: cannot create a symlink here (${(error as Error).message})`);
      const why = error as NodeJS.ErrnoException;
      t.skip(`symlink creation failed: ${why.code ?? 'ERROR'} ${why.message}`);
      return;
    }
    const board = await build(folder, 'tracker-only', T0 + 5 * MINUTE);
    assert.ok(board.columns.upNext.some((c) => c.fid === '7'));
    assert.equal(allCards(board).some((c) => c.fid === '50'), false, 'a symlinked item is not read');
  } finally {
    cleanup(path.dirname(folder), outside);
  }
});

test('a Feature folder waits on an unmerged blocker named by its tracker item (AC6, defect 11)', async () => {
  const project = tempDir('worker-blocked-folder-');
  try {
    const story = 'story s1: status=pending title=One blockers= attempts=0';
    // Feature 30 waits on 31 (an open tracker Feature with no folder).
    write(path.join(project, 'tasks', 'features', '30', 'feature-state.md'), stateText('30', 'Folder waiting', story));
    write(path.join(project, 'tasks', 'issues', '30.md'), issue('30', 'Folder waiting', '31'));
    write(path.join(project, 'tasks', 'issues', '31.md'), issue('31', 'Base feature', ''));
    // Feature 33 waits on 32, which has no item file but a running folder.
    write(path.join(project, 'tasks', 'features', '33', 'feature-state.md'), stateText('33', 'Second waiting', story));
    write(path.join(project, 'tasks', 'issues', '33.md'), issue('33', 'Second waiting', '32'));
    const running = stateText('32', 'Running blocker', 'story s1: status=running title=One blockers= attempts=1').replace('plan-approved: no', 'plan-approved: yes');
    write(path.join(project, 'tasks', 'features', '32', 'feature-state.md'), running);
    write(path.join(project, 'tasks', 'features', '32', 'progress.log'), `[harness] ts=${iso(T0)} feature=32 event=story-started phase=coding\n`);
    const board = await build(project, 'blocked-folder', T0 + 5 * MINUTE);
    const byFid = new Map(board.columns.upNext.map((c) => [c.fid, c]));
    assert.equal(byFid.get('30')?.status, 'Starts after Base feature is merged');
    assert.equal(byFid.get('33')?.status, 'Starts after Running blocker is merged');
  } finally {
    cleanup(project);
  }
});

test('a repeated feature-state.md header key takes the first value (AC7, defect 12)', () => {
  const state = readFeatureState('feature: fx\ntitle: First\ntitle: Second\nplan-approved: yes\nplan-approved: no\n\n## Stories\n');
  assert.equal(state.header['title'], 'First');
  assert.equal(state.header['plan-approved'], 'yes');
  assert.equal(state.header['feature'], 'fx', 'companion: the other keys are read');
});
