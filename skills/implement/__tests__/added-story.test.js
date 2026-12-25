'use strict';
// Story #6jFMG2cWmqMpqv92: a bigger repair becomes one story of the running Feature. `addStory` takes the
// texts of feature-state.md, plan.md and stories.json plus what is being added, and returns the new texts
// or { refused }. Every expected row order and refusal is written by hand from the story's criteria.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'feature-state.js');
const { addStory } = require(SCRIPT);

const TEST = 'Old_Rounding';

const stateText = (rows, approved = 'yes') => [
  '# Feature state — 1', '', 'feature: 1', 'title: Orders', `plan-approved: ${approved}`, 'base: main', 'phase: coding',
  'updated: 2026-12-01T00:00:00Z', '', '## Stories', '',
  ...rows.map(([id, status, extra]) => `story ${id}: status=${status} title=Story ${id} blockers= attempts=0${extra ? ` ${extra}` : ''}`),
  '',
].join('\n');

const ROWS = [['201', 'committed'], ['205', 'skipped'], ['202', 'running'], ['203', 'pending']];

const PLAN = [
  '# Plan', '', '## Story order', '1. 201, 202, 203', '',
  '## Story #201 — Orders', '', '**Points:** 2', 'Orders text.  ', '',
  '## Story #202 — Status', '', 'Status text.', '',
  '## Story #203 — Export', '', 'Export text.', '',
  '## Answers', '', '- question → answer', '',
].join('\n');

const STORIES = [
  { id: '201', title: 'Story 201', state: 'OPEN', blockers: [] },
  { id: '202', title: 'Story 202', state: 'OPEN', blockers: ['201'] },
];

const section = (heading = '## Story #new — Round to cents') => [
  heading, '', '**Modules touched:** billing', '**Interface changes:** none', '**New dependencies:** none',
  '**Never-breaks at risk:** none', '', '**Points:** 3 (two files and their tests)', '',
  '**Acceptance criteria and their proofs:**', '1. A total is rounded to cents', '   - Proof: unit — Old_Rounding',
  '   - Seen by: the test output', '   - Would lie if: the assertion is removed', '',
].join('\n');

const record = (name = TEST, origin = 'main') => Object.freeze({ test: name, verdict: origin === 'main' ? 'already-broken' : 'broken', origin });
const question = (id, text, answer) => Object.freeze({ id, text, answer });

const adding = (over = {}) => Object.freeze({
  id: '204', section: section(), repairs: TEST, records: Object.freeze([record()]), questions: Object.freeze([]), ...over,
});

const add = ({ state = stateText(ROWS), plan = PLAN, stories = JSON.stringify(STORIES), ...over } = {}) =>
  addStory(state, plan, stories, adding(over));

const rowsOf = (text) => String(text).split('\n').filter((l) => l.startsWith('story '));
const idsOf = (text) => rowsOf(text).map((l) => l.slice('story '.length, l.indexOf(':')));
const headings = (plan) => String(plan).split(/\r?\n/).filter((l) => /^## Story #/.test(l));

test('AddStory_AppendsSectionRowAndEntry_PlanBytesKept (AC1)', () => {
  const got = add();
  assert.strictEqual(got.refused, undefined);

  // The approved plan is a byte-for-byte prefix of the new one.
  assert.strictEqual(got.plan.slice(0, PLAN.length), PLAN);
  const tail = got.plan.slice(PLAN.length);
  assert.deepStrictEqual(headings(got.plan), [...headings(PLAN), '## Story #204 — Round to cents']);
  for (const line of section('## Story #204 — Round to cents').trim().split('\n')) {
    assert.ok(tail.split('\n').includes(line), `the appended section holds "${line}"`);
  }

  // After the done and started stories, before the first pending one.
  assert.deepStrictEqual(idsOf(got.state), ['201', '205', '202', '204', '203']);
  const row = rowsOf(got.state).find((l) => l.startsWith('story 204:'));
  assert.match(row, /\bstatus=pending\b/);
  assert.match(row, /\btitle=Round to cents(?= [a-z-]+=|$)/);
  assert.match(row, /\badded=Old_Rounding(?= [a-z-]+=|$)/);
  const rest = (text) => text.split('\n').filter((l) => !l.startsWith('updated:') && !l.startsWith('story 204:'));
  assert.deepStrictEqual(rest(got.state), rest(stateText(ROWS)), 'every other line of the state is kept');

  const list = JSON.parse(got.stories);
  assert.deepStrictEqual(list.filter((s) => s.id !== '204'), STORIES);
  assert.deepStrictEqual(list.filter((s) => s.id === '204').map((s) => s.title), ['Round to cents']);

  // With nothing left to start, the row goes last.
  const done = add({ state: stateText([['201', 'committed'], ['202', 'committed']]) });
  assert.deepStrictEqual(idsOf(done.state), ['201', '202', '204']);

  // A plan with no newline at its end, and one with CRLF line ends, keep their bytes too.
  for (const plan of [PLAN.replace(/\n+$/, ''), PLAN.replace(/\n/g, '\r\n')]) {
    const other = add({ plan });
    assert.strictEqual(other.plan.slice(0, plan.length), plan);
    assert.ok(headings(other.plan).includes('## Story #204 — Round to cents'), 'the new heading starts its own line');
  }
});

test('AddStory_HalfDone_RunAgain_FinishesWithoutASecondSection (AC1)', () => {
  const first = add();
  // The section was written, the row and the list entry were not.
  const again = add({ plan: first.plan });
  assert.strictEqual(again.refused, undefined);
  assert.strictEqual(again.plan, first.plan, 'no second section');
  assert.deepStrictEqual(idsOf(again.state), ['201', '205', '202', '204', '203']);
  assert.strictEqual(JSON.parse(again.stories).filter((s) => s.id === '204').length, 1);
  // The list was written too, the row was not: the entry is not doubled.
  const listed = add({ plan: first.plan, stories: first.stories });
  assert.strictEqual(JSON.parse(listed.stories).filter((s) => s.id === '204').length, 1);
});

const assertRefused = (over, why) => {
  const got = add(over);
  assert.match(String(got.refused), why, JSON.stringify(over).slice(0, 200));
  assert.deepStrictEqual([got.state, got.plan, got.stories], [undefined, undefined, undefined], 'no new text with a refusal');
};

test('AddStory_SecondWithoutAnAnswer_Refused (AC2)', () => {
  const state = stateText([['201', 'committed'], ['206', 'committed', 'added=Old_Export'], ['203', 'pending']]);
  const questions = [
    question('pause-1', `\`${TEST}\` is broken on main. What now?`, null),
    question('pause-2', 'The push failed. What now?', 'retry'),
    question('pause-3', `\`${TEST}\` is broken on main. What now?`, 'one-story'),
  ];
  const why = /answer|question|second|already added/i;
  assertRefused({ state, questions }, why);
  assertRefused({ state, questions, answered: 'pause-1' }, why); // not answered
  assertRefused({ state, questions, answered: 'pause-2' }, why); // about something else
  assertRefused({ state, questions, answered: 'pause-9' }, why); // no such question
  const got = add({ state, questions, answered: 'pause-3' });
  assert.strictEqual(got.refused, undefined);
  assert.deepStrictEqual(idsOf(got.state), ['201', '206', '204', '203']);

  // Only an option that puts stories in this Feature counts: not another choice, not the person's own words.
  const one = (answer, text = `\`${TEST}\` is broken on main. What now?`) =>
    ({ state, questions: [question('pause-4', text, answer)], answered: 'pause-4' });
  // An "approve" answers the question about a draft's own ask: or split: lines: it approves that text only.
  for (const answer of ['new-feature', 'new-section', 'refuse', 'approve', { custom: 'no, do not add it' }, { custom: 'one-story' }]) {
    assertRefused(one(answer), why);
  }
  assertRefused(one('approve', `\`${TEST}\`: approve added-1.md?`), why);
  assert.strictEqual(add(one('stories-here')).refused, undefined);
});

test('AddStory_TheQuestionNamesTheTestInBackticks (AC2)', () => {
  const name = 'rounds totals';
  const over = (text) => ({
    repairs: name, records: [record(name)], section: section().replace('**Points:** 3', '**Points:** 5'),
    questions: [question('pause-1', text, 'one-story')], answered: 'pause-1',
  });
  for (const text of ['`rounds totals to cents` is broken. What now?', 'rounds totals is broken. What now?', '`Suite > rounds totals` is broken.']) {
    assertRefused(over(text), /names/);
  }
  assert.strictEqual(add(over('`rounds totals` is broken. What now?')).refused, undefined);
});

test('AddStory_SecondWhileTheFirstIsPending_GoesAfterIt (AC3)', () => {
  const state = stateText([['201', 'committed'], ['206', 'pending', 'added=Old_Rounding'], ['203', 'pending']]);
  const got = add({ state, questions: [question('pause-1', `\`${TEST}\`: two stories?`, 'stories-here')], answered: 'pause-1' });
  assert.deepStrictEqual(idsOf(got.state), ['201', '206', '204', '203']);
});

test('AddStory_AfterThePanel_SetsThePhaseToReviewing (AC5)', () => {
  const phaseOf = (got) => String(got.state).split('\n').filter((l) => l.startsWith('phase: '));
  assert.deepStrictEqual(phaseOf(add()), ['phase: coding'], 'before the panel the phase is kept');
  const state = stateText(ROWS).replace('phase: coding', 'phase: testing\npanel-head: abc1234');
  assert.deepStrictEqual(phaseOf(add({ state })), ['phase: reviewing']);
});

test('AddStory_FencedPointsAndOpenFence (AC3)', () => {
  const fenced = section().replace('**Points:** 3 (two files and their tests)', ['```', '**Points:** 1', '```', '', '**Points:** 8 (a whole module)'].join('\n'));
  assertRefused({ section: fenced }, /\b8 points\b/);
  assertRefused({ section: `${section()}\n\`\`\`\nnpm test\n` }, /ends inside a code fence/);
});

test('AddStory_HalfDone_AnotherText_Refused (AC1)', () => {
  const first = add();
  const shorter = section().split('\n').slice(0, -3).join('\n');
  assertRefused({ plan: first.plan, section: shorter }, /another section/);
  assertRefused({ plan: first.plan, section: section('## Story #new — Round to pennies') }, /another section/);
  assert.strictEqual(add({ plan: first.plan, section: `${section()}\n\n` }).plan, first.plan, 'trailing blank lines are no difference');
});

test('AddStory_NotApproved_KnownId_NoEvidence_Refused (AC2)', () => {
  assert.strictEqual(add().refused, undefined, 'companion: without a fault it is added');
  assert.deepStrictEqual(idsOf(add().state).includes('204'), true);

  assertRefused({ state: stateText(ROWS, 'no') }, /approv/i);
  assertRefused({ id: '202' }, /already/i);

  const evidence = /red-tests|record|origin|main|judged/i;
  assertRefused({ records: [] }, evidence);
  assertRefused({ records: [record('Other_Test')] }, evidence);
  assertRefused({ records: [record(TEST, 'this-feature')] }, evidence);

  const shape = /section|\bid\b|one story/i;
  assertRefused({ section: section('## Story #999 — Round to cents') }, shape);
  assertRefused({ section: section('## Story #201 — Round to cents') }, shape);
  assertRefused({ section: `${section()}\n${section('## Story #new — A second one')}` }, shape);
  assertRefused({ section: '**Points:** 3\n' }, shape);
});

test('AddStory_OverThreePointsWithoutAnAnswer_Refused (AC3)', () => {
  const POINTS = '**Points:** 3 (two files and their tests)';
  const draft = (line) => section().replace(POINTS, line);
  assert.ok(section().includes(POINTS), 'companion: the replaced line is in the draft');

  const three = add({ section: draft('**Points:** 3') });
  assert.strictEqual(three.refused, undefined);
  assert.ok(idsOf(three.state).includes('204'), 'a 3-point story is added with no question');

  for (const n of [4, 5]) assertRefused({ section: draft(`**Points:** ${n} (several parts)`) }, new RegExp(`\\b${n}\\b.*point|point.*\\b${n}\\b`, 'i'));
  for (const line of ['', '**Points:** some (unsure)']) assertRefused({ section: draft(line) }, /point/i);

  const approval = [question('pause-1', `\`${TEST}\`: approve added-1.md?`, 'approve')];
  assertRefused({ section: draft('**Points:** 5 (several parts)'), questions: approval, answered: 'pause-1' }, /\b5 points\b/);

  const questions = [question('pause-1', `\`${TEST}\` needs a story of 5 points. What now?`, 'one-story')];
  const answered = add({ section: draft('**Points:** 5 (several parts)'), questions, answered: 'pause-1' });
  assert.strictEqual(answered.refused, undefined);
  assert.ok(idsOf(answered.state).includes('204'), 'the person chose it');
});

// ── the real boundary: the files on disk and the command ──────────────

function home(t, rows) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'added-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'tasks', 'features', '1');
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  write('feature-state.md', stateText(rows));
  write('plan.md', PLAN);
  write('stories.json', JSON.stringify(STORIES));
  write('red-tests.json', JSON.stringify([record()]));
  write('added-1.md', section());
  const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
  const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args, '--feature', '1', '--root', root], { encoding: 'utf8' });
  const addCli = (...more) => cli('add-story', '--story', '204', '--plan-file', path.join(dir, 'added-1.md'), '--repairs', TEST, ...more);
  return { read, write, cli, addCli };
}

test('AddStory_NextPrintsTheAddedStory (AC1)', (t) => {
  const h = home(t, [['201', 'committed'], ['203', 'pending']]);
  const added = h.addCli();
  assert.strictEqual(added.status, 0, added.stdout + added.stderr);
  assert.strictEqual(h.cli('next').stdout.trim(), 'story 204');
  assert.strictEqual(h.read('plan.md').slice(0, PLAN.length), PLAN);
  assert.deepStrictEqual(headings(h.read('plan.md')).slice(-1), ['## Story #204 — Round to cents']);
  assert.ok(JSON.parse(h.read('stories.json')).some((s) => s.id === '204'), 'stories.json holds the story');
});

test('AddStory_CommandRefused_SaysRefusedAndWritesNothing (AC2)', (t) => {
  const h = home(t, [['201', 'committed'], ['206', 'committed', 'added=Old_Export']]);
  const files = () => ['feature-state.md', 'plan.md', 'stories.json'].map(h.read);
  const before = files();
  const r = h.addCli();
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /^refused: /m);
  assert.deepStrictEqual(files(), before);
});

test('AddStory_CommandWithAnApproval_Refused (AC2)', (t) => {
  const approval = JSON.stringify([{
    id: 'pause-1', text: `\`${TEST}\`: approve added-1.md?`, answer: 'approve',
    options: [{ id: 'approve', label: 'Approve', recommended: true }, { id: 'refuse', label: 'Refuse' }],
  }]);
  // A second story, and a first one of 5 points.
  for (const [rows, points] of [[[['206', 'committed', 'added=Old_Export']], 3], [[['201', 'committed']], 5]]) {
    const h = home(t, rows);
    h.write('added-1.md', section().replace('**Points:** 3', `**Points:** ${points}`));
    h.write('questions.json', approval);
    const r = h.addCli('--answered', 'pause-1');
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^refused: .*--answered/m);
  }
});

test('AddStory_CommandWithTheAnsweredQuestion_Adds (AC2)', (t) => {
  const h = home(t, [['201', 'committed'], ['206', 'committed', 'added=Old_Export']]);
  h.write('questions.json', JSON.stringify([{
    id: 'pause-1', text: `\`${TEST}\` is broken on main. What now?`, answer: 'one-story',
    options: [{ id: 'one-story', label: 'One story here', recommended: true }, { id: 'new-feature', label: 'A new Feature' }],
  }]));
  const r = h.addCli('--answered', 'pause-1');
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(h.read('feature-state.md'), /^story 204: .*added=Old_Rounding/m);
});
