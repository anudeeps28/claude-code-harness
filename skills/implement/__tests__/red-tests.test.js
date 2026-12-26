'use strict';
// Story #6j2VR38QPm6PH6GR: red-tests.js is the one place that judges a red or too slow test. Every
// expected verdict and origin here is written by hand from the story's criteria.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'red-tests.js');
const { judge, size, settle, notAllowed, openTests } = require(SCRIPT);

const ev = (level, failure, alone, longer, main, own = 'no') => ({
  test: 'Orders_Total_AddsLines', level, failure, alone, main, own, ...(longer ? { longer } : {}),
});

// [evidence, verdict, origin]
const TABLE = [
  // fails on main too, passes alone
  [ev('unit', 'assertion', 'pass', null, 'fail'), 'flaky', 'main'],
  // fails on main too, still fails alone
  [ev('unit', 'assertion', 'fail', null, 'fail'), 'already-broken', 'main'],
  // main is fine
  [ev('unit', 'assertion', 'fail', null, 'pass'), 'broken', 'this-feature'],
  [ev('unit', 'assertion', 'pass', null, 'pass'), 'flaky', 'this-feature'],
  // a unit test over its limit
  [ev('unit', 'slow', 'fail', null, 'fail'), 'already-broken', 'main'],
  [ev('unit', 'slow', 'fail', null, 'pass'), 'slow', 'this-feature'],
  [ev('unit', 'slow', 'pass', null, 'pass'), 'flaky', 'this-feature'],
  // a unit test that runs out of time is a slow unit test: no longer limit
  [ev('unit', 'timeout', 'timeout', null, 'fail'), 'already-broken', 'main'],
  [ev('unit', 'timeout', 'timeout', null, 'pass'), 'slow', 'this-feature'],
  // integration and end to end: passes alone, or with three times the limit after a timeout
  [ev('integration', 'timeout', 'pass', null, 'pass'), 'flaky', 'this-feature'],
  [ev('integration', 'timeout', 'timeout', 'pass', 'fail'), 'flaky', 'main'],
  [ev('e2e', 'timeout', 'timeout', 'pass', 'pass'), 'flaky', 'this-feature'],
  [ev('integration', 'timeout', 'timeout', 'fail', 'fail'), 'already-broken', 'main'],
  [ev('e2e', 'timeout', 'timeout', 'fail', 'pass'), 'broken', 'this-feature'],
  // no longer limit in this test runner: counts as this Feature's, whatever main shows
  [ev('integration', 'timeout', 'timeout', 'unsupported', 'fail'), 'broken', 'this-feature'],
  // this run added or changed the test: this Feature's, whatever main shows
  [ev('unit', 'assertion', 'pass', null, 'fail', 'yes'), 'flaky', 'this-feature'],
  [ev('unit', 'assertion', 'fail', null, 'fail', 'yes'), 'broken', 'this-feature'],
  [ev('unit', 'slow', 'fail', null, 'fail', 'yes'), 'slow', 'this-feature'],
];

test('Judge_EachCombinationOfEvidence_GivesItsVerdict (AC1)', () => {
  for (const [evidence, verdict, origin] of TABLE) {
    const got = judge(evidence);
    assert.deepStrictEqual({ verdict: got.verdict, origin: got.origin }, { verdict, origin }, JSON.stringify(evidence));
  }
  // A verdict is never taken as input.
  assert.strictEqual(judge({ ...TABLE[1][0], verdict: 'flaky', origin: 'this-feature' }).verdict, 'already-broken');
});

test('Judge_MissingCheck_NamesTheNextOne (AC1)', () => {
  const without = (evidence, key) => Object.fromEntries(Object.entries(evidence).filter(([k]) => k !== key));
  const cases = [
    [without(ev('unit', 'assertion', 'fail', null, 'fail'), 'alone'), /--alone\b/],
    [without(ev('unit', 'assertion', 'fail', null, 'fail'), 'main'), /--main\b/],
    // every check is made, for a test of this run's own too
    [without(ev('unit', 'assertion', 'fail', null, 'fail', 'yes'), 'main'), /--main\b/],
    [ev('integration', 'timeout', 'timeout', null, 'fail'), /--longer\b/],
    // alone comes first, whatever else is missing
    [without(without(ev('e2e', 'timeout', 'timeout', null, 'fail'), 'main'), 'alone'), /--alone\b/],
    // then the longer limit, before main
    [without(ev('e2e', 'timeout', 'timeout', null, 'fail'), 'main'), /--longer\b/],
  ];
  for (const [evidence, next] of cases) {
    const got = judge(evidence);
    assert.match(String(got.refused), next, JSON.stringify(evidence));
    assert.strictEqual(got.verdict, undefined, 'no verdict is printed with a check missing');
  }
});

test('Judge_LongerLimitForAUnitTest_Refused (AC1)', () => {
  for (const longer of ['pass', 'fail', 'unsupported']) {
    const got = judge(ev('unit', 'timeout', 'timeout', longer, 'pass'));
    assert.match(String(got.refused), /unit/i, longer);
    assert.strictEqual(got.verdict, undefined, longer);
  }
});

test('Judge_NotShownOnMain_IsThisFeatures (AC4)', () => {
  for (const main of ['pass', 'absent', 'could-not-run']) {
    assert.strictEqual(judge(ev('unit', 'assertion', 'fail', null, main)).origin, 'this-feature', main);
    const flaky = judge(ev('unit', 'assertion', 'pass', null, main));
    assert.deepStrictEqual([flaky.verdict, flaky.origin], ['flaky', 'this-feature'], main);
  }
  assert.strictEqual(judge(ev('unit', 'assertion', 'fail', null, 'fail')).origin, 'main', 'companion: a failure shown on main');
});

// ── size of a repair ──────────────────────────────────────────────────

const fileDiff = (file, added, context = []) => [
  `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`,
  `@@ -1,${context.length} +1,${context.length + added.length} @@`,
  ...context.map((l) => ` ${l}`), ...added.map((l) => `+${l}`), '',
].join('\n');
const lines = (n) => Array.from({ length: n }, (_, i) => `const v${i} = ${i};`);

test('Size_TwentyLinesTwentyOneAndTwoFiles (AC2)', () => {
  assert.strictEqual(size(fileDiff('src/pay.js', lines(20))), 'small');
  assert.match(size(fileDiff('src/pay.js', lines(21))), /^bigger: \S/);
  assert.match(size(fileDiff('src/pay.js', lines(1)) + fileDiff('src/tax.js', lines(1))), /^bigger: \S/);
  // A changed line under "## Interface" is never small.
  const iface = [
    'diff --git a/README.md b/README.md', '--- a/README.md', '+++ b/README.md', '@@ -1,4 +1,4 @@',
    ' ## Interface', ' ', '-**Inputs:** a', '+**Inputs:** b', ' ', '',
  ].join('\n');
  assert.match(size(iface), /^bigger: .*Interface/i);

  // Added plus removed lines count, as `git diff --numstat` counts them: an edited line is 2.
  const edit = (added, removed) => [
    'diff --git a/src/pay.js b/src/pay.js', '--- a/src/pay.js', '+++ b/src/pay.js', `@@ -1,${removed} +1,${added} @@`,
    ...lines(removed).map((l) => `-${l}`), ...lines(added).map((l) => `+${l} // new`), '',
  ].join('\n');
  assert.strictEqual(size(edit(10, 10)), 'small', '10 edited lines are 20 changed lines');
  assert.match(size(edit(10, 11)), /^bigger: \S/, '10 added and 11 removed are 21');

  const binary = [
    'diff --git a/logo.png b/logo.png', 'index 1111111..2222222 100644', 'Binary files a/logo.png and b/logo.png differ', '',
  ].join('\n');
  assert.match(size(binary), /^bigger: \S/, 'a binary file');

  const renamed = [
    'diff --git a/src/pay.js b/src/money.js', 'similarity index 90%', 'rename from src/pay.js', 'rename to src/money.js',
    '--- a/src/pay.js', '+++ b/src/money.js', '@@ -1 +1 @@', '-const a = 1;', '+const a = 2;', '',
  ].join('\n');
  assert.strictEqual(size(renamed), 'small', 'a renamed file with edits is one file');
});

// ── settling and allowing ─────────────────────────────────────────────

const record = (name, origin, extra = {}) => ({ test: name, verdict: origin === 'main' ? 'already-broken' : 'broken', origin, ...extra });
const QUESTIONS = [
  { id: 'pause-1', text: '`Old_Test` is broken on main. What now?', answer: 'item' },
  { id: 'pause-2', text: '`Old_Test` is broken on main. What now?', answer: null },
  { id: 'pause-3', text: 'The push failed. What now?', answer: 'retry' },
];

test('Settle_ItemNeedsAnAnswer (AC2)', () => {
  const records = Object.freeze([record('Old_Test', 'main'), record('New_Test', 'this-feature')]);
  for (const how of [
    { test: 'Old_Test', item: '90' },
    { test: 'Old_Test', item: '90', answered: 'pause-2' },
    { test: 'Old_Test', item: '90', answered: 'pause-9' },
    // an answer to another question chooses nothing about this test
    { test: 'Old_Test', item: '90', answered: 'pause-3' },
  ]) {
    const got = settle(records, how, QUESTIONS);
    assert.match(String(got.refused), /answer|question/i, JSON.stringify(how));
    assert.strictEqual(got.records, undefined);
  }
  // A test of this Feature's own is never settled: it is fixed.
  for (const how of [{ test: 'New_Test', commit: 'abc1234' }, { test: 'New_Test', item: '90', answered: 'pause-1' }]) {
    assert.match(String(settle(records, how, QUESTIONS).refused), /this-feature/, JSON.stringify(how));
  }
  const item = settle(records, { test: 'Old_Test', item: '90', answered: 'pause-1' }, QUESTIONS);
  assert.strictEqual(item.refused, undefined);
  assert.deepStrictEqual(openTests(item.records), []);
  const commit = settle(records, { test: 'Old_Test', commit: 'abc1234' }, []);
  assert.deepStrictEqual(openTests(commit.records), [], 'a commit needs no question');
  assert.deepStrictEqual(openTests(records).map((r) => r.test), ['Old_Test'], 'the given records are unchanged and only main ones are open');
});

test('Allow_OnlyJudgedTests (AC5)', () => {
  const records = [record('Old_Test', 'main'), record('Other_Test', 'main', { commit: 'abc1234' }), record('New_Test', 'this-feature')];
  // Other_Test was settled by a repair commit: red again, it is judged again first.
  assert.deepStrictEqual(notAllowed(records, ['Old_Test', 'Other_Test']), ['Other_Test']);
  assert.deepStrictEqual(notAllowed([record('Kept_Test', 'main', { item: '90' })], ['Kept_Test']), []);
  assert.deepStrictEqual(notAllowed(records, ['Old_Test', 'Never_Judged']), ['Never_Judged']);
  assert.deepStrictEqual(notAllowed(records, ['Old_Test', 'New_Test']), ['New_Test']);
});

// ── the real boundaries: the records file, the failing list, git ──────

function tmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
const recordArgs = (root, name, mainResult) => [
  'record', '--feature', '1', '--root', root, '--test', name, '--level', 'unit',
  '--failure', 'assertion', '--alone', 'pass', '--main', mainResult, '--own', 'no',
];

test('RedTests_RecordSavesTheEvidence (AC1)', (t) => {
  const root = tmp(t, 'red-tests-');
  const r = cli(...recordArgs(root, 'Orders_Total_AddsLines', 'fail'));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /\bflaky\b/);
  assert.match(r.stdout, /origin[:= ]+main\b/);
  const file = path.join(root, 'tasks', 'features', '1', 'red-tests.json');
  assert.ok(fs.existsSync(file), 'red-tests.json is written');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(saved.length, 1);
  const { test: name, level, failure, alone, main, own, verdict, origin } = saved[0];
  assert.deepStrictEqual(
    { name, level, failure, alone, main, own, verdict, origin },
    { name: 'Orders_Total_AddsLines', level: 'unit', failure: 'assertion', alone: 'pass', main: 'fail', own: 'no', verdict: 'flaky', origin: 'main' },
  );
});

test('RedTests_AllowExitsOnTheFailingFile (AC5)', (t) => {
  const root = tmp(t, 'red-allow-');
  assert.strictEqual(cli(...recordArgs(root, 'Old_Test', 'fail')).status, 0);
  const list = path.join(root, 'failing.txt');
  const allow = () => cli('allow', '--feature', '1', '--root', root, '--failing-file', list);
  fs.writeFileSync(list, 'Old_Test\nNever_Judged\n');
  const no = allow();
  assert.strictEqual(no.status, 1, no.stdout + no.stderr);
  assert.match(no.stdout + no.stderr, /Never_Judged/);
  fs.writeFileSync(list, 'Old_Test\n');
  const yes = allow();
  assert.strictEqual(yes.status, 0, yes.stdout + yes.stderr);
  fs.writeFileSync(list, '\n');
  const empty = allow();
  assert.strictEqual(empty.status, 1, `an empty failing list shows nothing: ${empty.stdout}`);
  // `open` is a standalone run's only gate.
  const open = cli('open', '--feature', '1', '--root', root);
  assert.strictEqual(open.status, 1, open.stdout + open.stderr);
  assert.match(open.stdout, /Old_Test/);
});

test('RedTests_RecordAgain_DropsACommitAndKeepsAnItem (AC5)', (t) => {
  const root = tmp(t, 'red-again-');
  const at = ['--feature', '1', '--root', root];
  const ok = (r) => assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const saved = () => JSON.parse(fs.readFileSync(path.join(root, 'tasks', 'features', '1', 'red-tests.json'), 'utf8'))[0];
  const again = () => ok(cli(...recordArgs(root, 'Old_Test', 'fail')));
  again();
  ok(cli('settle', ...at, '--test', 'Old_Test', '--commit', 'abc1234'));
  again();
  assert.strictEqual(saved().commit, undefined, 'red again, so the repair commit settles nothing');
  const question = [{ id: 'pause-1', text: '`Old_Test` is broken on main', answer: 'item' }];
  fs.writeFileSync(path.join(root, 'tasks', 'features', '1', 'questions.json'), JSON.stringify(question));
  ok(cli('settle', ...at, '--test', 'Old_Test', '--item', '90', '--answered', 'pause-1'));
  again();
  assert.deepStrictEqual([saved().origin, saved().item, saved().question], ['main', '90', 'pause-1']);
});

test('RedTests_ItemQuestionNamesTheTestWhole (AC5)', (t) => {
  const root = tmp(t, 'red-whole-');
  const at = ['--feature', '1', '--root', root];
  assert.strictEqual(cli(...recordArgs(root, 'Old_Test', 'fail')).status, 0);
  const settleOn = (text) => {
    fs.writeFileSync(path.join(root, 'tasks', 'features', '1', 'questions.json'), JSON.stringify([{ id: 'pause-1', text, answer: 'item' }]));
    return cli('settle', ...at, '--test', 'Old_Test', '--item', '90', '--answered', 'pause-1');
  };
  for (const text of ['`Old_Test_other` is broken on main', '`Old_Test to cents` is broken', 'Is Old_Test broken on main?']) {
    const no = settleOn(text);
    assert.strictEqual(no.status, 1, `${text}: ${no.stdout}${no.stderr}`);
    assert.match(no.stdout, /does not name Old_Test/);
  }
  const yes = settleOn('Is `Old_Test` broken on main?');
  assert.strictEqual(yes.status, 0, yes.stdout + yes.stderr);
});

test('RedTests_TestNameWithAControlCharacter_Refused (AC1)', (t) => {
  const root = tmp(t, 'red-name-');
  for (const name of ['Old\u001b[2JTest', 'Old\tTest', 'Old\u007fTest']) {
    const r = cli(...recordArgs(root, name, 'fail'));
    assert.strictEqual(r.status, 2, `${JSON.stringify(name)}: ${r.stdout}${r.stderr}`);
  }
  assert.strictEqual(fs.existsSync(path.join(root, 'tasks')), false, 'nothing is saved');
});

// A git folder whose first commit holds the given files.
function workFolder(t, files) {
  const work = tmp(t, 'red-small-');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: work, stdio: 'pipe' });
  git('init', '-q');
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(work, name), text);
  git('add', '-A');
  git('commit', '-qm', 'base');
  return work;
}

test('RedTests_SmallSeesAnInterfaceLineFarBelowItsHeading (AC2)', (t) => {
  const block = (last) => ['# m', '', '## Interface', '', 'a', 'b', 'c', 'd', 'e', last, ''].join('\n');
  const work = workFolder(t, { 'README.md': block('**Outputs:** one') });
  fs.writeFileSync(path.join(work, 'README.md'), block('**Outputs:** two'));
  assert.match(cli('small', '--feature', '1', '--root', work, '--work', work).stdout.trim(), /^bigger: .*Interface/);
});

test('RedTests_SmallMeasuresOnlyTheListedPaths (AC2)', (t) => {
  const work = workFolder(t, { 'pay.js': 'const a = 1;\n', 'notes.txt': 'x\n' });
  fs.writeFileSync(path.join(work, 'pay.js'), 'const a = 2;\n');
  fs.writeFileSync(path.join(work, 'notes.txt'), 'dirty before the repair\n');
  const list = path.join(tmp(t, 'red-list-'), 'paths.txt');
  fs.writeFileSync(list, 'pay.js\n');
  assert.strictEqual(cli('small', '--feature', '1', '--root', work, '--work', work, '--paths-file', list).stdout.trim(), 'small');
});

test('RedTests_SmallReadsAListedPathAsAName_NotAPattern (AC2)', (t) => {
  const work = workFolder(t, { '[ab].js': 'const a = 1;\n', 'a.js': 'const a = 1;\n' });
  fs.writeFileSync(path.join(work, '[ab].js'), 'const a = 2;\n');
  fs.writeFileSync(path.join(work, 'a.js'), 'dirty before the repair\n');
  const list = path.join(tmp(t, 'red-list-'), 'paths.txt');
  fs.writeFileSync(list, '[ab].js\n');
  assert.strictEqual(cli('small', '--feature', '1', '--root', work, '--work', work, '--paths-file', list).stdout.trim(), 'small');
});

test('RedTests_SmallReadsTheWorkFolder (AC2)', (t) => {
  const work = workFolder(t, { 'pay.js': 'const a = 1;\n' });
  const small = () => cli('small', '--feature', '1', '--root', work, '--work', work).stdout.trim();
  fs.writeFileSync(path.join(work, 'pay.js'), 'const a = 2;\n');
  assert.strictEqual(small(), 'small');
  fs.writeFileSync(path.join(work, 'tax.js'), 'const b = 1;\n');
  assert.match(small(), /^bigger: \S/, 'a new untracked file is a second file');
});
