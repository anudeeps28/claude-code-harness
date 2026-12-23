'use strict';
// Story #6j2VR2GQW5RG8M32: the neighbour tests of a change are every existing test of every module it changed
// (module-lines.js testsOf and its `tests` command). Output lines are `<module>: <test file or command>`, or
// `all: <why>` when the changed modules' tests cannot be told.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'module-lines.js');
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const { testsOf } = require('../bin/module-lines.js');

const sorted = (a) => [...a].sort();
const two = { name: 'two', folder: 'src/two' };
const four = { name: 'four', folder: 'src/four' };

// Synthetic repo: module two has three test files, only one of them beside the changed pay.js.
const FILES = [
  'src/one/one.test.js',
  'src/two/pay.js', 'src/two/pay.test.js', 'src/two/deep/report.spec.js', 'tests/two/flow_test.go',
  'src/three/three.test.js', 'tests/three/more.test.js',
  'src/four/four.py', 'src/four/test_four.py', 'src/four/__tests__/a.js', 'Four.Tests/TotalsTests.cs',
];
const TWO = ['two: src/two/pay.test.js', 'two: src/two/deep/report.spec.js', 'two: tests/two/flow_test.go'];
const FOUR = ['four: src/four/test_four.py', 'four: src/four/__tests__/a.js', 'four: Four.Tests/TotalsTests.cs'];

test('TestsOf_EveryExistingTestOfEachChangedModule (AC3)', () => {
  assert.deepStrictEqual(sorted(testsOf([two, four], FILES, '')), sorted([...TWO, ...FOUR]));
});

test('TestsOf_AnAgentsTestsAreTheAgentsFolderTests (AC3)', () => {
  const files = ['agents/story-builder.md', 'agents/__tests__/agent-text.test.js', 'agents/__tests__/other.test.js', 'hooks/__tests__/h.test.js'];
  assert.deepStrictEqual(
    sorted(testsOf([{ name: 'story-builder', folder: 'agents' }], files, '')),
    ['story-builder: agents/__tests__/agent-text.test.js', 'story-builder: agents/__tests__/other.test.js'],
  );
});

test('TestsOf_ModuleTestsLineInTheNotesWins (AC3)', () => {
  const notes = '# Notes\n\n- Module tests: two → npm run test:two\n';
  assert.deepStrictEqual(sorted(testsOf([two, four], FILES, notes)), sorted(['two: npm run test:two', ...FOUR]));
});

test('TestsOf_AModuleWithNoTests_RunsAll (AC3)', () => {
  const out = testsOf([two, { name: 'five', folder: 'src/five' }], [...FILES, 'src/five/five.js'], '');
  assert.ok(out.some((l) => /^all: .*five/.test(l)), `expected "all: <why naming five>", got ${JSON.stringify(out)}`);
});

// A committed temp repo, and the `tests` command run on it for the given changed paths.
function repo(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neighbour-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'base');
  return dir;
}

function cli(root, changed, eol = '\n') {
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'neighbour-paths-'));
  const list = path.join(holder, 'paths.txt');
  fs.writeFileSync(list, changed.join(eol) + eol);
  const r = spawnSync(process.execPath, [SCRIPT, 'tests', '--paths-file', list, '--context', path.join(root, 'CONTEXT.md'), '--root', root], { encoding: 'utf8' });
  fs.rmSync(holder, { recursive: true, force: true });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.split(/\r?\n/).filter(Boolean);
}
const runsAll = (lines) => lines.some((l) => /^all: \S/.test(l));
const listed = (lines) => sorted(lines.filter((l) => !/^(all:|no architecture map)/.test(l)).map((l) => l.replace(/^[^:]+: /, '')));

const APP = {
  'src/billing/pay.js': '', 'src/billing/pay.test.js': '', 'src/billing/sub/tax.test.js': '',
  'src/orders/order.js': '', 'tools/gen.js': '', 'tools/gen.test.js': '',
  'main.js': '', 'docs/guide.md': '',
};

test('TestsOf_NoMapAndNothingFound_FallBackToMore (AC3)', (t) => {
  const root = repo(t, APP);
  const billing = ['src/billing/pay.test.js', 'src/billing/sub/tax.test.js'];
  fs.writeFileSync(path.join(root, 'src/billing/new.test.js'), '');
  const oneDown = cli(root, ['src/billing/pay.js']);
  assert.deepStrictEqual(listed(oneDown), billing, 'one level inside src/, and only tests of the base commit');
  assert.ok(!runsAll(oneDown));
  assert.deepStrictEqual(listed(cli(root, ['tools/gen.js'])), ['tools/gen.test.js'], 'a top-level folder is a module');
  assert.ok(runsAll(cli(root, ['src/orders/order.js'])), 'a changed module with no tests runs everything');
  assert.ok(runsAll(cli(root, ['main.js'])), 'code in no module runs everything');
});

const MAP = [
  '## Architecture map', '',
  '| Module | Owns | May depend on | Way in |',
  '|---|---|---|---|',
  '| billing | invoices | — | `src/billing/index.js` |', '',
].join('\n');

test('TestsOf_WithAMap_CodeInNoModuleRunsAllAndDocsDoNot (AC3)', (t) => {
  const root = repo(t, { ...APP, 'CONTEXT.md': MAP });
  const docs = cli(root, ['src/billing/pay.js', 'docs/guide.md']);
  assert.ok(docs.includes('billing: src/billing/pay.test.js'), docs.join('\n'));
  assert.ok(!runsAll(docs), 'a changed document is not code');
  assert.ok(runsAll(cli(root, ['main.js'])), 'code in no module runs everything');
});

test('TestsOf_WindowsPathsInThePathsFile (AC3)', (t) => {
  const root = repo(t, APP);
  assert.deepStrictEqual(listed(cli(root, ['src\\billing\\pay.js'], '\r\n')), ['src/billing/pay.test.js', 'src/billing/sub/tax.test.js']);
});

test('Tests_ThisRepo_ImplementAndInstall (AC3)', () => {
  const out = cli(REPO_ROOT, ['skills/implement/SKILL.md', 'install/install.js', 'agents/story-builder.md']);
  for (const line of [
    '/implement: skills/implement/__tests__/module-lines.test.js',
    '/implement: skills/implement/__tests__/worktree.test.js',
  ]) assert.ok(out.includes(line), `missing "${line}" in:\n${out.join('\n')}`);
  for (const prefix of ['install: install/__tests__/', 'story-builder: agents/__tests__/']) {
    assert.ok(out.some((l) => l.startsWith(prefix)), `no "${prefix}" line in:\n${out.join('\n')}`);
  }
  assert.ok(!runsAll(out), 'every changed module here has its own tests');
  assert.ok(!out.some((l) => l.includes('hooks/__tests__')), 'an unchanged module is not run');
});

test('TestsOf_ADeletedOrRenamedTestIsNotListed (AC3)', (t) => {
  const root = repo(t, APP);
  fs.rmSync(path.join(root, 'src/billing/pay.test.js'));
  assert.deepStrictEqual(listed(cli(root, ['src/billing/pay.js'])), ['src/billing/sub/tax.test.js']);
  fs.rmSync(path.join(root, 'src/billing/sub/tax.test.js'));
  const none = cli(root, ['src/billing/pay.js']);
  assert.deepStrictEqual(listed(none), []);
  assert.ok(runsAll(none), 'a module left with no test file runs everything');
});

test('TestsOf_AModuleWithOnlyHelpers_RunsAll (AC3)', () => {
  const files = ['src/five/five.js', 'src/five/__tests__/helpers.js'];
  assert.deepStrictEqual(testsOf([{ name: 'five', folder: 'src/five' }], files, ''), ['all: no tests found for module five']);
});

test('TestsOf_ModuleTestsCommandKeepsItsStars (AC3)', () => {
  const notes = '- **Module tests:** `two` → `node --test spec/**/*.test.js`\n';
  assert.deepStrictEqual(testsOf([two], FILES, notes), ['two: node --test spec/**/*.test.js']);
});

test('TestsOf_TwoModulesOfOneNameAreBothRun (AC3)', (t) => {
  const root = repo(t, { 'apps/web/a.js': '', 'apps/web/a.test.js': '', 'packages/web/b.js': '', 'packages/web/b.test.js': '' });
  assert.deepStrictEqual(listed(cli(root, ['apps/web/a.js', 'packages/web/b.js'])), ['apps/web/a.test.js', 'packages/web/b.test.js']);
});

test('TestsOf_BuildInputsAreNotDocuments (AC3)', (t) => {
  const root = repo(t, APP);
  for (const file of ['requirements.txt', 'requirements-dev.txt', 'constraints.txt', 'CMakeLists.txt']) {
    assert.ok(runsAll(cli(root, [file])), `${file} is in no module and is not a document`);
  }
  assert.ok(!runsAll(cli(root, ['notes.txt'])), 'companion: a text document runs nothing');
});

test('TestsOf_AMissingNotesFileIsEmpty (AC3)', (t) => {
  const root = repo(t, APP);
  const list = path.join(root, 'paths.txt');
  fs.writeFileSync(list, 'src/billing/pay.js\n');
  const r = spawnSync(process.execPath, [SCRIPT, 'tests', '--paths-file', list, '--root', root, '--notes', path.join(root, 'no-notes.md')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^billing: src\/billing\/pay\.test\.js$/m);
});

test('TestsOf_ARequirementsFolderIsABuildInput (AC3)', (t) => {
  const root = repo(t, { ...APP, 'CONTEXT.md': MAP });
  assert.ok(runsAll(cli(root, ['requirements/base.txt'])), 'requirements/base.txt is not a document');
  assert.ok(runsAll(cli(root, ['deploy/requirements/dev.txt'])), 'nor is one deeper down');
  assert.ok(!runsAll(cli(root, ['requirements/readme.md'])), 'companion: a document there runs nothing');
});

test('TestsOf_ModuleTestsStarBulletKeepsTheCommandsStars (AC3)', () => {
  for (const line of ['* Module tests: two → node --test spec/**/*.test.js', '* **Module tests:** two → node --test spec/**/*.test.js']) {
    assert.deepStrictEqual(testsOf([two], FILES, `${line}\n`), ['two: node --test spec/**/*.test.js'], line);
  }
});

test('TestsOf_ARenamedOnlyTestIsListedUnderItsNewName (AC3)', (t) => {
  const root = repo(t, APP);
  fs.renameSync(path.join(root, 'tools/gen.test.js'), path.join(root, 'tools/build.test.js'));
  assert.deepStrictEqual(
    listed(cli(root, ['tools/gen.js', 'tools/gen.test.js', 'tools/build.test.js'])), ['tools/build.test.js'],
  );
});

test('TestsOf_ANewTestDoesNotHideThatAModuleHadNone (AC3)', (t) => {
  const root = repo(t, APP);
  fs.writeFileSync(path.join(root, 'src/orders/order.test.js'), '');
  assert.ok(runsAll(cli(root, ['src/orders/order.js', 'src/orders/order.test.js'])), 'no test existed before the change');
});

// The paths as the story loop gets them: `git status --porcelain` with its status columns stripped.
const changedPerGit = (root) => execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })
  .split('\n').filter(Boolean).map((line) => line.slice(3));

test('TestsOf_ATestMovedIntoANewFolderIsListed (AC3)', (t) => {
  const root = repo(t, APP);
  fs.mkdirSync(path.join(root, 'src/billing/__tests__/deep'), { recursive: true });
  fs.renameSync(path.join(root, 'src/billing/pay.test.js'), path.join(root, 'src/billing/__tests__/deep/pay.test.js'));
  const changed = changedPerGit(root);
  assert.ok(changed.includes('src/billing/__tests__/'), `git shows the new folder as one line: ${changed}`);
  assert.deepStrictEqual(
    listed(cli(root, changed)), ['src/billing/__tests__/deep/pay.test.js', 'src/billing/sub/tax.test.js'],
  );
});

test('TestsOf_ABuildInputInANewFolderIsSeen (AC3)', (t) => {
  const root = repo(t, { ...APP, 'CONTEXT.md': MAP });
  fs.mkdirSync(path.join(root, 'docs/requirements'));
  fs.writeFileSync(path.join(root, 'docs/requirements/base.txt'), '');
  const changed = changedPerGit(root);
  assert.deepStrictEqual(changed, ['docs/requirements/']);
  assert.ok(runsAll(cli(root, changed)), 'the build input inside the new folder is not a document');
});

test('TestsOf_ANewFolderIsWalkedWithoutDependenciesOrLinks (AC3)', (t) => {
  const root = repo(t, APP);
  for (const rel of ['src/billing/new/node_modules/x.test.js', 'src/billing/new/dist/y.test.js', 'src/billing/new/z.test.js']) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), '');
  }
  fs.symlinkSync(path.join(root, 'tools'), path.join(root, 'src/billing/new/linked'), 'junction');
  assert.deepStrictEqual(
    listed(cli(root, ['src/billing/new/'])),
    ['src/billing/new/z.test.js', 'src/billing/pay.test.js', 'src/billing/sub/tax.test.js'],
  );
});

test('TestsOf_AGivenDependencyFolderIsSeenButNotWalked (AC3)', (t) => {
  const root = repo(t, APP);
  for (const rel of ['src/billing/node_modules/x/q.test.js', 'src/billing/dist/y.test.js']) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), '');
  }
  const changed = changedPerGit(root);
  assert.deepStrictEqual(sorted(changed), ['src/billing/dist/', 'src/billing/node_modules/']);
  for (const folder of changed) {
    const out = cli(root, [folder]);
    assert.deepStrictEqual(listed(out), ['src/billing/pay.test.js', 'src/billing/sub/tax.test.js'], folder);
    assert.ok(!runsAll(out), `${folder} is in module billing`);
  }
});

test('TestsOf_AFolderWithNoFilesIsStillAChange (AC3)', (t) => {
  const root = repo(t, APP);
  for (const rel of ['vendor/lib', 'src/billing/empty', 'src/billing/deps/node_modules', 'src/billing/new/empty', 'docs/empty']) {
    fs.mkdirSync(path.join(root, rel), { recursive: true });
  }
  fs.writeFileSync(path.join(root, 'src/billing/new/z.test.js'), '');
  const billing = ['src/billing/pay.test.js', 'src/billing/sub/tax.test.js'];
  assert.ok(runsAll(cli(root, ['vendor/lib'])), 'a submodule not checked out runs everything');
  for (const [folder, tests] of [
    ['src/billing/empty/', billing],
    ['src/billing/deps/', billing],
    ['src/billing/new/', ['src/billing/new/z.test.js', ...billing]],
    ['docs/empty/', []],
  ]) {
    const out = cli(root, [folder]);
    assert.deepStrictEqual(listed(out), tests, folder);
    assert.ok(!runsAll(out), `${folder} needs no whole run: ${out}`);
  }
});

test('TestsOf_BuiltOutputUnderDocsIsNotADocument (carry-in 4)', (t) => {
  const root = repo(t, { ...APP, 'CONTEXT.md': MAP });
  for (const rel of ['docs/dist/app.js', 'docs/site/dist/app.js', 'src/billing/dist/y.js']) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), '');
  }
  fs.mkdirSync(path.join(root, 'docs/empty'));
  const changed = changedPerGit(root);
  assert.deepStrictEqual(sorted(changed), ['docs/dist/', 'docs/site/', 'src/billing/dist/']);
  assert.ok(runsAll(cli(root, ['docs/dist/'])), 'built output in a new docs/dist/ is not a document');
  assert.ok(runsAll(cli(root, ['docs/site/'])), 'nor in a new docs/site/ holding only dist/');
  const billing = cli(root, ['src/billing/dist/']);
  assert.ok(!runsAll(billing), 'companion: a dist inside a module is that module');
  assert.ok(listed(billing).includes('src/billing/pay.test.js'), billing.join('\n'));
  assert.deepStrictEqual(cli(root, ['docs/empty/']), [], 'companion: an empty docs folder prints nothing');
});
