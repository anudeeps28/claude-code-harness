'use strict';
// Story #6jG5GQXGgM2jvqH2: a story the person adds (`--add`) joins the Feature's plan and is approved like
// any other. Every case runs the real scripts on a real repository with a bare origin, outside this repo;
// the only stub is the tracker adapter. Expected words, rows and lines are written by hand from the criteria.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { BRANCH, git, commit } = require('./origin-repo.js');

const {
  QUESTIONS, SOURCE_LINES, DONE, TYPED, ONE_LINE, node, PLAN, draft, ask, OLD_QUESTION, logLine, feature, ok, storyHeadings, rowsOf, rowOf, part, assertApprovedKept,
} = require('./wanted-repo.js');

// ── AC1 ──────────────────────────────────────────────────────────────

test('WantedStory_AnAddedStoryIsApprovedLikeAnyOther (AC1)', (t) => {
  const h = feature(t);
  assert.equal(h.header('plan-approved'), 'yes', 'companion: the first plan is approved');

  ok(h.add('106'));
  assert.equal(h.header('plan-approved'), 'no', 'the approval of the first plan is not the approval of this story');
  assert.equal(h.header('gate-shown'), 'no');
  assert.match(h.read('progress.log'), /^\[harness\] ts=\S+ feature=1 (story=106 )?event=story-added /m);
  assert.deepStrictEqual(storyHeadings(h.read('plan.md')), [...storyHeadings(PLAN), '## Story #106 — Export invoices as PDF']);

  h.questions(ask('pause-1', 'Which paper size for the PDF?', null));
  h.showGate();
  const early = h.approve();
  assert.equal(early.code, 1, 'its question is asked like any plan question');
  assert.match(early.out, /unanswered: pause-1 "Which paper size for the PDF\?"/);
  ok(node(QUESTIONS, 'answer', '--question', 'pause-1', '--option', 'letter', '--feature', '1', '--root', h.home));
  ok(h.approve());

  assert.equal(h.header('plan-approved'), 'yes');
  assert.equal(h.cli('next').out.trim(), 'story 106', 'the next story to build is the sixth');
  const plan = h.read('plan.md');
  assert.equal(storyHeadings(plan).length, 6);
  assert.equal((plan.match(/^## Answers\r?$/gm) || []).length, 1, 'one Answers heading');
  assert.ok(part(plan, '## Answers').split('\n').includes('- pause-1 Which paper size for the PDF? → Label letter'), part(plan, '## Answers'));
  assertApprovedKept(plan);
  for (const sid of DONE) assert.match(rowOf(h.read('feature-state.md'), sid)[0], /\bmerged=7\b/);
});

test('WantedStory_AWishTooBigForOneStory_AddsASecondSection (AC1)', (t) => {
  const h = feature(t);
  ok(h.add('106'));
  ok(h.add('107', { section: draft({ title: 'Export the paid ones', id: 'W.2', points: 3 }) }));
  const state = h.read('feature-state.md');
  assert.deepStrictEqual(rowsOf(state).map((l) => l.split(':')[0]), [...DONE, '106', '107'].map((id) => `story ${id}`));
  assert.equal(h.header('plan-approved'), 'no');
  assert.equal(storyHeadings(h.read('plan.md')).length, 7);
  assertApprovedKept(h.read('plan.md'));
});

// ── AC2 ──────────────────────────────────────────────────────────────

test('WantedStory_ThePersonsWordsAreItsSourceLine (AC2)', (t) => {
  const h = feature(t);
  fs.mkdirSync(path.dirname(h.ticket('106')), { recursive: true });
  fs.writeFileSync(h.ticket('106'), '# Ticket 106\n\n## Item\n\nwhat the tracker says\n');
  ok(h.add('106'));

  const ticket = fs.readFileSync(h.ticket('106'), 'utf8');
  assert.ok(ticket.includes('what the tracker says'), 'what the ticket held is kept');
  const read = node(SOURCE_LINES, 'read', h.ticket('106'));
  ok(read);
  assert.deepStrictEqual(read.out.split('\n').filter((l) => l.startsWith('line ')), [`line [W.1] ${ONE_LINE}`]);

  const plan = h.read('plan.md');
  assert.ok(part(plan, '## Story #106').split('\n').includes(`1. [W.1] ${ONE_LINE}`), 'a criterion of the section');
  const row = part(plan, '## Coverage').split('\n').filter((l) => l.startsWith('| W.1 |'));
  assert.equal(row.length, 1, 'one Coverage row');
  assert.ok(row[0].includes(ONE_LINE), row[0]);
  assert.match(row[0], /#106 AC1\b/);

  ok(node(SOURCE_LINES, 'compare', h.ticket('106'), h.file('plan.md'), '--story', '106'));
  ok(node(SOURCE_LINES, 'plan-coverage', h.file('plan.md'), h.ticket('106')));
});

test('WantedStory_ASectionThatDropsOrShortensTheWords_IsRefused (AC2)', (t) => {
  const h = feature(t);
  const files = () => ['plan.md', 'feature-state.md', 'stories.json'].map(h.read);
  const before = files();
  const bad = {
    dropped: draft().replace(`1. [W.1] ${ONE_LINE}`, '1. Invoices can be exported'),
    shortened: draft({ words: 'Export "all" invoices as PDF' }),
    reworded: draft({ words: ONE_LINE.replace('"all"', 'all') }),
  };
  assert.notEqual(bad.dropped, draft(), 'companion: the criterion really is gone');
  for (const [name, section] of Object.entries(bad)) {
    const r = h.add('106', { section });
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, /^refused: /m, name);
    assert.deepStrictEqual(files(), before, `${name}: nothing reaches the plan or the state`);
  }
  ok(h.add('106'));
});

// ── AC3 ──────────────────────────────────────────────────────────────

const handedOut = /^(story|running) \S+/m;

function assertHeld(h) {
  const next = h.cli('next');
  assert.doesNotMatch(next.out, handedOut, `next: ${next.out}`);
  assert.doesNotMatch(next.out, /^done$/m, 'there is a story left');
  assert.match(next.out, /approv/i, 'it says what it waits for');
  const resume = h.cli('resume');
  ok(resume);
  assert.doesNotMatch(resume.out, handedOut, `resume: ${resume.out}`);
  // The worker reads these two before it starts a build.
  assert.equal(h.header('plan-approved'), 'no');
  return resume.out;
}

test('WantedStory_NothingIsBuiltBeforeTheApproval (AC3)', (t) => {
  const h = feature(t);
  ok(h.add('106'));
  assert.doesNotMatch(rowOf(h.read('feature-state.md'), '106')[0], /blockers=\d/, 'companion: no blocker holds it');

  assert.match(assertHeld(h), /^show-gate:/m);
  const unseen = h.approve('--take-recommended');
  assert.equal(unseen.code, 1, unseen.out);
  assert.match(unseen.out, /gate not shown/);

  h.questions(ask('pause-1', 'Which paper size for the PDF?', null));
  h.showGate();
  const waiting = assertHeld(h);
  assert.match(waiting, /^answer-first: 1 unanswered/m);
  assert.match(waiting, /^unanswered: pause-1 "Which paper size for the PDF\?"/m);
  // What a run under --autonomous would call: it approves only with nothing left to answer.
  const auto = h.approve();
  assert.equal(auto.code, 1, auto.out);
  assert.equal(h.header('plan-approved'), 'no');
  assertHeld(h);

  ok(node(QUESTIONS, 'answer', '--question', 'pause-1', '--option', 'a4', '--feature', '1', '--root', h.home));
  assert.match(assertHeld(h), /^approve:/m, 'answered is not approved');
  ok(h.approve());
  assert.equal(h.cli('next').out.trim(), 'story 106');
});

// ── AC4 ──────────────────────────────────────────────────────────────

// Five stories committed on the Feature branch and merged into origin's main by a merge commit or a squash.
function mergedFeature(t, { squash, deleted }) {
  const h = feature(t, { merged: false });
  for (const sid of DONE) {
    const sha = commit(h.wt, { [`s${sid}.txt`]: `${sid}\n` }, `feat: part ${sid}\n\nStory: #${sid}`);
    ok(h.cli('set', '--story', sid, `commit=${sha}`, 'merged=7'));
  }
  git(h.wt, 'push', '-q', 'origin', BRANCH);
  git(h.other, 'fetch', '-q', 'origin');
  if (squash) {
    git(h.other, 'merge', '-q', '--squash', `origin/${BRANCH}`);
    git(h.other, 'commit', '-q', '-m', 'Invoices (#7)');
  } else git(h.other, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #7', `origin/${BRANCH}`);
  git(h.other, 'push', '-q', 'origin', 'main');
  if (deleted) {
    git(h.home, 'worktree', 'remove', h.wt);
    git(h.home, 'branch', '-q', '-D', BRANCH);
    git(h.home, 'push', '-q', 'origin', '--delete', BRANCH);
    git(h.home, 'fetch', '-q', 'origin');
    git(h.home, 'merge', '-q', '--ff-only', 'origin/main');
    git(h.home, 'worktree', 'add', '-q', h.wt, '-b', BRANCH, 'main');
    assert.equal(git(h.wt, 'log', '--format=%H', '--grep', '^Story: #101$', 'main..HEAD'), '', 'companion: the commits are not on the branch');
  }
  return h;
}

const skips = (out) => out.split('\n').filter((l) => l.startsWith('skip '));
const MERGED_SKIPS = DONE.map((sid) => `skip ${sid}: merged in PR #7`);

for (const [name, how] of Object.entries({
  'a merge commit, the branch there': { squash: false, deleted: false },
  'a merge commit, the branch deleted': { squash: false, deleted: true },
  'a squash, the branch there': { squash: true, deleted: false },
  'a squash, the branch deleted': { squash: true, deleted: true },
})) {
  test(`WantedStory_AMergedStoryIsNeverBuiltAgain: ${name} (AC4)`, (t) => {
    const h = mergedFeature(t, how);
    const state = rowsOf(h.read('feature-state.md'));
    const first = h.cli('resume');
    ok(first);
    assert.deepStrictEqual(skips(first.out), MERGED_SKIPS, first.out);
    assert.doesNotMatch(first.out, /^redo /m);
    assert.deepStrictEqual(rowsOf(h.read('feature-state.md')), state, 'no row changed');
    assert.equal(h.read('plan.md'), PLAN, 'the plan is untouched');

    ok(h.add('106'));
    assertApprovedKept(h.read('plan.md'));
    h.showGate();
    ok(h.approve());
    const again = h.cli('resume');
    ok(again);
    assert.deepStrictEqual(skips(again.out), MERGED_SKIPS, again.out);
    assert.doesNotMatch(again.out, /^redo /m);
    assert.match(again.out, /^story 106$/m);
    assertApprovedKept(h.read('plan.md'));
  });
}

// ── AC6 ──────────────────────────────────────────────────────────────

const NOW = '2026-12-20T12:00:00Z';
const ago = (minutes) => new Date(Date.parse(NOW) - minutes * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');

const claimBy = (h, session) => h.cli('claim', '--session', session, '--now', NOW);
const holdClaim = (h, session, minutes) => h.write('claim.md', `session: ${session}\nclaimed: ${ago(minutes)}\n`);
const events = (h, ...list) => fs.appendFileSync(h.file('progress.log'), list.map(([event, minutes]) => logLine(ago(minutes), event)).join(''));

// Every file of the Feature folder with its content and time.
const snapshot = (h) => fs.readdirSync(h.dir).sort()
  .map((name) => [name, fs.statSync(h.file(name)).mtimeMs, fs.statSync(h.file(name)).isFile() ? h.read(name) : '']);

const PAUSED = { statuses: { 104: 'pending', 105: 'pending' }, merged: false, phase: 'coding' };
for (const [name, { options, log }] of Object.entries({
  'merged, its run finished a minute ago': { options: {}, log: [['pr-opened', 9], ['run-finished', 1]] },
  'its PR is open': { options: { merged: false }, log: [['pr-opened', 2], ['run-finished', 1]] },
  'its build is paused': { options: PAUSED, log: [['run-paused', 1]] },
  'its build is finished': { options: { merged: false }, log: [['run-finished', 1]] },
})) {
  test(`WantedStory_WhenAStoryCanBeAdded: ${name} (AC6)`, (t) => {
    const h = feature(t, options);
    holdClaim(h, 'the-builder', 2);
    events(h, ...log);
    const claim = claimBy(h, 'the-adder');
    ok(claim);
    assert.match(claim.out, /^free$/m);
    assert.match(h.read('claim.md'), /^session: the-adder$/m);
    ok(h.add('106'));
    assert.equal(rowOf(h.read('feature-state.md'), '106').length, 1);
  });
}

function assertBusy(h, session, holder) {
  const before = snapshot(h);
  const r = claimBy(h, session);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`^busy 1: session ${holder},`, 'm'));
  assert.deepStrictEqual(snapshot(h), before, 'nothing is written');
}

test('WantedStory_WhenAStoryCannotBeAdded_AnotherSessionIsBuilding (AC6)', (t) => {
  // Long quiet in every file but the heartbeat.
  const h = feature(t, PAUSED);
  holdClaim(h, 'the-builder', 180);
  events(h, ['story-started', 120]);
  h.write('heartbeat', '');
  fs.utimesSync(h.file('heartbeat'), new Date(ago(1)), new Date(ago(1)));
  assertBusy(h, 'the-adder', 'the-builder');

  // A run that had finished and was taken up again.
  const resumed = feature(t, PAUSED);
  holdClaim(resumed, 'the-builder', 40);
  events(resumed, ['run-finished', 10], ['story-started', 1]);
  assertBusy(resumed, 'the-adder', 'the-builder');

  // A finished run frees its own claim, not one made after it.
  const claimed = feature(t);
  holdClaim(claimed, 'the-builder', 9);
  events(claimed, ['run-finished', 5]);
  ok(claimBy(claimed, 'the-first-adder'));
  assertBusy(claimed, 'the-second-adder', 'the-first-adder');
});

test('WantedStory_WhenAStoryCannotBeAdded_ThePlanWasNeverApproved (AC6)', (t) => {
  const statuses = Object.fromEntries(DONE.map((sid) => [sid, 'pending']));
  const h = feature(t, { approved: 'no', merged: false, phase: 'planning', statuses });
  fs.writeFileSync(h.file('added-1.md'), draft());
  const before = snapshot(h);
  const r = h.cli('add-story', '--story', '106', '--plan-file', h.file('added-1.md'), '--wanted', TYPED);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^refused: .*not approved/m);
  assert.deepStrictEqual(snapshot(h), before, 'nothing is written');
  assert.equal(fs.existsSync(h.ticket('106')), false);
});

// ── AC7 ──────────────────────────────────────────────────────────────

const stateLines = (text) => text.split('\n').filter((l) => !l.startsWith('updated:'));

function assertAsBefore(h, before) {
  assert.equal(h.read('plan.md'), before.plan);
  assert.equal(h.read('stories.json'), before.stories);
  assert.deepStrictEqual(stateLines(h.read('feature-state.md')), stateLines(before.state), 'the approval, the phase and the five rows');
  assert.doesNotMatch(h.read('plan.md'), /#106\b|W\.1/);
  assert.equal(JSON.parse(h.read('stories.json')).length, 5);
  assert.equal(h.cli('next').out.trim(), 'done');
}

const copies = (h) => ({ plan: h.read('plan.md'), stories: h.read('stories.json'), state: h.read('feature-state.md') });

test('WantedStory_TakingItBackLeavesEverythingAsItWas (AC7)', (t) => {
  for (const crlf of [false, true]) {
    const h = feature(t);
    if (crlf) h.write('plan.md', PLAN.replace(/\n/g, '\r\n'));
    const before = copies(h);
    ok(h.add('106'));
    h.showGate();
    assert.notEqual(h.read('plan.md'), before.plan, 'companion: the story really was in the plan');

    ok(h.drop('106'));
    assertAsBefore(h, before);
    assert.deepStrictEqual(h.trackerCalls().filter((l) => l.startsWith('close-issue')), ['close-issue 106']);
    assert.equal(fs.existsSync(h.file('added-1.md')), false, 'no draft is left for a resume to add again');
    const resume = h.cli('resume');
    ok(resume);
    assert.doesNotMatch(resume.out, /\b106\b/);
  }
});

test('WantedStory_TakingItBackClosesItsQuestions (AC7)', (t) => {
  const h = feature(t);
  ok(h.add('106'));
  ok(h.add('107', { section: draft({ title: 'Export the paid ones', id: 'W.2' }) }));
  // A question of a story has an id "<sid>.<n>" (from-plan), or names it under "story" (a gate question).
  const own = ask('106.1', 'Which paper size for the PDF?', null);
  const atGate = { ...ask('gate-1', 'Change the billing Interface?', null), story: '106' };
  const others = [ask('107.1', 'Which date format?', null), { ...ask('gate-2', 'A new package for the paid ones?', null), story: '107' }];
  h.questions(own, atGate, ...others);
  h.showGate();
  ok(h.drop('106'));

  const list = JSON.parse(h.read('questions.json'));
  const byId = (id) => list.find((q) => q.id === id);
  for (const id of ['106.1', 'gate-1']) assert.ok(!byId(id) || byId(id).answer !== null, `${id} is no longer open`);
  for (const q of [OLD_QUESTION, ...others]) assert.deepStrictEqual(byId(q.id), q, `${q.id} stays`);
  const listed = node(QUESTIONS, 'list', '--feature', '1', '--root', h.home);
  ok(listed);
  assert.deepStrictEqual(listed.out.split('\n').filter((l) => / unanswered /.test(l)).map((l) => l.split(' ')[0]), ['107.1', 'gate-2']);

  for (const q of others) ok(node(QUESTIONS, 'answer', '--question', q.id, '--option', 'a4', '--feature', '1', '--root', h.home));
  ok(h.approve());
  assert.doesNotMatch(h.read('plan.md'), /Which paper size|Change the billing Interface/, 'its questions are not worked into the plan');
});

test('WantedStory_TakingBackOneOfTwo_KeepsTheGate (AC7)', (t) => {
  const h = feature(t);
  const before = copies(h);
  ok(h.add('106'));
  ok(h.add('107', { section: draft({ title: 'Export the paid ones', id: 'W.2' }) }));
  h.showGate();
  ok(h.drop('106'));
  assert.equal(fs.existsSync(h.file('added-1.md')), false, 'the draft of the dropped story is gone');
  assert.equal(fs.existsSync(h.file('added-2.md')), true, 'the other draft stays');
  assert.equal(h.header('plan-approved'), 'no', 'one added story still waits for its approval');
  assert.doesNotMatch(h.read('plan.md'), /#106\b|W\.1/);
  assert.equal(rowOf(h.read('feature-state.md'), '107').length, 1);
  assert.match(h.read('plan.md'), /^\| W\.2 \|/m);
  ok(h.drop('107'));
  assertAsBefore(h, before);
});

test('WantedStory_OnlyAnAddedStoryAtItsGateCanBeTakenBack (AC7)', (t) => {
  const h = feature(t);
  const refused = (sid) => {
    const before = copies(h);
    const r = h.drop(sid);
    assert.equal(r.code, 1, `${sid}: ${r.out}`);
    assert.deepStrictEqual(copies(h), before, `${sid}: nothing is written`);
  };
  refused('101');
  ok(h.add('106'));
  refused('101');
  h.showGate();
  ok(h.approve());
  refused('106');
  assert.deepStrictEqual(h.trackerCalls().filter((l) => l.startsWith('close-issue')), []);
});

// ── AC8 ──────────────────────────────────────────────────────────────

function assertOneOfEach(h, why) {
  const count = (text, re) => (text.match(re) || []).length;
  const plan = h.read('plan.md');
  assert.equal(count(plan, /^## Story #106\b/gm), 1, `${why}: sections`);
  assert.equal(count(plan, /^\| W\.1 \|/gm), 1, `${why}: Coverage rows`);
  assert.equal(rowOf(h.read('feature-state.md'), '106').length, 1, `${why}: state rows`);
  assert.equal(JSON.parse(h.read('stories.json')).filter((s) => s.id === '106').length, 1, `${why}: stories.json entries`);
  assert.equal(count(fs.readFileSync(h.ticket('106'), 'utf8'), /^- \[W\.1\] /gm), 1, `${why}: source lines`);
}

test('WantedStory_ARunThatStoppedHalfwayGoesOnWhereItWas (AC8)', (t) => {
  const h = feature(t);
  // The files add-story writes, in the order it writes them.
  const written = [h.ticket('106'), h.file('plan.md'), h.file('stories.json'), h.file('feature-state.md'), h.file('progress.log')];
  const content = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  const before = written.map(content);
  ok(h.add('106'));
  const after = written.map(content);
  assert.ok(after.every((text, i) => text !== null && text !== before[i]), 'companion: each of the five files was written');

  const stopAfter = (count) => written.forEach((file, i) => {
    const text = i < count ? after[i] : before[i];
    if (text === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, text);
  });
  // Stopped before the story's row: the add is run again and finishes.
  for (const count of [0, 1, 2, 3]) {
    stopAfter(count);
    const again = h.add('106');
    assert.equal(again.code, 0, `after ${count} writes: ${again.out}`);
    assertOneOfEach(h, `after ${count} writes`);
    assert.equal(h.header('plan-approved'), 'no');
    assert.equal(h.header('gate-shown'), 'no');
  }
  // Stopped after the row: the resume goes on at the gate.
  for (const count of [4, 5]) {
    stopAfter(count);
    const resume = h.cli('resume');
    assert.match(resume.out, /^show-gate:/m, `after ${count} writes: ${resume.out}`);
    assert.doesNotMatch(resume.out, handedOut);
    assertOneOfEach(h, `after ${count} writes`);
  }
  // Stopped after the gate was shown, and after the approval.
  h.showGate();
  assert.match(h.cli('resume').out, /^approve:/m);
  assertOneOfEach(h, 'after the gate');
  ok(h.approve());
  assert.match(h.cli('resume').out, /^story 106$/m);
  assertOneOfEach(h, 'after the approval');
});

const childrenOfFeature = (h) => h.items().filter((i) => i.parent === 1);
const itemId = (result) => {
  ok(result);
  const line = result.out.match(/^item (\d+)$/m);
  assert.ok(line, result.out);
  return line[1];
};

test('WantedStory_ARunThatStoppedAfterTheItem_FindsItAgain (AC8)', (t) => {
  const h = feature(t);
  // The item is made, and the run ends before it has the id.
  h.failNextCreate();
  const stopped = h.item(TYPED);
  assert.notEqual(stopped.code, 0, stopped.out);
  assert.equal(childrenOfFeature(h).length, 1, 'companion: the item was made');
  assert.ok(childrenOfFeature(h)[0].body.includes(TYPED), "the item holds the person's words unchanged");

  assert.equal(itemId(h.item(TYPED)), '900');
  assert.equal(childrenOfFeature(h).length, 1);
  assert.equal(itemId(h.item(TYPED)), '900', 'and again');
  assert.equal(childrenOfFeature(h).length, 1);
  // Also once its story is in the plan and not merged.
  ok(h.add('900'));
  assert.equal(itemId(h.item(TYPED)), '900');
  assert.equal(h.items().length, 1);
});

test('WantedStory_TwoWishesAreNotTakenForEachOther (AC8)', (t) => {
  const h = feature(t);
  const shorter = 'Export "all" invoices as PDF';
  assert.ok(TYPED.startsWith(shorter), 'companion: one wish begins the other');
  assert.equal(itemId(h.item(TYPED)), '900');
  assert.equal(itemId(h.item(shorter)), '901');
  assert.equal(itemId(h.item(`${TYPED} and mail them`)), '902');
  assert.equal(itemId(h.item(TYPED)), '900');
  assert.equal(itemId(h.item(shorter)), '901');
  assert.equal(h.items().length, 3);

  // The same words on another Feature are that Feature's own item.
  const other = path.join(h.home, 'tasks', 'features', '2');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'feature-state.md'), '# Feature state — 2\n\nfeature: 2\nplan-approved: yes\nbase: main\n\n## Stories\n\n');
  assert.equal(itemId(h.item(TYPED, { fid: '2' })), '903');
  assert.equal(h.items()[3].parent, 2);
});

test('WantedStory_TheSameWishAfterItsStoryWasMerged_IsANewItem (AC8)', (t) => {
  const h = feature(t);
  assert.equal(itemId(h.item(TYPED)), '900');
  ok(h.add('900'));
  h.showGate();
  ok(h.approve());
  ok(h.cli('set', '--story', '900', 'status=committed', 'merged=8'));
  assert.equal(h.items()[0].state, 'open', 'companion: the tracker has not closed it');
  assert.equal(itemId(h.item(TYPED)), '901');
  assert.equal(itemId(h.item(TYPED)), '901');
  assert.equal(h.items().length, 2);
});

test('WantedStory_TheSameWishAfterItWasTakenBack_IsANewItem (AC7, AC8)', (t) => {
  const h = feature(t);
  assert.equal(itemId(h.item(TYPED)), '900');
  ok(h.add('900'));
  h.showGate();
  ok(h.drop('900'));
  assert.equal(h.items()[0].state, 'closed');
  assert.equal(itemId(h.item(TYPED)), '901');
});
