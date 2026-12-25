'use strict';
// Story #6j2VR2GQW5RG8M32: which self-check file a run uses (bin/self-check.js), this repository's own copy,
// and what the story loop says about the file and the neighbour tests. Each text check is first tried on
// planted text that says the opposite, which it must reject, and then on the real file.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const OWN = path.join(__dirname, '..');
const REPO_ROOT = path.resolve(OWN, '..', '..');
const SCRIPT = path.join(OWN, 'bin', 'self-check.js');
const SEED = path.join(OWN, 'templates', 'self-check.md');
const { choose } = require('../bin/self-check.js');

const readIfThere = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '');
const SKILL = readIfThere(path.join(OWN, 'SKILL.md'));

const flat = (s) => String(s).replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();
const sentences = (t) => flat(String(t).replace(/\n\s*\n|\n(?=\s*(?:[-|#*]|\d+b?\.) )/g, '. ')).split(/(?<=[.!?])\s+/);
const some = (t, ...res) => sentences(t).some((s) => res.every((re) => re.test(s)));
const none = (t, ...res) => !some(t, ...res);
const missing = (checks, text) => Object.keys(checks).filter((k) => !checks[k](text));

function rejectsPlants(checks, good, plants) {
  assert.deepStrictEqual(missing(checks, good), [], 'the planted correct text must pass, or the plants prove nothing');
  assert.deepStrictEqual(Object.keys(plants).sort(), Object.keys(checks).sort(), 'every check needs a planted opposite');
  for (const [name, [from, to]] of Object.entries(plants)) {
    const bad = good.replace(from, to);
    assert.notStrictEqual(bad, good, `the plant for "${name}" must change the text`);
    assert.ok(missing(checks, bad).includes(name), `planted opposite of "${name}" must be rejected`);
  }
}

// The story loop, and one numbered step of it ('' when absent).
const LOOP = (SKILL.match(/^## The story loop\n[\s\S]*?(?=^## )/m) || [''])[0];
const stepOf = (loop, n) => (loop.match(new RegExp(`^${n}\\. [\\s\\S]*?(?=^\\d+b?\\. |^\\*\\*The unlisted|(?![\\s\\S]))`, 'm')) || [''])[0];

// ── Which file a run uses ─────────────────────────────────────────────

test('Choose_WorkThenHomeThenCreate (AC5)', () => {
  const facts = { workPath: '/w/docs/self-check.md', homePath: '/h/docs/self-check.md' };
  assert.deepStrictEqual(choose({ ...facts, inWork: true, inHome: true }), { kind: 'work', path: facts.workPath });
  assert.deepStrictEqual(choose({ ...facts, inWork: true, inHome: false }), { kind: 'work', path: facts.workPath });
  assert.deepStrictEqual(choose({ ...facts, inWork: false, inHome: true }), { kind: 'home', path: facts.homePath });
  assert.deepStrictEqual(choose({ ...facts, inWork: false, inHome: false }), { kind: 'create', path: facts.workPath });
});

test('SelfCheck_NoneAnywhere_CreatedFromTheSeed (AC5)', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'selfcheck-run-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, 'work');
  const home = path.join(root, 'home');
  fs.mkdirSync(work);
  fs.mkdirSync(home);
  const run = () => spawnSync(process.execPath, [SCRIPT, '--work', work, '--home', home], { encoding: 'utf8' });
  const real = (p) => (fs.existsSync(p) ? fs.realpathSync(p) : p);
  const printed = (r, re) => real(((r.stdout || '').trim().match(re) || [])[1] || `no match in: ${r.stdout}`);
  const target = path.join(work, 'docs', 'self-check.md');

  const first = run();
  assert.strictEqual(first.status, 0, first.stderr);
  assert.strictEqual(printed(first, /^created: (.+)$/), real(target));
  assert.ok(fs.existsSync(SEED), 'the seed, templates/self-check.md, must exist');
  assert.ok(fs.existsSync(target), 'the file must be created in the work folder');
  assert.ok(fs.readFileSync(target).equals(fs.readFileSync(SEED)), 'the created file must be the seed, byte for byte');

  // A home copy that was never committed is used and said, and nothing is written into the work folder.
  fs.mkdirSync(path.join(home, 'docs'));
  fs.renameSync(target, path.join(home, 'docs', 'self-check.md'));
  const second = run();
  assert.strictEqual(printed(second, /^self-check: (.+) \(not committed\)$/), real(path.join(home, 'docs', 'self-check.md')));
  assert.ok(!fs.existsSync(target), 'a home copy must not be replaced by a new file in the work folder');
});

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'selfcheck-git-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
};
const put = (file, text = 'x\n') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const script = (work, home) => spawnSync(process.execPath, [SCRIPT, '--work', work, '--home', home], { encoding: 'utf8' });

test('SelfCheck_UncommittedWorkFile_IsSaid (AC5)', (t) => {
  const root = temp(t);
  git(root, 'init', '-q');
  put(path.join(root, 'docs', 'self-check.md'));
  assert.match(script(root, root).stdout, /self-check\.md \(not committed\)$/m);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  assert.match(script(root, root).stdout, /^self-check: .*self-check\.md$/m);
});

test('SelfCheck_IgnoredByGit_KeptInTheHomeFolderAndSaid (AC5)', (t) => {
  const root = temp(t);
  const work = path.join(root, 'work');
  const home = path.join(root, 'home');
  for (const dir of [work, home]) {
    put(path.join(dir, '.gitignore'), 'docs/\n');
    git(dir, 'init', '-q');
  }
  const r = script(work, home);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /home[\\/]docs[\\/]self-check\.md \(ignored by git, not committed\)$/m);
  assert.ok(fs.existsSync(path.join(home, 'docs', 'self-check.md')), 'created in the home folder');
  assert.ok(!fs.existsSync(path.join(work, 'docs', 'self-check.md')), 'not in the work folder, which may be removed');
  assert.match(script(work, home).stdout, /\(ignored by git, not committed\)$/m);
});

test('SelfCheck_AFolderAtThatPath_FailsClearly (AC5)', (t) => {
  const root = temp(t);
  fs.mkdirSync(path.join(root, 'docs', 'self-check.md'), { recursive: true });
  const r = script(root, root);
  assert.strictEqual(r.status, 1, r.stdout);
  assert.match(r.stderr, /self-check\.md is a folder, not a file/);
});

test('SelfCheck_HomeInASubfolderOfARepo_SeesItsCommittedCopy (AC5)', (t) => {
  const root = temp(t);
  const home = path.join(root, 'apps', 'one');
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  put(path.join(home, 'docs', 'self-check.md'));
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  assert.match(script(work, home).stdout, /^self-check: .*self-check\.md$/m);
});

// ── This repository's own copy ────────────────────────────────────────

const numbered = (text) => text.split('\n').filter((l) => /^\d+\. /.test(l));
// The repo's list must start with the seed's five lines; two empty lists are not a match.
const startsWithSeed = (seed, own) => numbered(seed).length === 5 && numbered(own).length >= 5
  && numbered(seed).every((l, i) => numbered(own)[i] === l);

test('Repo_HasItsOwnSelfCheck_StartingWithTheSeed (AC7)', () => {
  const five = ['1. a', '2. b', '3. c', '4. d', '5. e'].join('\n');
  assert.ok(startsWithSeed(five, `${five}\n6. ours`), 'planted correct lists must pass');
  assert.ok(!startsWithSeed('', ''), 'two missing files must not compare as equal');
  assert.ok(!startsWithSeed(five, five.replace('3. c', '3. x')), 'a changed line must be rejected');

  const seed = readIfThere(SEED);
  const own = readIfThere(path.join(REPO_ROOT, 'docs', 'self-check.md'));
  assert.strictEqual(numbered(seed).length, 5, 'templates/self-check.md holds five numbered lines');
  assert.ok(numbered(own).length >= 5, 'docs/self-check.md of this repository holds the five lines');
  assert.ok(startsWithSeed(seed, own), 'docs/self-check.md starts with the same five lines as the seed');
});

// ── The story loop ────────────────────────────────────────────────────

const SKIPS = /\b(skip(s|ped)?|drop(s|ped)?|fewer|shorter|instead of|no longer|not needed|replaces?)\b/i;

test('Loop_BuilderBriefCarriesTheSelfCheck_ReviewsUnchanged (AC2)', () => {
  const checks = {
    'the script is run for the first story': (t) => some(t, /first story/i, /self-check\.js/),
    'every builder brief carries the path': (t) => some(t, /every (story-builder |builder )?brief (carries|names|holds)/i, /self-check/i),
    'a missing entry goes back to the builder': (t) => some(t, /missing (an )?(entry|line)|(entry|line) (is )?missing|missing entry/i, /goes back to the builder/i),
    'reviews still review everything': (t) => some(t, /reviews are unchanged/i, /still review everything/i),
    'no review is dropped for it': (t) => none(t, /self-check/i, /review/i, SKIPS),
  };
  const good = [
    'In the first story only, run bin/self-check.js.',
    'Every story-builder brief carries the self-check path.',
    'A report with a missing entry goes back to the builder.',
    'Reviews are unchanged and still review everything, self-check or not.',
  ].join(' ');
  rejectsPlants(checks, good, {
    'the script is run for the first story': ['In the first story only, run', 'Never run'],
    'every builder brief carries the path': ['Every story-builder brief carries', 'No brief needs'],
    'a missing entry goes back to the builder': ['goes back to the builder', 'is accepted as it is'],
    'reviews still review everything': ['still review everything', 'review less'],
    'no review is dropped for it': ['self-check or not.', 'self-check or not. With a clean self-check the Rules review is skipped.'],
  });
  assert.ok(LOOP, 'SKILL.md has a story loop');
  assert.deepStrictEqual(missing(checks, LOOP), [], 'skills/implement/SKILL.md, The story loop');
});

test('Loop_CreatedFileGoesInTheFirstStorysCommit (AC5)', () => {
  const checks = {
    'the created: line is saved': (t) => some(t, /save it as a self-check-created: <path> line/i, /executor-state\.md/),
    'a new file is one of the story paths': (t) => some(t, /holds that line/i, /file this run created/i, /belongs to the current story's paths/i),
    'the baseline does not decide it': (t) => none(t, /self-check/i, /\.tree-baseline/),
    'one that was there is not taken': (t) => some(t, /was there before/i, /not committed/i, /leaves it to the person/i),
    'the next story takes it after a stuck one': (t) => some(t, /stuck/i, /next story's commit takes it/i),
    'and is committed with the story': (t) => some(t, /docs\/self-check\.md|self-check file/i, /step 7 commits it/i),
    'an uncommitted home copy is said once': (t) => some(t, /\bonce\b/i, /not committed/i, /\bsays?\b/i),
    'it is never left out of the commit': (t) => none(t, /self-check/i, /(left out of|kept out of|not part of|excluded from) (the |that )?(story'?s )?(commit|paths)|never (commit|stage)/i),
  };
  const good = [
    'Save it as a `self-check-created: <path>` line in executor-state.md.',
    'While a story holds that line, the file this run created belongs to the current story\'s paths.',
    'One that was there before is said to be not committed, and the run leaves it to the person.',
    'When the first story gets stuck, the next story\'s commit takes it.',
    'So step 7 commits it, and a resume does not lose the self-check file: step 7 commits it.',
    'For a home copy the run says once that it is not committed.',
  ].join(' ');
  rejectsPlants(checks, good, {
    'the created: line is saved': ['Save it as', 'Never keep it as'],
    'a new file is one of the story paths': ['belongs to the current story', 'is outside the current story'],
    'the baseline does not decide it': ['holds that line,', 'holds that line for the self-check file absent from .tree-baseline,'],
    'one that was there is not taken': ['leaves it to the person', 'commits it'],
    'the next story takes it after a stuck one': ["the next story's commit takes it", 'it is lost'],
    'and is committed with the story': [/step 7 commits it/g, 'the person commits it'],
    'an uncommitted home copy is said once': ['says once that', 'hides that'],
    'it is never left out of the commit': ['not committed.', 'not committed. Never stage the self-check file.'],
  });
  assert.deepStrictEqual(missing(checks, LOOP), [], 'skills/implement/SKILL.md, The story loop');
});

test('Loop_MissingTestGoesBackThroughTestsAndRed (AC6)', () => {
  const checks = {
    'back through the tests job, seen red, before going on': (t) =>
      some(t, /missing test:/i, /back through steps 2 and 3/i, /seen red/i, /before it goes on/i),
    'no code or fix job writes that test': (t) =>
      none(t, /missing test/i, /\b(code|fix) (builder|job)\b[^.]*\b(writes?|adds?) (it|the test|that test)\b/i),
  };
  const good = '`missing test:` sends the story back through steps 2 and 3 (tests, seen red) before it goes on.';
  rejectsPlants(checks, good, {
    'back through the tests job, seen red, before going on': ['back through steps 2 and 3 (tests, seen red)', 'on to step 5'],
    'no code or fix job writes that test': ['before it goes on.', 'before it goes on. For a small missing test the code builder adds it.'],
  });
  assert.deepStrictEqual(missing(checks, LOOP), [], 'skills/implement/SKILL.md, The story loop');
});

const NEIGHBOUR = /neighbour test|module-lines\.js"? tests\b/i;

test('Loop_NeighbourTestsRunBySuiteRunnerBeforeCommit (AC3)', () => {
  const checks = {
    'step 5: suite-runner runs them with the scoped set': (t) => some(stepOf(t, 5), /suite-runner/, /scoped set plus the neighbour tests/i),
    'the script gives the list': (t) => some(t, /module-lines\.js"? tests\b/),
    'the last run before the commit has them too': (t) => some(stepOf(t, 7), /neighbour tests/i)
      && none(stepOf(t, 7), /neighbour tests/i, /\b(without|not run|skip(ped)?|no) (the )?neighbour|neighbour tests are (not|skipped)/i),
    'step 3 does not run them': (t) => /suite-runner/.test(stepOf(t, 3)) && !NEIGHBOUR.test(stepOf(t, 3)),
  };
  const good = [
    '3. **See them red.** The suite-runner shows the new tests red.',
    '5. **See them green.** The suite-runner runs the story\'s scoped set plus the neighbour tests that `module-lines.js tests` prints.',
    '6. **Review.** Short runs.',
    '7. **Commit.** The last run before the commit includes the neighbour tests.',
  ].join('\n');
  rejectsPlants(checks, good, {
    'step 5: suite-runner runs them with the scoped set': ['scoped set plus the neighbour tests', 'scoped set only, and names the neighbour tests'],
    'the script gives the list': ['`module-lines.js tests`', 'the builder'],
    'the last run before the commit has them too': ['includes the neighbour tests', 'runs without the neighbour tests'],
    'step 3 does not run them': ['the new tests red.', 'the new tests red and runs the neighbour tests.'],
  });
  assert.deepStrictEqual(missing(checks, LOOP), [], 'skills/implement/SKILL.md, The story loop');
});

// ── Outside step 7: what else a missing test and a new self-check file touch ──

test('Loop_MissingTestAfterTheCode_SeenRedInACopy_ThenStep5 (AC6)', () => {
  const checks = {
    'seen red in a throwaway copy': (t) => some(t, /suite-runner/, /new test there/i, /never in the work folder/i)
      && some(t, /code already does it/i, /throwaway copy/i, /line broken/i),
    'the builder reports the copy': (t) => some(t, /builder reports the copy's path and the broken line/i, /suite-runner needs/i),
    'the copy is left': (t) => some(t, /copy is left in the system temp folder/i) && none(t, /\bcopy\b/i, /\bdeleted?\b/i),
    'its paths are added': (t) => some(t, /added to ## Red files/i, /never replacing/i),
    'the story goes on at step 5': (t) => some(t, /goes on at step 5/i),
    'outside the loop too': (t) => some(t, /outside the story loop/i, /missing test:/i, /job tests/i, /seen red/i),
  };
  const good = [
    'When the code already does it, the brief asks for a throwaway copy with the covered line broken.',
    'The builder reports the copy\'s path and the broken line, which suite-runner needs.',
    'suite-runner runs the new test there, never in the work folder.',
    'The copy is left in the system temp folder.',
    'The paths are added to `## Red files`, never replacing them, and the story goes on at step 5.',
    'Outside the story loop a `missing test:` entry goes to job `tests`, seen red the same way.',
  ].join(' ');
  rejectsPlants(checks, good, {
    'seen red in a throwaway copy': ['never in the work folder', 'in the work folder'],
    'the builder reports the copy': ['reports the copy', 'hides the copy'],
    'the copy is left': ['is left in the system temp folder', 'is deleted'],
    'its paths are added': ['never replacing them', 'replacing them'],
    'the story goes on at step 5': ['goes on at step 5', 'goes on at step 4'],
    'outside the loop too': ['seen red the same way', 'left as it is'],
  });
  assert.deepStrictEqual(missing(checks, LOOP), [], 'skills/implement/SKILL.md, The story loop');
});

test('Skill_NewSelfCheckFileAndNeighbourTests_HoldEverywhere (AC3, AC5)', () => {
  const checks = {
    'step 7 stages it': (t) => some(t, /union of/i, /docs\/self-check\.md this run created/i),
    'it is no stray': (t) => some(t, /newly changed path/i, /docs\/self-check\.md this run created/i),
    'a resume keeps it': (t) => some(t, /which you delete/i, /docs\/self-check\.md this run created/i),
    'Phase 3 lists the committed paths': (t) => some(t, /diff --name-only <story base>/),
    'no-ship keeps the last run': (t) => some(t, /last run/i, /neighbour tests included/i, /still happens/i),
    'a noted command runs as it stands': (t) => some(t, /Module tests:/, /runs as it stands/i),
    'a file runs once': (t) => some(t, /listed twice runs once/i),
  };
  const good = [
    'Stage the union of the reported paths and a docs/self-check.md this run created.',
    'A newly changed path nobody named, a docs/self-check.md this run created aside, is a stop.',
    'Untracked files, which you delete, a docs/self-check.md this run created aside.',
    'Add git diff --name-only <story base>.',
    'The last run of step 7, neighbour tests included, still happens.',
    'A command from a Module tests: line runs as it stands.',
    'A file listed twice runs once.',
  ].join(' ');
  rejectsPlants(checks, good, {
    'step 7 stages it': ['and a docs/self-check.md this run created', 'only'],
    'it is no stray': ['nobody named, a docs/self-check.md this run created aside,', 'nobody named'],
    'a resume keeps it': ['which you delete, a docs/self-check.md this run created aside', 'which you delete'],
    'Phase 3 lists the committed paths': ['<story base>', 'HEAD'],
    'no-ship keeps the last run': ['still happens', 'is skipped'],
    'a noted command runs as it stands': ['runs as it stands', 'is wrapped'],
    'a file runs once': ['runs once', 'runs twice'],
  });
  assert.deepStrictEqual(missing(checks, SKILL), [], 'skills/implement/SKILL.md');
  const rule = readIfThere(path.join(REPO_ROOT, 'rules', 'wave-execution.md'));
  assert.ok(some(rule, /newly changed path/i, /docs\/self-check\.md this run created/i, /self-check-created:/), 'rules/wave-execution.md allows the new file');
});
