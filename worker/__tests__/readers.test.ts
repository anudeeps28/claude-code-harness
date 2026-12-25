import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readFeatureState } from '../lib/readers/feature-state.js';
import { readProgressLog } from '../lib/readers/progress-log.js';
import { readQuestions } from '../lib/readers/questions.js';
import { readTrackerItems } from '../lib/readers/tracker-local.js';
import { isAncestor } from '../lib/readers/git.js';
import { cleanup, fixturesDir, git, tempDir, tempRepoWithBranch } from './helpers.js';

test('feature-state: quoted values, unknown keys and a malformed line (AC7)', () => {
  const text = [
    '# Feature state — fx',
    '',
    'feature: fx',
    'title: A title: with a colon',
    'colour: red',
    '',
    '## Stories',
    '',
    'story s1: status=pending title="Quoted title with = and x=y" blockers= weird=1',
    'this is not a state line',
    'story s2: status=committed title=Plain words here blockers=s1 commit=abc1234',
  ].join('\n');
  const state = readFeatureState(text);
  assert.deepEqual(state.header, { feature: 'fx', title: 'A title: with a colon', colour: 'red' });
  assert.deepEqual(state.stories, [
    { sid: 's1', status: 'pending', title: 'Quoted title with = and x=y', blockers: '', weird: '1' },
    { sid: 's2', status: 'committed', title: 'Plain words here', blockers: 's1', commit: 'abc1234' },
  ]);
  assert.equal(state.warnings.length, 1, `warnings: ${JSON.stringify(state.warnings)}`);
  assert.match(state.warnings[0] ?? '', /this is not a state line/);
});

test('feature-state: headings and blank lines are not warnings (AC7)', () => {
  const state = readFeatureState('# Feature state — fx\n\nfeature: fx\n\n## Stories\n\nstory s1: status=pending title=One blockers=\n');
  assert.deepEqual(state.warnings, []);
  assert.equal(state.stories.length, 1);
});

test('progress log: a quoted detail, absent fields empty, other lines skipped (AC7)', () => {
  const text = [
    'plain text that is not a progress line',
    '',
    '[harness] ts=2026-10-05T14:05:00Z feature=123 event=run-paused detail="usage limit reached"',
    '[other] ts=2026-10-05T14:06:00Z feature=123 event=phase',
    '[harness] ts=2026-10-05T14:07:00Z feature=123 story=201 event=story-committed phase=coding',
  ].join('\n');
  assert.deepEqual(readProgressLog(text), [
    { ts: '2026-10-05T14:05:00Z', feature: '123', story: '', event: 'run-paused', phase: '', detail: 'usage limit reached' },
    { ts: '2026-10-05T14:07:00Z', feature: '123', story: '201', event: 'story-committed', phase: 'coding', detail: '' },
  ]);
});

test('questions: the array form and the {"questions": [...]} form both read (AC5)', () => {
  const one = { id: 'q1', text: 'Which?', answer: null, options: [{ id: 'a', label: 'A', recommended: true }] };
  const two = { id: 'q2', text: 'Again?', answer: 'a', options: [] };
  for (const text of [JSON.stringify([one, two]), JSON.stringify({ questions: [one, two] })]) {
    const read = readQuestions(text);
    assert.deepEqual(read.warnings, []);
    assert.deepEqual(read.questions.map((q) => [q.id, q.text, q.answer]), [['q1', 'Which?', null], ['q2', 'Again?', 'a']]);
  }
});

test('AC4 questions: the kind of an entry is kept as it is written, also one no code names', () => {
  const entry = (id: string, kind: string) => ({ id, kind, text: 'Which?', answer: null, options: [{ id: 'a', label: 'A', recommended: true }] });
  const read = readQuestions(JSON.stringify([entry('m1', 'main-changed'), entry('x1', 'tide-table-7')]));
  assert.deepEqual(read.questions.map((q) => (q as { kind?: unknown }).kind), ['main-changed', 'tide-table-7']);
});

test('questions: an unparsable file gives no questions and one warning (AC5)', () => {
  const read = readQuestions('{"questions": [');
  assert.deepEqual(read.questions, []);
  assert.equal(read.warnings.length, 1, `warnings: ${JSON.stringify(read.warnings)}`);
});

test('tracker items come from tasks/issues frontmatter, in numeric id order, and an absent folder is empty (AC1)', () => {
  const items = readTrackerItems(path.join(fixturesDir, 'tracker-only'));
  assert.deepEqual(items.map((i) => i.id), ['7', '8', '9', '12', '13']);
  assert.deepEqual(items[0], { id: '7', title: 'Tracker feature', state: 'open', status: '', type: 'Feature', labels: ['x', 'y'], blockedBy: [] });
  assert.equal(items[1]?.type, 'Task');
  assert.equal(items[2]?.state, 'closed');
  const blocked = readTrackerItems(path.join(fixturesDir, 'blocked-by'));
  assert.deepEqual(blocked.find((i) => i.id === '21')?.blockedBy, ['20']);
  const empty = tempDir('worker-empty-');
  try {
    assert.deepEqual(readTrackerItems(empty), []);
  } finally {
    cleanup(empty);
  }
});

test('tracker items are read from the file on every call, never cached (AC1)', () => {
  const dir = tempDir('worker-tracker-');
  try {
    fs.mkdirSync(path.join(dir, 'tasks', 'issues'), { recursive: true });
    const file = path.join(dir, 'tasks', 'issues', '5.md');
    const write = (title: string) => fs.writeFileSync(file, `---\nid: 5\ntitle: ${title}\nstate: open\nlabels: []\ntype: Feature\nblocked_by: []\n---\n\nBody\n`);
    write('First');
    assert.equal(readTrackerItems(dir)[0]?.title, 'First');
    write('Second');
    assert.equal(readTrackerItems(dir)[0]?.title, 'Second');
  } finally {
    cleanup(dir);
  }
});

test('isAncestor: merged is true, unmerged is false, a bad sha is false (AC3)', async () => {
  const merged = tempRepoWithBranch({}, true);
  const open = tempRepoWithBranch({}, false);
  try {
    assert.equal(await isAncestor(merged.folder, merged.sha, 'main'), true);
    assert.equal(await isAncestor(open.folder, open.sha, 'main'), false);
    assert.equal(await isAncestor(open.folder, '--help', 'main'), false);
    assert.equal(await isAncestor(open.folder, 'zzzz', 'main'), false);
  } finally {
    cleanup(path.dirname(merged.folder), path.dirname(open.folder));
  }
});

test('isAncestor falls back to origin/<base> when there is no local base branch (AC3)', async () => {
  const origin = tempRepoWithBranch({}, true);
  const parent = tempDir('worker-clone-');
  try {
    const clone = path.join(parent, 'clone');
    git(parent, ['clone', '-q', origin.folder, clone], false);
    git(clone, ['checkout', '-q', '-b', 'elsewhere'], false);
    git(clone, ['branch', '-q', '-D', 'main'], false);
    assert.equal(git(clone, ['rev-parse', '--verify', '-q', 'origin/main'], false).length > 0, true, 'the clone has origin/main');
    assert.equal(await isAncestor(clone, origin.sha, 'main'), true);
  } finally {
    cleanup(path.dirname(origin.folder), parent);
  }
});
