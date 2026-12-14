// Tests for skills/implement/bin/questions.js (story #6j2VQp9V5G4ccXq2, D15.1): a run records every
// question it asks a person through this script, which refuses a malformed entry before it reaches
// tasks/features/<fid>/questions.json (or tasks/stories/<id>/questions.json).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'questions.js');

function makeRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'questions-'));
}

function run(root, ...args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args, '--root', root], { encoding: 'utf8' });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, out: r.stdout + r.stderr };
}

function opt(id, extra = {}) {
  return {
    id,
    label: `Label ${id}`,
    means: `Means ${id}`,
    pickIf: `Pick ${id} if X`,
    skipIf: `Skip ${id} if Y`,
    pros: [`pro of ${id}`],
    cons: [`con of ${id}`],
    ...extra,
  };
}

function question(id, extra = {}) {
  return {
    id,
    text: `Question ${id}?`,
    options: [opt('home', { recommended: true }), opt('nearest')],
    ...extra,
  };
}

function featureFile(root, fid = '123') {
  return path.join(root, 'tasks', 'features', fid, 'questions.json');
}

// Hand-writes a questions file (answer null on each entry), as a person or an older run would leave it.
function seed(root, list, fid = '123') {
  const file = featureFile(root, fid);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list.map((q) => ({ answer: null, ...q })), null, 2) + '\n');
  return file;
}

function entryFile(root, entry) {
  const f = path.join(root, `entry-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(f, JSON.stringify(entry));
  return f;
}

function add(root, entry, scope = ['--feature', '123']) {
  return run(root, 'add', ...scope, entryFile(root, entry));
}

test('Add_NoRecommendedOption_Exit1NamesFieldFileUnchanged (AC1)', () => {
  const root = makeRoot();
  const file = seed(root, [question('q1')]);
  const before = fs.readFileSync(file);
  const q2 = question('q2', { options: [opt('home'), opt('nearest')] });
  const r = add(root, q2);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes('q2: no recommended option'), r.out);
  assert.ok(fs.readFileSync(file).equals(before), 'the file changed after a refused add');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 1);
});

test('Add_Valid_SavedThenValidateExit0 (AC1)', () => {
  const root = makeRoot();
  const entry = question('q1');
  const r = add(root, entry);
  assert.equal(r.code, 0, r.out);
  const saved = JSON.parse(fs.readFileSync(featureFile(root), 'utf8'));
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0], { ...entry, answer: null });
  const v = run(root, 'validate', '--feature', '123');
  assert.equal(v.code, 0, v.out);
  assert.equal(v.out, '');
});

test('Add_EachMalformedShape_RefusedNamingQuestionAndField (AC2)', () => {
  const cases = [];
  cases.push(['fewer than 2 options', question('q2', { options: [opt('home', { recommended: true })] }), 'q2: fewer than 2 options']);
  cases.push(['two recommended', question('q2', { options: [opt('home', { recommended: true }), opt('nearest', { recommended: true })] }),
    'q2: more than one recommended option']);
  for (const field of ['means', 'pickIf', 'skipIf', 'label']) {
    const bad = opt('nearest');
    delete bad[field];
    cases.push([`missing ${field}`, question('q2', { options: [opt('home', { recommended: true }), bad] }),
      `q2: option nearest has no ${field}`]);
  }
  cases.push(['empty pros', question('q2', { options: [opt('home', { recommended: true }), opt('nearest', { pros: [] })] }),
    'q2: option nearest needs at least one pros item']);
  cases.push(['empty cons', question('q2', { options: [opt('home', { recommended: true }), opt('nearest', { cons: [] })] }),
    'q2: option nearest needs at least one cons item']);
  cases.push(['duplicate option id', question('q2', { options: [opt('home', { recommended: true }), opt('home')] }),
    'q2: duplicate option id home']);
  cases.push(['duplicate question id', question('q1'), 'q1: duplicate question id']);

  for (const [name, entry, expected] of cases) {
    const root = makeRoot();
    const file = seed(root, [question('q1')]);
    const before = fs.readFileSync(file);
    const r = add(root, entry);
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.ok(r.out.includes(expected), `${name}: expected "${expected}" in: ${r.out}`);
    assert.ok(fs.readFileSync(file).equals(before), `${name}: the file changed after a refused add`);
  }
  assert.equal(cases.length, 10);
});

test('Validate_HandEditedNoRecommended_Exit1NamesQuestion (AC3)', () => {
  const root = makeRoot();
  const file = seed(root, [question('q1'), question('q2', { options: [opt('home'), opt('nearest')] })]);
  // the file is well-formed JSON, an array of two entries: only the missing recommended option is wrong
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 2);
  const r = run(root, 'validate', '--feature', '123');
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(r.out.split('\n').filter(Boolean), ['q2: no recommended option']);
  assert.ok(!r.out.includes('q1'), r.out);
});

test('Answer_OptionCustomUnknownAndOverwrite (AC4)', () => {
  const root = makeRoot();
  const file = seed(root, [question('q1')]);
  const answerOf = () => JSON.parse(fs.readFileSync(file, 'utf8'))[0].answer;

  let r = run(root, 'answer', '--feature', '123', '--question', 'q1', '--option', 'home');
  assert.equal(r.code, 0, r.out);
  assert.equal(answerOf(), 'home');

  r = run(root, 'answer', '--feature', '123', '--question', 'q1', '--custom', 'keep both');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(answerOf(), { custom: 'keep both' });

  const before = fs.readFileSync(file);
  r = run(root, 'answer', '--feature', '123', '--question', 'q1', '--option', 'nope');
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes('nope'), r.out);
  assert.ok(fs.readFileSync(file).equals(before), 'the file changed after an unknown option');

  r = run(root, 'answer', '--feature', '123', '--question', 'q1', '--custom', '');
  assert.equal(r.code, 1, r.out);
  assert.ok(fs.readFileSync(file).equals(before), 'the file changed after an empty custom answer');

  r = run(root, 'answer', '--feature', '123', '--question', 'q9', '--option', 'home');
  assert.equal(r.code, 1, r.out);
  assert.ok(fs.readFileSync(file).equals(before), 'the file changed after an unknown question');

  r = run(root, 'answer', '--feature', '123', '--question', 'q1', '--option', 'nearest');
  assert.equal(r.code, 0, r.out);
  assert.equal(answerOf(), 'nearest');
});

test('List_OneLinePerQuestion (AC5)', () => {
  const root = makeRoot();
  const file = seed(root, [question('q1'), question('q2', { options: [opt('home'), opt('nearest', { recommended: true })] })]);
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  list[0].answer = 'home';
  fs.writeFileSync(file, JSON.stringify(list));
  const r = run(root, 'list', '--feature', '123');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.stdout.split('\n').filter(Boolean), [
    'q1 answered: home recommended: home',
    'q2 unanswered recommended: nearest',
  ]);
  const none = run(makeRoot(), 'list', '--feature', '123');
  assert.equal(none.code, 0, none.out);
  assert.equal(none.stdout.trim(), 'none');
});

test('StoryScope_WritesStoryFolder_And_BadIdsRefused (AC6)', () => {
  const base = makeRoot();
  const root = path.join(base, 'root');
  fs.mkdirSync(root);
  const entry = question('q1');

  const ok = add(root, entry, ['--story', '42']);
  assert.equal(ok.code, 0, ok.out);
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'tasks', 'stories', '42', 'questions.json'), 'utf8'));
  assert.equal(saved[0].id, 'q1');
  assert.ok(!fs.existsSync(path.join(root, 'tasks', 'features')), 'a story add created tasks/features');

  const root2 = path.join(base, 'root2');
  fs.mkdirSync(root2);
  const entryPath = entryFile(base, entry);
  const bad = run(root2, 'add', '--feature', '../x', entryPath);
  assert.equal(bad.code, 2, bad.out);
  const both = run(root2, 'add', '--feature', '123', '--story', '42', entryPath);
  assert.equal(both.code, 2, both.out);
  const badStory = run(root2, 'add', '--story', '../x', entryPath);
  assert.equal(badStory.code, 2, badStory.out);

  assert.deepEqual(fs.readdirSync(root2), [], 'a refused scope created something in the root');
  assert.ok(!fs.existsSync(path.join(base, 'x')), 'something was created outside the root');
  assert.ok(!fs.existsSync(path.join(root2, 'tasks')), 'tasks/ was created for a refused scope');
  assert.deepEqual(fs.readdirSync(base).sort(), [path.basename(entryPath), 'root', 'root2'].sort());
});

test('Add_ExtraKeysKept (AC7)', () => {
  const root = makeRoot();
  const entry = question('q1', { kind: 'main-changed', files: ['a.js'] });
  const r = add(root, entry);
  assert.equal(r.code, 0, r.out);
  const saved = JSON.parse(fs.readFileSync(featureFile(root), 'utf8'));
  assert.equal(saved[0].kind, 'main-changed');
  assert.deepEqual(saved[0].files, ['a.js']);
  const v = run(root, 'validate', '--feature', '123');
  assert.equal(v.code, 0, v.out);
  assert.equal(v.out, '');
});

// Writes the file text exactly as given (a hand-edited or broken file).
function rawSeed(root, text, fid = '123') {
  const file = featureFile(root, fid);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function lines(out) {
  return out.split('\n').filter(Boolean);
}

test('Validate_EachEntryProblem_NamedExactly', () => {
  const cases = [
    [{ ...question('q1'), id: undefined }, '(no id): no id'],
    [{ ...question('q1'), id: 'a b' }, 'a b: bad id'],
    [{ ...question('q1'), id: 5 }, '(no id): bad id'],
    [{ ...question('q1'), text: '' }, 'q1: no text'],
    [{ ...question('q1'), answer: 'zzz' }, 'q1: answer "zzz" is not one of its options'],
    [{ ...question('q1'), answer: { custom: '  ' } }, 'q1: custom answer is empty'],
    [{ ...question('q1'), options: [opt('home', { recommended: true }), { ...opt('x'), id: undefined }] }, 'q1: option #2 has no id'],
    [null, '(no id): not an object'],
    [['q1'], '(no id): not an object'],
    ['q1', '(no id): not an object'],
  ];
  for (const [entry, expected] of cases) {
    const root = makeRoot();
    rawSeed(root, JSON.stringify([entry]));
    const r = run(root, 'validate', '--feature', '123');
    assert.equal(r.code, 1, `${expected}: ${r.out}`);
    assert.deepEqual(lines(r.out), [expected]);
  }
});

test('BrokenFile_ValidateAddAnswerList_FailNotAnArray', () => {
  for (const text of ['{ not json', '{"id":"q1"}', '"x"']) {
    const root = makeRoot();
    const file = rawSeed(root, text);
    const before = fs.readFileSync(file);
    for (const args of [
      ['validate', '--feature', '123'],
      ['list', '--feature', '123'],
      ['answer', '--feature', '123', '--question', 'q1', '--option', 'home'],
    ]) {
      const r = run(root, ...args);
      assert.equal(r.code, 1, `${text} ${args[0]}: ${r.out}`);
      assert.deepEqual(lines(r.out), ['questions.json: not a JSON array'], `${text} ${args[0]}`);
    }
    const a = add(root, question('q2'));
    assert.equal(a.code, 1, a.out);
    assert.deepEqual(lines(a.out), ['questions.json: not a JSON array']);
    assert.ok(fs.readFileSync(file).equals(before), `${text}: the file changed`);
  }
});

test('Add_SavedEntryMalformed_PrintsWhyFileUntouched', () => {
  const root = makeRoot();
  const file = rawSeed(root, '[{"id":"bad"}]');
  const before = fs.readFileSync(file);
  const r = add(root, question('q2'));
  assert.equal(r.code, 1, r.out);
  assert.ok(r.stderr.includes('bad: no text'), r.out);
  assert.ok(fs.readFileSync(file).equals(before), 'the file changed');
  const dup = add(root, question('bad'));
  assert.ok(dup.out.includes('bad: duplicate question id'), dup.out);
});

test('Add_EntryNotAnObject_Refused', () => {
  for (const entry of [['a'], 'text', 7, null]) {
    const root = makeRoot();
    const r = add(root, entry);
    assert.equal(r.code, 1, r.out);
    assert.deepEqual(lines(r.out), ['entry: not an object']);
    assert.ok(!fs.existsSync(featureFile(root)), 'a file was created');
  }
});

test('List_NonObjectEntry_FailsWithoutCrash', () => {
  const root = makeRoot();
  rawSeed(root, '[null]');
  const r = run(root, 'list', '--feature', '123');
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(lines(r.out), ['(no id): not an object']);
  assert.ok(!r.out.includes('undefined'), r.out);
});

test('Helpers_TolerateNonObjectEntries', () => {
  const m = require('../bin/questions.js');
  // a non-object entry cannot be answered, so it stays in the unanswered list rather than crashing
  assert.deepEqual(m.unanswered([null, { id: 'a' }, { id: 'b', answer: 'x' }]), [null, { id: 'a' }]);
  assert.equal(m.recommendedOption(null), undefined);
  assert.equal(m.recommendedOption('x'), undefined);
});

test('Add_ReadsEntryFromStdin', () => {
  const root = makeRoot();
  const entry = question('q1');
  const r = require('node:child_process').spawnSync(process.execPath,
    [SCRIPT, 'add', '--feature', '123', '-', '--root', root], { encoding: 'utf8', input: JSON.stringify(entry) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(featureFile(root), 'utf8')), [{ ...entry, answer: null }]);
});

test('Usage_Errors_Exit2', () => {
  const root = makeRoot();
  seed(root, [question('q1')]);
  const cases = [
    ['frobnicate', '--feature', '123'],
    ['answer', '--feature', '123', '--option', 'home'],
    ['answer', '--feature', '123', '--question', 'q1', '--option', 'home', '--custom', 'x'],
    ['answer', '--feature', '123', '--question', 'q1'],
    ['add', '--feature', '123'],
  ];
  for (const args of cases) {
    const r = run(root, ...args);
    assert.equal(r.code, 2, `${args.join(' ')}: ${r.out}`);
    assert.ok(r.stderr.startsWith('questions.js: '), r.out);
  }
});
