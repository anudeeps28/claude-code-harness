// The to-do list of the story being built and the Feature's activity, as GET /api/features/<project>/<fid> gives them
// (worker/README.md's Interface, story 6j2VRX4JVGrRFvMR).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { featureDir, startOn, cleanAll } from './detail-helpers.js';
import { runDetail, runRepo, writeState } from './run-screen-helpers.js';
import type { RunDetail } from './run-screen-helpers.js';
import type { Worker } from './helpers.js';

interface Todo {
  readonly title: string;
  readonly items: readonly { readonly label: string; readonly state: string }[];
}

interface Shown extends Record<string, unknown> {
  readonly todo?: Todo | null;
  readonly activity?: readonly unknown[];
}

const shownBy = async (worker: Worker): Promise<Shown> => (await runDetail(worker)) as RunDetail & Shown;

const SIX = ['Write the tests', 'Show them red', 'Write the code', 'Show them green', 'Two reviews', 'Commit'];
const SEVEN = ['Write the interface', ...SIX];

// The lines when the one at `now` is being done.
const items = (labels: readonly string[], now: number) =>
  labels.map((label, at) => ({ label, state: at < now ? 'done' : at === now ? 'now' : 'todo' }));

// Story S1 changes no Interface and story S2 changes one.
const PLAN = [
  '# Plan', '', '## Story #S1 — Add the plan table', '', '**Modules touched:** billing', '**Interface changes:** none', '',
  '## Story #S2 — Meter the usage', '', '**Modules touched:** billing',
  '**Interface changes:** billing — it gives the usage of each account', '', '## Story #S3 — Show the invoice', '',
  '**Modules touched:** billing', '**Interface changes:** none', '',
].join('\n');

const writePlan = (folder: string) => fs.writeFileSync(path.join(featureDir(folder), 'plan.md'), PLAN);

const done = 'status=committed step=done';
const atFirst = (step: string) => [`status=running step=${step}`, 'status=pending', 'status=pending'];
const atSecond = (step: string) => [done, `status=running step=${step}`, 'status=pending'];

test('AC3 the steps from the saved step, seven when the story changes an Interface', async () => {
  const folder = runRepo();
  const build = (stories: readonly string[]) => {
    writeState(folder, { stories });
    writePlan(folder);
  };
  build(atFirst('tests'));
  const { worker, home } = await startOn(folder);
  try {
    const six = ['tests', 'red', 'code', 'green', 'review', 'commit'];
    for (const [now, step] of six.entries()) {
      build(atFirst(step));
      assert.deepEqual((await shownBy(worker)).todo, { title: 'story 1', items: items(SIX, now) }, `six lines at ${step}`);
    }
    for (const [now, step] of ['interface', ...six].entries()) {
      build(atSecond(step));
      assert.deepEqual((await shownBy(worker)).todo, { title: 'story 2', items: items(SEVEN, now) }, `seven lines at ${step}`);
    }
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('AC3 there is no to-do list outside a story', async () => {
  const folder = runRepo();
  writeState(folder, { stories: atFirst('code') });
  writePlan(folder);
  const { worker, home } = await startOn(folder);
  try {
    assert.ok((await shownBy(worker)).todo, 'companion: a story being built has one');
    writeState(folder, { approved: false, phase: 'planning', stories: ['status=pending', 'status=pending', 'status=pending'] });
    writePlan(folder);
    assert.equal((await shownBy(worker)).todo, null, 'before any story');
    writeState(folder, { phase: 'reviewing', stories: [done, done, done] });
    writePlan(folder);
    assert.equal((await shownBy(worker)).todo, null, 'after the last story');
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

const at = (minute: number) => `2026-12-28T10:${String(minute).padStart(2, '0')}:00Z`;
const logLine = (fid: string, minute: number, rest: string) => `[harness] ts=${at(minute)} feature=${fid} ${rest}\n`;

test("AC3 the detail gives this feature's own activity, all of it, oldest first", async () => {
  const folder = runRepo();
  writeState(folder, { stories: atSecond('code') });
  const starts = Array.from({ length: 9 }, (_, i) => logLine('F1', i + 2, 'story=S2 event=story-started phase=coding'));
  fs.writeFileSync(path.join(featureDir(folder), 'progress.log'), [
    logLine('F1', 1, 'event=run-started phase=coding'), ...starts,
    logLine('F1', 30, 'story=S1 event=story-committed phase=coding'),
  ].join(''));
  const other = featureDir(folder, 'F2');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'feature-state.md'), 'feature: F2\ntitle: Another feature\n');
  fs.writeFileSync(path.join(other, 'progress.log'), logLine('F2', 15, 'event=run-started phase=coding'));
  const { worker, home } = await startOn(folder);
  try {
    const event = (minute: number, kind: string, text: string) => ({ ts: at(minute), project: 'proj', fid: 'F1', kind, text });
    assert.deepEqual((await shownBy(worker)).activity, [
      event(1, 'live', 'Usage billing started'),
      ...Array.from({ length: 9 }, (_, i) => event(i + 2, 'live', 'Usage billing started story 2')),
      event(30, 'done', 'Usage billing: story 1 committed'),
    ]);
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('AC3 the story being built now is shown, not a stuck one kept at its old step', async () => {
  const folder = runRepo();
  writeState(folder, { stories: ['status=stuck step=tests', 'status=running step=code', 'status=pending'] });
  writePlan(folder);
  const { worker, home } = await startOn(folder);
  try {
    assert.deepEqual((await shownBy(worker)).todo, { title: 'story 2', items: items(SEVEN, 3) });
    // Skipped, not committed: with no commit in git a story said to be committed counts as still running.
    writeState(folder, { stories: ['status=skipped', 'status=stuck step=code', 'status=pending'] });
    writePlan(folder);
    assert.deepEqual((await shownBy(worker)).todo, { title: 'story 2', items: items(SEVEN, 3) }, 'with none running, the stuck one');
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});
