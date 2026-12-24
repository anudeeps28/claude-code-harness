import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildBoard } from '../lib/board.js';
import { cleanup, repoRoot, request, tempDir } from './helpers.js';
import { runProject, startRig } from './run-helpers.js';
import { RUNNING_S1 } from './sse.js';

// The state file is written by /implement's own feature-state.js (a Callable part of its Interface), never by hand.
const featureStateScript = path.join(repoRoot, 'skills', 'implement', 'bin', 'feature-state.js');

function featureState(root: string, args: readonly string[]): void {
  execFileSync(process.execPath, [featureStateScript, ...args, '--root', root], { encoding: 'utf8' });
}

test('a terminal-started run shows as running, read-only (AC2)', async () => {
  const project = tempDir('worker-terminal-run-');
  try {
    const stories = [
      { id: 's1', title: 'First story', state: 'open', blockers: [] },
      { id: 's2', title: 'Second story', state: 'open', blockers: ['s1'] },
    ];
    fs.writeFileSync(path.join(project, 'stories.json'), JSON.stringify(stories));
    featureState(project, ['init', '--feature', 'fterm', '--title', 'Terminal run', '--stories', path.join(project, 'stories.json'), '--repo-name', 'proj', '--base', 'main']);
    featureState(project, ['set', '--feature', 'fterm', 'gate-shown=yes']);
    // plan-approved=yes is written only by approve (set refuses it); with no questions it needs nothing else.
    featureState(project, ['approve', '--feature', 'fterm', '--tracker-dir', path.join(project, 'no-adapter')]);
    featureState(project, ['set', '--feature', 'fterm', '--story', 's1', 'status=running']);

    // The story's phase marker, fresh: written in the form rules/phase-markers.md describes.
    const now = new Date('2026-12-10T12:00:00Z');
    const updated = new Date(now.getTime() - 2 * 60 * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
    const marker = ['schemaVersion: 1', 'phase: coding', 'role: builder', `updated: ${updated}`, 'skill: implement', 'detail: Phase 2 — story-builder, code', 'feature: fterm', 'story: s1', ''];
    fs.mkdirSync(path.join(project, 'tasks', 'stories', 's1'), { recursive: true });
    fs.writeFileSync(path.join(project, 'tasks', 'stories', 's1', 'phase.md'), marker.join('\n'));

    const terminal = await buildBoard([{ id: 'proj', path: project }], { now, workerRuns: new Set() });
    assert.equal(terminal.columns.running.length, 1, 'the run is in Running');
    const card = terminal.columns.running[0];
    assert.equal(card?.fid, 'fterm');
    assert.equal(card?.title, 'Terminal run');
    assert.equal(card?.readOnly, true);
    assert.equal(card?.readOnlyReason, 'started in a terminal');
    assert.equal(card?.stale, false);
    assert.equal((card as { control?: unknown } | undefined)?.control, null, 'AC7 nothing was pressed on it');
    assert.deepEqual(card?.stories.map((s) => s.bar), ['inProgress', 'empty']);

    // The same files, with the worker holding the run: not read-only.
    const started = await buildBoard([{ id: 'proj', path: project }], { now, workerRuns: new Set(['proj/fterm']) });
    assert.equal(started.columns.running.length, 1);
    assert.equal(started.columns.running[0]?.readOnly, false);
    assert.equal(started.columns.running[0]?.readOnlyReason, null);
  } finally {
    cleanup(project);
  }
});

interface Card {
  readonly project: string;
  readonly fid: string;
  readonly readOnly: boolean;
  readonly readOnlyReason: string | null;
}

test('AC10 the same Feature id in two projects: only the one the worker started is not read-only', async () => {
  const running = { F1: { story: RUNNING_S1 } };
  const rig = await startRig({ stub: { hold: true }, projects: { a: runProject('a', running), b: runProject('b', running) } });
  try {
    await rig.started('a', 'F1');
    const board = (await request(rig.worker.port, 'GET', '/api/board')).json as { columns: Record<string, readonly Card[]> };
    const cards = Object.values(board.columns).flat();
    const card = (project: string) => cards.find((c) => c.project === project && c.fid === 'F1');
    assert.equal(cards.length, 2, `both cards are on the board: ${JSON.stringify(cards)}`);
    assert.deepEqual([card('a')?.readOnly, card('a')?.readOnlyReason], [false, null]);
    assert.deepEqual([card('b')?.readOnly, card('b')?.readOnlyReason], [true, 'started in a terminal']);
    for (const [project, readOnly] of [['a', false], ['b', true]] as const) {
      const detail = await request(rig.worker.port, 'GET', `/api/features/${project}/F1`);
      assert.equal((detail.json as { readOnly?: unknown }).readOnly, readOnly, `the detail of ${project}`);
    }
  } finally {
    await rig.dispose();
  }
});
