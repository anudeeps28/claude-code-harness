'use strict';
// `catch-up --keep-uncommitted`: what it does with a file git does not track, when a write fails, when the
// process dies half-way, and with files git was told not to look at. Real repositories outside this repo.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { BRANCH, git, commit, originRepo, advanceMain } = require('./origin-repo.js');

const SCRIPT = path.join(__dirname, '..', 'bin', 'worktree.js');

// Ends the process at the git call that holds DIE_AT, as a crash or a closed terminal would.
const DIE = `'use strict';
const cp = require('node:child_process');
const real = cp.spawnSync;
cp.spawnSync = (command, args, options) => {
  const line = command === 'git' ? args.join(' ') : '';
  if (process.env.DIE_AT && line.includes(process.env.DIE_AT)) process.exit(99);
  // FAIL_AT makes that call fail, as a lock on the ref would.
  if (process.env.FAIL_AT && line.includes(process.env.FAIL_AT)) return { status: 128, stdout: '', stderr: 'cannot lock ref' };
  return real(command, args, options);
};
`;

function paused(t, { files = { 'app.txt': 'a\nb\nc\nd\ne\n', 'staged.txt': 'old\n' }, onBase }) {
  const r = originRepo(files);
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true, maxRetries: 5 }));
  commit(r.wt, { 'story.txt': 'story 1\n' }, 'feat: story 1');
  const newest = advanceMain(r, onBase);
  const write = (file, text) => fs.writeFileSync(path.join(r.wt, file), text);
  const read = (file) => fs.readFileSync(path.join(r.wt, file), 'utf8');
  return { ...r, newest, write, read };
}

function catchUp(r, { dieAt, failAt } = {}) {
  const preload = [];
  if (dieAt || failAt) {
    fs.writeFileSync(path.join(r.root, 'die.js'), DIE);
    preload.push('--require', path.join(r.root, 'die.js'));
  }
  // The script's own temp folder stays inside the test's, so a death leaves nothing behind.
  const temp = path.join(r.root, 'temp');
  fs.mkdirSync(temp, { recursive: true });
  const p = spawnSync(process.execPath, [...preload, SCRIPT, 'catch-up', '--path', r.wt, '--branch', BRANCH, '--base', 'main',
    '--feature', '1', '--root', r.home, '--keep-uncommitted'],
  { encoding: 'utf8', timeout: 120000, env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp, DIE_AT: dieAt || '', FAIL_AT: failAt || '' } });
  return { code: p.status, out: p.stdout + p.stderr };
}

// Work that is staged, unstaged and untracked.
function someWork(r) {
  r.write('staged.txt', 'staged work\n');
  git(r.wt, 'add', '--', 'staged.txt');
  r.write('app.txt', 'a\nb\nc\nd\nmy work\n');
  r.write('untracked.txt', 'not yet added\n');
}
const ON_BASE = { 'app.txt': 'newer\nb\nc\nd\ne\n', 'new.txt': 'newer\n' };

const everything = (r) => ({
  head: git(r.wt, 'rev-parse', 'HEAD'),
  status: git(r.wt, 'status', '--porcelain', '--untracked-files=all'),
  staged: git(r.wt, 'diff', '--cached'),
  unstaged: git(r.wt, 'diff'),
  files: fs.readdirSync(r.wt).filter((n) => n !== '.git').sort().map((n) => [n, r.read(n)]),
});
const refs = (r, under) => git(r.home, 'for-each-ref', '--format=%(refname)', `refs/harness/${under}`).split('\n').filter(Boolean);

function assertCameIn(r, why) {
  assert.ok(git(r.wt, 'log', '--format=%H').split('\n').includes(r.newest), `${why}: the newest base commit is in the branch`);
  assert.equal(r.read('app.txt'), 'newer\nb\nc\nd\nmy work\n', why);
  assert.equal(r.read('new.txt'), 'newer\n', why);
  assert.equal(r.read('staged.txt'), 'staged work\n', why);
  assert.equal(r.read('untracked.txt'), 'not yet added\n', why);
  assert.equal(git(r.wt, 'diff', '--cached', '--name-only'), 'staged.txt', `${why}: what was staged is staged, and only that`);
  assert.equal(git(r.wt, 'status', '--porcelain', '--untracked-files=all'), 'M app.txt\nM  staged.txt\n?? untracked.txt', why);
}

test('KeepUncommitted_AnIgnoredFileTheNewCodeWouldOverwrite_ChangesNothing', (t) => {
  const r = paused(t, { files: { '.gitignore': '.env\n', 'app.txt': 'line 1\n' }, onBase: { 'other.txt': 'x\n' } });
  fs.writeFileSync(path.join(r.other, '.env'), 'FROM_MAIN=1\n');
  git(r.other, 'add', '-f', '--', '.env');
  git(r.other, 'commit', '-q', '-m', 'add .env');
  git(r.other, 'push', '-q', 'origin', 'main');
  r.write('.env', 'MINE=1\n');
  r.write('app.txt', 'my work\n');
  const before = everything(r);
  const p = catchUp(r);
  assert.equal(p.code, 7, p.out);
  assert.match(p.out, /^clash: \.env$/m);
  assert.deepStrictEqual(everything(r), before);
  assert.equal(r.read('.env'), 'MINE=1\n');
});

test('KeepUncommitted_AFailureAfterTheWrites_PutsTheFolderAndIndexBack', (t) => {
  const r = paused(t, { onBase: ON_BASE });
  someWork(r);
  const before = everything(r);
  // The branch ref is moved last; its lock makes that fail after the folder and the index were written.
  const lock = path.join(r.home, '.git', 'refs', 'heads', ...`${BRANCH}.lock`.split('/'));
  fs.writeFileSync(lock, '');
  const p = catchUp(r);
  assert.equal(p.code, 1, p.out);
  assert.match(p.out, /nothing was merged: git update-ref failed/);
  assert.deepStrictEqual(everything(r), before);
  fs.rmSync(lock);
  const again = catchUp(r);
  assert.equal(again.code, 0, again.out);
  assertCameIn(r, 'run again');
  assert.deepStrictEqual(refs(r, 'kept'), [], 'the run that finished the job removed what the failed one saved');
});

for (const [name, dieAt] of Object.entries({
  'before anything was written': 'read-tree -m -u',
  'after the folder was written': 'update-index -z --index-info',
  'before the branch moved': 'update-ref -m catch-up',
  'after the branch moved': 'update-ref -d refs/harness/kept/',
})) {
  test(`KeepUncommitted_ARunThatDied ${name}_IsFinishedByRunningItAgain`, (t) => {
    const r = paused(t, { onBase: ON_BASE });
    someWork(r);
    const died = catchUp(r, { dieAt });
    assert.equal(died.code, 99, died.out);
    assert.equal(refs(r, 'kept').length, 2, 'companion: the work was saved before the death');
    const again = catchUp(r);
    assert.equal(again.code, 0, again.out);
    assertCameIn(r, name);
    assert.deepStrictEqual(refs(r, 'kept'), []);
    assert.deepStrictEqual(refs(r, 'left'), []);
  });
}

test('KeepUncommitted_SavedWorkThatIsNoLongerThere_IsNotThrownAway', (t) => {
  const r = paused(t, { onBase: ON_BASE });
  someWork(r);
  assert.equal(catchUp(r, { dieAt: 'read-tree -m -u' }).code, 99);
  r.write('app.txt', 'a\nb\nc\nd\nother work\n');
  const p = catchUp(r);
  assert.equal(p.code, 0, p.out);
  assert.deepStrictEqual(refs(r, 'kept'), []);
  const left = refs(r, 'left');
  assert.equal(left.length, 1, p.out);
  assert.match(git(r.home, 'show', `${left[0]}:app.txt`), /my work/);
  assert.ok(p.out.includes(`git show ${left[0]}`), `it is named: ${p.out}`);
  assert.ok(p.out.includes(`git update-ref -d ${left[0]}`), `and how to remove it: ${p.out}`);
});

for (const [flag, undo] of [['--assume-unchanged', '--no-assume-unchanged'], ['--skip-worktree', '--no-skip-worktree']]) {
  test(`KeepUncommitted_AFileMarked ${flag}_IsNamedWithWhatToDo`, (t) => {
    const r = paused(t, { onBase: ON_BASE });
    git(r.wt, 'update-index', flag, '--', 'app.txt');
    r.write('app.txt', 'a\nb\nc\nd\nmy work\n');
    r.write('untracked.txt', 'not yet added\n');
    const p = catchUp(r);
    assert.equal(p.code, 1, p.out);
    assert.ok(p.out.includes(undo), p.out);
    assert.match(p.out, /app\.txt/);
    assert.equal(r.read('app.txt'), 'a\nb\nc\nd\nmy work\n', 'the file is as it was');
    assert.equal(fs.existsSync(path.join(r.wt, 'new.txt')), false);
    git(r.wt, 'update-index', undo, '--', 'app.txt');
    const again = catchUp(r);
    assert.equal(again.code, 0, again.out);
    assert.equal(r.read('app.txt'), 'newer\nb\nc\nd\nmy work\n');
  });
}

test('KeepUncommitted_SavedRefsThatCannotBeCleared_TheMergeIsStillSaidAndTheNextRunClearsThem', (t) => {
  const r = paused(t, { onBase: ON_BASE });
  someWork(r);
  const p = catchUp(r, { failAt: 'update-ref -d refs/harness/kept/' });
  assert.equal(p.code, 0, p.out);
  assert.doesNotMatch(p.out, /nothing was merged/);
  assert.match(p.out, /^merged \S+:/m);
  assert.match(p.out, /^warn: the saved copy could not be cleared/m);
  assertCameIn(r, 'first run');
  assert.equal(refs(r, 'kept').length, 2, 'companion: the refs are still there');

  // Nothing is left to merge, and clearing fails again: still not an error.
  const stillFails = catchUp(r, { failAt: 'update-ref -d refs/harness/kept/' });
  assert.equal(stillFails.code, 0, stillFails.out);
  assert.match(stillFails.out, /^warn: the saved copy could not be cleared/m);
  assert.match(stillFails.out, /^up-to-date$/m);

  const next = catchUp(r);
  assert.equal(next.code, 0, next.out);
  assert.deepStrictEqual(refs(r, 'kept'), []);
});
