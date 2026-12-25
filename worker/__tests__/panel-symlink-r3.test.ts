// Panel round 3 (G1-G3): a file or folder that is a symlink, at any level under tasks/, is never followed.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import { readFeatureBytes } from '../lib/feature-file.js';
import { syncPlanVersions } from '../lib/plan-versions.js';
import { cleanup, request, tempDir, tempHome } from './helpers.js';
import { PLAN_TEXT, planProject, startOn, getDetail, featureDir, cleanAll } from './detail-helpers.js';
import { RUNNING_S1, featureState, tempProject } from './sse.js';

// Never a real secret: every target holds this marker string in a temp file or folder.
const MARKER = 'SYMLINK-TARGET-MARKER-9c2e';
const MARKER_PLAN = `# Plan\n\n${MARKER}\n`;
const none: ReadonlySet<string> = new Set();

// true when the link was made; otherwise the error is printed and the test skipped.
function link(t: TestContext, target: string, at: string, type?: 'dir' | 'file'): boolean {
  try {
    fs.symlinkSync(target, at, type);
    return true;
  } catch (error) {
    const why = error as NodeJS.ErrnoException;
    console.log(`symlink case skipped: cannot create a symlink here (${why.code ?? 'ERROR'} ${why.message})`);
    t.skip(`symlink creation failed: ${why.code ?? 'ERROR'} ${why.message}`);
    return false;
  }
}

// Windows refuses to move a folder while a program has something in it open, as the worker or a virus scanner may for
// a moment.
function move(from: string, to: string): void {
  const until = Date.now() + 5000;
  for (;;) {
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM' || Date.now() >= until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

// Moves folder/<rel> to outside/<rel> and puts a symlink in its place. false when the link cannot be made.
function redirect(t: TestContext, folder: string, outside: string, rel: readonly string[]): boolean {
  const from = path.join(folder, ...rel);
  const to = path.join(outside, ...rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  move(from, to);
  return link(t, to, from, 'dir');
}

const LEVELS: ReadonlyArray<readonly string[]> = [['tasks'], ['tasks', 'features']];

// ---- G1: the shared reader, behaviour only (the race itself cannot be tested deterministically) ----

test('the shared reader treats a symlink as missing and names it in a warning (G1)', (t) => {
  const outside = tempDir('worker-link-target-');
  try {
    const target = path.join(outside, 'target.md');
    fs.writeFileSync(target, MARKER_PLAN);
    const at = path.join(outside, 'plan.md');
    if (!link(t, target, at, 'file')) return;
    const read = readFeatureBytes(at, 'plan.md');
    assert.equal(read.bytes, null, 'no bytes are read through a symlink');
    assert.ok(read.warning?.includes('plan.md') && read.warning.includes('symbolic link'), `the warning names the file: ${read.warning}`);
    // Companion: a regular file is read.
    fs.writeFileSync(target, MARKER_PLAN);
    assert.equal(readFeatureBytes(target, 'target.md').bytes?.toString('utf8'), MARKER_PLAN, 'companion: a regular file is read');
  } finally {
    cleanup(outside);
  }
});

// ---- G2: parent folders and the story folder are never followed ----

for (const level of LEVELS) {
  const name = level.join('/');

  test(`${name} that is a symlink: the detail serves nothing from it (G2)`, async (t) => {
    const folder = planProject({ ignored: true, gate: true });
    const outside = tempDir('worker-link-target-');
    const home = tempHome();
    try {
      const { worker } = await startOn(folder, home);
      try {
        // Companion: before the swap the Feature is served.
        assert.equal((await getDetail(worker)).plan.text, PLAN_TEXT, 'companion: F1 is served before the swap');
        if (!redirect(t, folder, outside, level)) return;
        fs.writeFileSync(path.join(outside, 'tasks', 'features', 'F1', 'plan.md'), MARKER_PLAN);
        const reply = await request(worker.port, 'GET', '/api/features/proj/F1');
        assert.equal(reply.text.includes(MARKER), false, `the text behind ${name} is not served (status ${reply.status})`);
      } finally {
        await worker.stop();
      }
    } finally {
      cleanAll(folder, home);
      cleanup(outside);
    }
  });

  test(`${name} that is a symlink: the board shows no card from it, with a warning (G2)`, async (t) => {
    const folder = tempProject('proj', [RUNNING_S1]);
    const outside = tempDir('worker-link-target-');
    try {
      const project = { id: 'proj', path: folder };
      const now = new Date('2026-12-10T10:01:00Z');
      const before = await buildBoard([project], { now, workerRuns: none });
      assert.equal(Object.values(before.columns).flat().some((c) => c.fid === 'F1'), true, 'companion: F1 has a card before the swap');
      if (!redirect(t, folder, outside, level)) return;
      const board = await buildBoard([project], { now, workerRuns: none });
      assert.deepEqual([...Object.values(board.columns).flat(), ...board.completed].map((c) => c.fid), [], `no card comes from ${name}`);
      assert.ok(board.warnings.some((w) => w.includes('tasks')), `a warning names the symlinked folder: ${JSON.stringify(board.warnings)}`);
    } finally {
      cleanup(path.dirname(folder), outside);
    }
  });

  test(`${name} that is a symlink: the sync writes nothing through it (G2)`, async (t) => {
    const folder = planProject({ ignored: true, gate: true });
    const outside = tempDir('worker-link-target-');
    try {
      if (!redirect(t, folder, outside, level)) return;
      const realFeature = path.join(outside, 'tasks', 'features', 'F1');
      assert.ok(fs.existsSync(path.join(realFeature, 'plan.md')), 'companion: the target holds the Feature');
      await syncPlanVersions(folder, 'F1');
      assert.deepEqual(fs.readdirSync(realFeature).filter((n) => /^plan\.v\d+\.md$/.test(n)), [], `no plan copy is written through ${name}`);
    } finally {
      cleanup(path.dirname(folder));
      cleanup(outside);
    }
  });
}

test('tasks/stories/<sid> that is a symlink: its phase.md is not read (G2)', async (t) => {
  const folder = tempProject('proj', [RUNNING_S1]);
  const outside = tempDir('worker-link-target-');
  try {
    const project = { id: 'proj', path: folder };
    const now = new Date('2026-12-10T10:01:00Z');
    const marker = `schemaVersion: 1\nphase: coding\nrole: builder\nupdated: 2026-12-10T10:00:30Z\nskill: implement\ndetail: ${MARKER}\n`;
    const realStory = path.join(outside, 'S1');
    fs.mkdirSync(realStory);
    fs.writeFileSync(path.join(realStory, 'phase.md'), marker);
    const stories = path.join(folder, 'tasks', 'stories');
    fs.mkdirSync(stories, { recursive: true });
    // Companion: a real story folder with the same marker makes the Feature fresh ("Building").
    fs.mkdirSync(path.join(stories, 'S1'));
    fs.writeFileSync(path.join(stories, 'S1', 'phase.md'), marker);
    const real = await buildBoard([project], { now, workerRuns: none });
    assert.match(real.columns.running[0]?.status ?? '', /^Building/, 'companion: a real marker counts as activity');
    fs.rmSync(path.join(stories, 'S1'), { recursive: true });
    if (!link(t, realStory, path.join(stories, 'S1'), 'dir')) return;
    const board = await buildBoard([project], { now, workerRuns: none });
    assert.equal(board.columns.running[0]?.status, 'No new step recorded', 'a marker behind a symlinked story folder is not activity');
  } finally {
    cleanup(path.dirname(folder), outside);
  }
});

// ---- G3: heartbeat, claim.md and a symlinked Feature folder ----

test('a symlinked heartbeat is ignored and a warning names heartbeat (G3)', async (t) => {
  const folder = tempProject('proj', [RUNNING_S1]);
  const outside = tempDir('worker-link-target-');
  try {
    const project = { id: 'proj', path: folder };
    const beat = path.join(featureDir(folder), 'heartbeat');
    const target = path.join(outside, 'beat');
    fs.writeFileSync(target, MARKER);
    // Companion: a regular heartbeat made now is a sign of life.
    fs.writeFileSync(beat, 'x');
    const now = new Date();
    const live = await buildBoard([project], { now, workerRuns: none });
    assert.match(live.columns.running[0]?.status ?? '', /^Building/, 'companion: a regular heartbeat counts');
    fs.rmSync(beat);
    if (!link(t, target, beat, 'file')) return;
    const board = await buildBoard([project], { now, workerRuns: none });
    assert.equal(board.columns.running[0]?.status, 'No new step recorded', "the symlink target's mtime is not used");
    assert.ok(board.warnings.some((w) => w.includes('heartbeat')), `a warning names heartbeat: ${JSON.stringify(board.warnings)}`);
  } finally {
    cleanup(path.dirname(folder), outside);
  }
});

test('a symlinked claim.md is ignored and a warning names claim.md (G3)', async (t) => {
  const folder = tempProject('proj', [RUNNING_S1]);
  const outside = tempDir('worker-link-target-');
  try {
    const project = { id: 'proj', path: folder };
    const now = new Date('2026-12-10T10:01:00Z');
    const target = path.join(outside, 'claim.md');
    fs.writeFileSync(target, `claimed: 2026-12-10T10:00:30Z\n${MARKER}\n`);
    if (!link(t, target, path.join(featureDir(folder), 'claim.md'), 'file')) return;
    const board = await buildBoard([project], { now, workerRuns: none });
    assert.ok(board.warnings.some((w) => w.includes('claim.md')), `a warning names claim.md: ${JSON.stringify(board.warnings)}`);
    assert.equal(board.columns.running[0]?.status, 'No new step recorded', 'the claim time behind a symlink is not activity');
  } finally {
    cleanup(path.dirname(folder), outside);
  }
});

test('a symlinked Feature folder gives a board warning naming it (G3)', async (t) => {
  const folder = tempProject('proj', [RUNNING_S1]);
  const outside = tempDir('worker-link-target-');
  try {
    const project = { id: 'proj', path: folder };
    const realDir = path.join(outside, 'F2');
    fs.mkdirSync(realDir);
    fs.writeFileSync(path.join(realDir, 'feature-state.md'), featureState([RUNNING_S1]).replace(/F1/g, 'F2'));
    if (!link(t, realDir, path.join(folder, 'tasks', 'features', 'F2'), 'dir')) return;
    const board = await buildBoard([project], { now: new Date('2026-12-10T10:01:00Z'), workerRuns: none });
    const cards = Object.values(board.columns).flat();
    assert.deepEqual(cards.map((c) => c.fid), ['F1'], 'companion: F1 has its card and the linked F2 has none');
    assert.ok(board.warnings.some((w) => w.includes('F2')), `a warning names F2: ${JSON.stringify(board.warnings)}`);
  } finally {
    cleanup(path.dirname(folder), outside);
  }
});

// ---- Round 4 K1: tasks/issues and the issue files are never followed ----

function issueText(title: string): string {
  return `---\ntitle: ${title}\nstate: open\ntype: Feature\n---\nbody\n`;
}

function allTitles(board: Awaited<ReturnType<typeof buildBoard>>): string[] {
  return [...Object.values(board.columns).flat(), ...board.completed].map((c) => c.title);
}

async function issueBoard(folder: string) {
  return buildBoard([{ id: 'proj', path: folder }], { now: new Date('2026-12-10T10:01:00Z'), workerRuns: none });
}

function issueProject(): string {
  const folder = tempProject('proj', [RUNNING_S1]);
  fs.mkdirSync(path.join(folder, 'tasks', 'issues'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'tasks', 'issues', '1.md'), issueText('Plain issue'));
  return folder;
}

test('a plain tasks/issues still gives its card (K1 companion)', async () => {
  const folder = issueProject();
  try {
    const board = await issueBoard(folder);
    assert.ok(allTitles(board).includes('Plain issue'), `the plain issue has a card: ${JSON.stringify(allTitles(board))}`);
  } finally {
    cleanup(path.dirname(folder));
  }
});

for (const level of [['tasks'], ['tasks', 'issues']] as const) {
  const name = level.join('/');
  test(`${name} that is a symlink: the board shows no issue card from it, with a warning (K1)`, async (t) => {
    const folder = issueProject();
    const outside = tempDir('worker-link-target-');
    try {
      // Companion: the issue has a card before the swap.
      assert.ok(allTitles(await issueBoard(folder)).includes('Plain issue'), 'companion: the issue has a card before the swap');
      if (!redirect(t, folder, outside, level)) return;
      fs.writeFileSync(path.join(outside, 'tasks', 'issues', '1.md'), issueText(MARKER));
      const board = await issueBoard(folder);
      assert.equal(allTitles(board).some((title) => title.includes(MARKER) || title === 'Plain issue'), false, `no issue card comes from ${name}: ${JSON.stringify(allTitles(board))}`);
      assert.ok(board.warnings.some((w) => w.includes('issues') || w.includes('tasks')), `a warning names the symlinked folder: ${JSON.stringify(board.warnings)}`);
    } finally {
      cleanup(path.dirname(folder), outside);
    }
  });
}

test('tasks/issues/2.md that is a symlink: no card, a warning naming 2.md (K1)', async (t) => {
  const folder = issueProject();
  const outside = tempDir('worker-link-target-');
  try {
    const target = path.join(outside, 'two.md');
    fs.writeFileSync(target, issueText(MARKER));
    if (!link(t, target, path.join(folder, 'tasks', 'issues', '2.md'), 'file')) return;
    const board = await issueBoard(folder);
    assert.ok(allTitles(board).includes('Plain issue'), 'companion: the regular issue 1.md has its card');
    assert.equal(allTitles(board).some((title) => title.includes(MARKER)), false, 'no card comes from the symlinked issue file');
    assert.ok(board.warnings.some((w) => w.includes('2.md')), `a warning names 2.md: ${JSON.stringify(board.warnings)}`);
  } finally {
    cleanup(path.dirname(folder), outside);
  }
});
