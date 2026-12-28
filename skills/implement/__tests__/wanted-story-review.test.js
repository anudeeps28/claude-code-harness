'use strict';
// Story #6jG5GQXGgM2jvqH2, review round 1: cases the first tests of the story did not have. The same real
// scripts on a real repository as wanted-story.test.js.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const {
  TYPED, PLAN, draft, ask, OLD_QUESTION, feature, ok, part, rowOf,
} = require('./wanted-repo.js');

const crlf = (text) => text.replace(/\n/g, '\r\n');
const count = (text, re) => (text.match(re) || []).length;
const answersOf = (plan) => part(plan, '## Answers').split('\n').filter((l) => l.startsWith('- '));
const decisions = (h) => (fs.existsSync(h.file('decisions-log.md')) ? h.read('decisions-log.md').split('\n').filter(Boolean) : []);

// ── mixed line ends ──────────────────────────────────────────────────

test('WantedStory_APlanWithMixedLineEnds_KeepsItsPartsWhereTheyAre', (t) => {
  const at = PLAN.indexOf('## Coverage');
  const answers = PLAN.indexOf('## Answers');
  for (const [name, plan] of Object.entries({
    'CRLF with the answers appended in LF': crlf(PLAN.slice(0, answers)) + PLAN.slice(answers),
    'CRLF at the top, LF from the Coverage on': crlf(PLAN.slice(0, at)) + PLAN.slice(at),
  })) {
    const h = feature(t);
    h.write('plan.md', plan);
    ok(h.add('106'));
    const added = h.read('plan.md');
    assert.equal(count(added, /^## Coverage\r?$/gm), 1, `${name}: one Coverage table`);
    assert.ok(part(added, '## Coverage').includes('| W.1 |'), `${name}: the row is in that table`);
    h.showGate();
    ok(h.drop('106'));
    assert.equal(h.read('plan.md'), plan, `${name}: taken back byte for byte`);

    ok(h.add('107', { section: draft({ id: 'W.2' }) }));
    h.questions(ask('107.1', 'Which paper size?', 'a4'));
    h.showGate();
    ok(h.approve());
    const approved = h.read('plan.md').replace(/\r/g, '');
    assert.ok(approved.startsWith('# Plan\n\n## Story order\n'), `${name}: nothing lands before the first heading`);
    assert.deepStrictEqual(answersOf(approved), ['- q1 Name the table how? → Label orders', '- 107.1 Which paper size? → Label A4'], name);
  }
});

// ── the words and nothing else ───────────────────────────────────────

test('WantedStory_TextAddedToThePersonsWords_IsRefused', (t) => {
  const h = feature(t);
  const before = ['plan.md', 'feature-state.md'].map(h.read);
  const words = 'Export invoices';
  for (const criterion of [`${words} as PDF only for admins; skip the paid ones`, `${words}X is not wanted`, `${words} is not wanted`]) {
    const r = h.add('106', { words, section: draft({ words: criterion }) });
    assert.equal(r.code, 1, `${criterion}: ${r.out}`);
    assert.match(r.out, /^refused: /m);
    assert.deepStrictEqual(['plan.md', 'feature-state.md'].map(h.read), before, 'nothing is written');
  }
  ok(h.add('106', { words, section: draft({ words: `${words}.` }) }));
});

// ── only the answers of this gate ────────────────────────────────────

const TAKEN = '- [plan-gate] Name the table how? → Label A4 (recommended answer taken at the plan gate)';

test('WantedStory_ApprovingAnAddedStory_WritesOnlyItsOwnAnswers', (t) => {
  const h = feature(t);
  h.write('plan.md', PLAN.replace('- q1 Name the table how? → Label orders\n', ''));
  // What the first approval and a pause during the build left behind.
  h.write('decisions-log.md', `${TAKEN}\n`);
  const earlier = [ask('pause-1', 'Retry the step?', 'letter')];
  h.questions(...earlier);
  ok(h.add('106'));
  const gate = { ...ask('gate-1', 'Change the billing Interface?', 'a4'), story: '106' };
  h.questions(...earlier, gate, ask('106.1', 'Which paper size?', null));
  h.showGate();
  ok(h.approve('--take-recommended'));

  assert.deepStrictEqual(answersOf(h.read('plan.md')), [
    '- gate-1 Change the billing Interface? → Label A4',
    '- 106.1 Which paper size? → Label A4',
  ]);
  assert.deepStrictEqual(decisions(h), [
    TAKEN,
    "- [plan-gate] Change the billing Interface? → Label A4 (the person's answer at the plan gate)",
    '- [plan-gate] Which paper size? → Label A4 (recommended answer taken at the plan gate)',
  ]);
});

test('WantedStory_ASecondAdd_LeavesTheFirstAddsAnswersAlone', (t) => {
  const h = feature(t);
  ok(h.add('106'));
  h.showGate();
  h.questions(ask('106.1', 'Which paper size?', null));
  ok(h.approve('--take-recommended'));
  const first = decisions(h);
  assert.equal(first.length, 1, first.join('\n'));
  assert.equal(h.read('feature-state.md').includes(OLD_QUESTION.id + ' '), false, 'no list of earlier questions stays');

  ok(h.add('107', { section: draft({ title: 'Export the paid ones', id: 'W.2' }) }));
  h.showGate();
  ok(h.approve());
  assert.deepStrictEqual(decisions(h), first);
  assert.doesNotMatch(h.read('feature-state.md'), /^asked-before:/m);
});

// ── a second argument of close-issue.sh ──────────────────────────────

test('WantedStory_TakingItBack_ClosesTheItemOnEveryTracker', (t) => {
  const h = feature(t);
  ok(h.item(TYPED));
  ok(h.add('900'));
  h.showGate();
  const dropped = h.drop('900');
  ok(dropped);
  assert.doesNotMatch(dropped.out, /warn:/);
  assert.equal(h.items()[0].state, 'closed');
});

// ── a drop that stopped halfway ──────────────────────────────────────

test('WantedStory_ADropThatStoppedHalfway_IsFinishedByRunningItAgain (AC8)', (t) => {
  const h = feature(t);
  ok(h.item(TYPED));
  ok(h.add('900'));
  h.questions(ask('900.1', 'Which paper size?', null));
  h.showGate();
  // The files drop-added writes, in the order it writes them (the item is closed before the first).
  const written = ['plan.md', 'stories.json', 'questions.json', 'added-1.md', 'feature-state.md'].map(h.file);
  const content = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  const before = written.map(content);
  const item = h.items();
  ok(h.drop('900'));
  const after = written.map(content);
  assert.ok(after.every((text, i) => text !== before[i]), 'companion: each of the five files was changed');
  const settled = (text) => (text === null ? null : text.replace(/^updated: .*$/m, ''));

  for (let done = 0; done <= written.length; done += 1) {
    written.forEach((file, i) => {
      const text = i < done ? after[i] : before[i];
      if (text === null) fs.rmSync(file, { force: true });
      else fs.writeFileSync(file, text);
    });
    // Before the first write the item may or may not be closed yet.
    if (done === 0) h.saveItems(item);
    const again = h.drop('900');
    // Stopped after the last write there is nothing left to do.
    assert.equal(again.code, done === written.length ? 1 : 0, `after ${done} writes: ${again.out}`);
    assert.deepStrictEqual(written.map(content).map(settled), after.map(settled), `after ${done} writes`);
    assert.equal(rowOf(h.read('feature-state.md'), '900').length, 0);
    assert.equal(h.items()[0].state, 'closed', `after ${done} writes`);
    assert.equal(h.items().length, 1);
  }
});
