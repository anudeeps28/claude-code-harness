'use strict';
// Story #6j2VR2GQW5RG8M32: an install writes docs/self-check.md into the project, an existing one is never
// overwritten, and --update adds it where it is missing. Every install here takes the default --yes answers.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const INSTALL_JS = path.resolve(__dirname, '..', 'install.js');
const REPO = path.resolve(__dirname, '..', '..');

// The five seed lines, each by its whole claim: subject and verb, not a bag of words.
const CLAIMS = [
  /^(?!.*\b(no|not|never)\b).*\bnegative (case|test)\b.*\b(each|every) (acceptance )?criterion\b/i,
  /\bbad input (gives|returns|produces) a clear error\b.*\b(not|never) a crash\b/i,
  /\bcomments and docs claim nothing\b.*\bcode (does not|doesn't|never) do/i,
  /^(?!.*\bnot (be )?isolated\b).*\btests are isolated\b.*\b(pass|run) in any order\b/i,
  /\bthe test rules hold\b/i,
];

// What is wrong with a self-check file's text: an empty list when it holds the heading and the five lines.
function seedProblems(text) {
  const lines = String(text).replace(/\r/g, '').split('\n');
  const numbered = lines.filter((l) => /^\d+\. /.test(l)).map((l) => l.replace(/[*`]/g, ''));
  const problems = [];
  if (!lines.some((l) => /Code in this project always/i.test(l))) problems.push('heading');
  if (numbered.length !== 5) problems.push(`${numbered.length} numbered lines, not 5`);
  CLAIMS.forEach((re, i) => { if (!re.test(numbered[i] || '')) problems.push(`line ${i + 1}`); });
  return problems;
}

const GOOD = [
  'Code in this project always:', '',
  '1. Has a negative case for each criterion.',
  '2. Bad input gives a clear error, not a crash.',
  '3. Comments and docs claim nothing the code does not do.',
  '4. Tests are isolated and pass in any order.',
  '5. The test rules hold.', '',
].join('\n');

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'selfcheck-install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function project(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

// HOME is the sandbox, so an update's backup snapshot never lands in the real home folder.
function installer(root, args) {
  return execFileSync(process.execPath, [INSTALL_JS, ...args], {
    cwd: root, encoding: 'utf8', input: '', timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, HOME: root, USERPROFILE: root },
  });
}
const install = (root, dir) => installer(root, ['--yes', '--project', dir, '--local', REPO]);
const update = (root, dir, extra = []) =>
  installer(root, ['--update', '--project', dir, '--source', REPO, '--local', REPO, '--yes', ...extra]);

const selfCheck = (dir) => path.join(dir, 'docs', 'self-check.md');
const readIfThere = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const ignored = (dir, rel) => spawnSync('git', ['check-ignore', '-q', rel], { cwd: dir }).status;

const MINE = 'Code in this project always:\n\n1. Uses our own list, not the seed.\n';

test('Install_FreshProject_SelfCheckHasTheFiveLines (AC1)', (t) => {
  assert.deepStrictEqual(seedProblems(GOOD), [], 'the planted correct list must pass');
  assert.ok(seedProblems(GOOD.replace('Has a negative case', 'Needs no negative case')).includes('line 1'));
  assert.ok(seedProblems(GOOD.replace('not a crash', 'or a crash')).includes('line 2'));
  assert.ok(seedProblems(GOOD.replace('claim nothing', 'may claim anything')).includes('line 3'));
  assert.ok(seedProblems(GOOD.replace('are isolated', 'need not be isolated')).includes('line 4'));
  assert.ok(seedProblems(GOOD.replace('rules hold', 'rules are optional')).includes('line 5'));
  assert.ok(seedProblems(`${GOOD}6. One more.\n`).includes('6 numbered lines, not 5'));

  const root = sandbox(t);
  const dir = project(root, 'fresh');
  const out = install(root, dir);
  assert.ok(fs.existsSync(selfCheck(dir)), 'a default install must write docs/self-check.md');
  assert.deepStrictEqual(seedProblems(fs.readFileSync(selfCheck(dir), 'utf8')), []);
  assert.strictEqual(ignored(dir, 'tasks/stories/x'), 0, 'companion: check-ignore does report an ignored path');
  assert.strictEqual(ignored(dir, 'docs/self-check.md'), 1, 'docs/self-check.md must be committable');
  assert.match(out, /commit docs[/\\]self-check\.md/i, 'the installer says to commit the file');
});

test('Install_ExistingSelfCheck_Untouched (AC4)', (t) => {
  const root = sandbox(t);
  const bare = project(root, 'without');
  install(root, bare);
  assert.ok(fs.existsSync(selfCheck(bare)), 'companion: the installer does write the file where there is none');

  const dir = project(root, 'with');
  fs.writeFileSync(selfCheck(dir), MINE);
  install(root, dir);
  assert.strictEqual(fs.readFileSync(selfCheck(dir), 'utf8'), MINE);
});

test('Update_AbsentIsAdded_EditedIsKept (AC4)', (t) => {
  const root = sandbox(t);
  const dir = project(root, 'app');
  install(root, dir);
  fs.rmSync(selfCheck(dir), { force: true });

  update(root, dir);
  assert.deepStrictEqual(seedProblems(readIfThere(selfCheck(dir))), [], '--update must add the missing file');

  fs.writeFileSync(selfCheck(dir), MINE);
  update(root, dir);
  assert.strictEqual(fs.readFileSync(selfCheck(dir), 'utf8'), MINE, '--update must keep an edited file');
});

test('Update_DryRun_WritesNothing (AC4)', (t) => {
  const root = sandbox(t);
  const dir = project(root, 'app');
  install(root, dir);
  fs.rmSync(selfCheck(dir), { force: true });

  const out = update(root, dir, ['--dry-run']);
  assert.match(out, /self-check\.md/, 'the dry run says it would add docs/self-check.md');
  assert.ok(!fs.existsSync(selfCheck(dir)), 'a dry run must write nothing');
});

test('Install_IgnoredByGit_IsSaid (AC1)', (t) => {
  const root = sandbox(t);
  const dir = project(root, 'ignores');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'docs/\n');
  const out = install(root, dir);
  assert.match(out, /self-check\.md[^\n]*ignored by git, not committed/i);
  assert.doesNotMatch(out, /commit docs[/\\]self-check\.md with/i);
});

test('Install_AFolderAtThatPath_IsSaidNotACrash (AC4)', (t) => {
  const root = sandbox(t);
  const dir = project(root, 'folder');
  fs.mkdirSync(selfCheck(dir));
  const out = install(root, dir);
  assert.match(out, /self-check\.md is a folder, not a file/i);
  assert.ok(fs.statSync(selfCheck(dir)).isDirectory(), 'the folder is left alone');
});
