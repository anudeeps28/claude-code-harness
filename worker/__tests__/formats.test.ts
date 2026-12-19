import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readFeatureState } from '../lib/readers/feature-state.js';
import { readProgressLog } from '../lib/readers/progress-log.js';
import { readPhaseMarker } from '../lib/readers/phase-marker.js';
import { cleanup, repoRoot, tempDir } from './helpers.js';

// feature-state.js is a Callable part of the /implement skill (its Interface), so it writes the real files here.
const featureStateScript = path.join(repoRoot, 'skills', 'implement', 'bin', 'feature-state.js');

function run(root: string, args: readonly string[]): void {
  execFileSync(process.execPath, [featureStateScript, ...args, '--root', root], { encoding: 'utf8' });
}

// The expected values below are written from ARCHITECTURE.md section 4 (the keys of the state file) and
// the statuses `feature-state.js` documents (pending running committed stuck held skipped), not from the reader.
test('the readers parse what /implement writes: feature-state.js init, set and stuck (AC7)', () => {
  const root = tempDir('worker-formats-');
  try {
    const stories = [
      { id: 's1', title: 'First story', state: 'open', blockers: [] },
      { id: 's2', title: 'Second story', state: 'open', blockers: ['s1'] },
      { id: 's3', title: 'Third story', state: 'open', blockers: ['s2'] },
    ];
    fs.writeFileSync(path.join(root, 'stories.json'), JSON.stringify(stories));
    run(root, ['init', '--feature', 'f9', '--title', 'My feature', '--stories', path.join(root, 'stories.json'), '--repo-name', 'proj', '--base', 'main']);
    run(root, ['set', '--feature', 'f9', '--story', 's1', 'status=committed', 'commit=abc1234', 'base=def5678']);
    run(root, ['set', '--feature', 'f9', 'gate-shown=yes']);
    // plan-approved=yes is written only by approve (set refuses it); no questions, no card to move.
    run(root, ['approve', '--feature', 'f9', '--tracker-dir', path.join(root, 'no-adapter')]);
    run(root, ['stuck', '--feature', 'f9', '--story', 's2', '--reason', 'tests keep failing']);

    const text = fs.readFileSync(path.join(root, 'tasks', 'features', 'f9', 'feature-state.md'), 'utf8');
    const state = readFeatureState(text);

    assert.equal(state.header['feature'], 'f9');
    assert.equal(state.header['title'], 'My feature');
    assert.equal(state.header['base'], 'main');
    assert.equal(state.header['plan-approved'], 'yes');
    assert.equal(state.header['phase'], 'coding', 'approve also moves the phase to coding');
    assert.equal(state.header['gate-shown'], 'yes');
    assert.equal(state.header['feature-branch'], 'feature/f9-my-feature');
    assert.match(state.header['updated'] ?? '', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.equal(Object.keys(state.header).some((key) => key.startsWith('story')), false, 'story lines are not header keys');

    assert.deepEqual(state.stories.map((s) => [s.sid, s.title, s.status, s['blockers'] ?? null]), [
      ['s1', 'First story', 'committed', ''],
      ['s2', 'Second story', 'stuck', 's1'],
      ['s3', 'Third story', 'held', 's2'],
    ]);
    assert.equal(state.stories[0]?.commit, 'abc1234');
    assert.equal(state.stories[0]?.base, 'def5678');
    assert.equal(state.stories[1]?.commit, undefined);
    assert.deepEqual(state.warnings, [], 'nothing /implement wrote is malformed');
  } finally {
    cleanup(root);
  }
});

test('the readers parse what /implement writes: a progress.log line in the ARCHITECTURE.md section 7 form (AC7)', () => {
  const line = '[harness] ts=2026-10-05T14:02:11Z feature=123 story=201 event=story-started phase=coding';
  assert.deepEqual(readProgressLog(`${line}\n`), [
    { ts: '2026-10-05T14:02:11Z', feature: '123', story: '201', event: 'story-started', phase: 'coding', detail: '' },
  ]);
});

const MARKER = [
  'schemaVersion: 1',
  'phase: coding',
  'role: builder',
  'updated: 2026-07-31T19:03:25Z',
  'skill: implement',
  'detail: Phase 2 — story-builder, code',
];

test('the readers parse what /implement writes: a phase marker with its optional keys (AC7)', () => {
  const marker = readPhaseMarker([...MARKER, 'feature: 123', 'story: 201', ''].join('\n'));
  assert.deepEqual(marker, {
    schemaVersion: 1,
    phase: 'coding',
    role: 'builder',
    updated: '2026-07-31T19:03:25Z',
    skill: 'implement',
    detail: 'Phase 2 — story-builder, code',
    feature: '123',
    story: '201',
  });
});

test('the readers parse what /implement writes: the first occurrence of a key wins (AC7)', () => {
  const marker = readPhaseMarker([...MARKER, 'phase: testing', 'detail: forged'].join('\n'));
  assert.equal(marker?.phase, 'coding');
  assert.equal(marker?.detail, 'Phase 2 — story-builder, code');
});

test('the readers parse what /implement writes: an unknown key is ignored (AC7)', () => {
  const marker = readPhaseMarker([...MARKER, 'colour: red'].join('\n'));
  assert.deepEqual(marker, {
    schemaVersion: 1,
    phase: 'coding',
    role: 'builder',
    updated: '2026-07-31T19:03:25Z',
    skill: 'implement',
    detail: 'Phase 2 — story-builder, code',
    feature: '',
    story: '',
  });
});

test('the readers parse what /implement writes: schemaVersion 2, a missing phase or a missing schemaVersion is null (AC7)', () => {
  assert.equal(readPhaseMarker(MARKER.join('\n').replace('schemaVersion: 1', 'schemaVersion: 2')), null);
  assert.equal(readPhaseMarker(MARKER.filter((l) => !l.startsWith('phase:')).join('\n')), null);
  assert.equal(readPhaseMarker(MARKER.filter((l) => !l.startsWith('schemaVersion:')).join('\n')), null);
  assert.equal(readPhaseMarker(''), null);
  // Companion: the same lines with schemaVersion 1 do read, so the nulls above are about the rule, not the text.
  assert.notEqual(readPhaseMarker(MARKER.join('\n')), null);
});
