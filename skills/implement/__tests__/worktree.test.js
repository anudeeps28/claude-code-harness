// Tests for skills/implement/bin/worktree.js (F4 #45, #46; F72 #79), against real git repositories:
// the one Feature worktree, the branch check, and the Prove-it scratch copy. There are no story
// worktrees, story merges or story removals any more (F72 #79).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const { BRANCH, git: inRepo, commit, originRepo, advanceMain } = require('./origin-repo.js');

const SCRIPT = path.join(__dirname, '..', 'bin', 'worktree.js');

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function run(...args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

// A home repo on main with one file, plus the path for the Feature worktree beside it.
function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-'));
  const home = path.join(root, 'shop');
  fs.mkdirSync(home);
  git(home, 'init', '-q', '-b', 'main');
  git(home, 'config', 'user.email', 'test@example.com');
  git(home, 'config', 'user.name', 'Test');
  git(home, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(home, 'app.txt'), 'line 1\n');
  git(home, 'add', '.');
  git(home, 'commit', '-q', '-m', 'init');
  return { root, home, fwt: path.join(root, 'shop-f1'), swt: (s) => path.join(root, `shop-f1-s${s}`) };
}

function feature(r) {
  const f = run('feature', '--home', r.home, '--path', r.fwt, '--branch', 'feature/1-x');
  assert.equal(f.code, 0, f.out);
}

test('Feature_CreatesSiblingWorktreeOnANewBranchFromMain', () => {
  const r = repo();
  const out = run('feature', '--home', r.home, '--path', r.fwt, '--branch', 'feature/1-x');
  assert.equal(out.code, 0, out.out);
  assert.equal(git(r.fwt, 'branch', '--show-current'), 'feature/1-x');
  assert.equal(git(r.home, 'branch', '--show-current'), 'main', 'the home folder stays on main');
});

test('Feature_AlreadyThereOnItsBranch_IsReused', () => {
  const r = repo();
  run('feature', '--home', r.home, '--path', r.fwt, '--branch', 'feature/1-x');
  const again = run('feature', '--home', r.home, '--path', r.fwt, '--branch', 'feature/1-x');
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /reusing/);
});

test('Usage_StoryAndMergeAreGone', () => {
  // AC3 of #79. Each call carries every option the old command needed, so the only reason for exit 2
  // is that the command no longer exists (a missing option would also exit 2 and prove nothing).
  const r = repo();
  feature(r);
  const story = run('story', '--home', r.home, '--path', r.swt('201'), '--branch', 'story/201-a', '--from', 'feature/1-x');
  assert.equal(story.code, 2, `story: ${story.out}`);
  assert.ok(!fs.existsSync(r.swt('201')), 'no story worktree was created');
  const merge = run('merge', '--feature-worktree', r.fwt, '--branch', 'story/201-a', '--expect', 'feature/1-x',
    '--test', 'node -e "process.exit(0)"', '--message', 'Merge story #201');
  assert.equal(merge.code, 2, `merge: ${merge.out}`);
  const remove = run('remove', '--home', r.home, '--feature-worktree', r.fwt, '--path', r.swt('201'), '--branch', 'story/201-a');
  assert.equal(remove.code, 2, `remove: ${remove.out}`);
  // Companions: the kept commands still work, and the usage line no longer names the retired ones.
  const bogus = run('bogus');
  assert.equal(bogus.code, 2, bogus.out);
  for (const kept of ['feature', 'check-branch', 'scratch', 'remove-scratch']) assert.match(bogus.out, new RegExp(kept), `${kept} is listed`);
  assert.doesNotMatch(bogus.out, /\bstory\b|\bmerge\b/, 'the retired commands are not');
});

test('Feature_PathIsAPlainFolder_RefusedWithAClearReason', () => {
  const r = repo();
  fs.mkdirSync(path.join(r.fwt, 'lib'), { recursive: true });
  const s = run('feature', '--home', r.home, '--path', r.fwt, '--branch', 'feature/1-x');
  assert.equal(s.code, 1, s.out);
  assert.match(s.out, /exists and is not a git worktree/);
  assert.doesNotMatch(s.out, /branch-moved/);
});

// ── git lock files held by another session (F73 #82, AC6) ─────────────

function plantRefLock(r) {
  const lockDir = path.join(r.home, '.git', 'refs', 'heads', 'feature');
  fs.mkdirSync(lockDir, { recursive: true });
  const lock = path.join(lockDir, 'x.lock');
  fs.writeFileSync(lock, '');
  return lock;
}

test('Feature_RefLockHeldBriefly_RetriedAndCreated', async () => {
  const r = repo();
  const lock = plantRefLock(r);
  const child = spawn(process.execPath, [SCRIPT, 'feature', '--home', r.home, '--path', r.fwt, '--branch', 'feature/x'], { encoding: 'utf8' });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const done = new Promise((resolve) => child.on('close', resolve));
  // Timing is the criterion: the other session's lock is held for a second, then released.
  setTimeout(() => fs.rmSync(lock, { force: true }), 1000);
  const code = await done;
  assert.equal(code, 0, out);
  assert.match(out, /created /);
  assert.equal(git(r.fwt, 'branch', '--show-current'), 'feature/x');
});

test('Feature_LockNeverReleased_NamesTheLock', () => {
  const r = repo();
  const lock = plantRefLock(r);
  const f = run('feature', '--home', r.home, '--path', r.fwt, '--branch', 'feature/x');
  assert.equal(f.code, 1, f.out);
  assert.match(f.out, /x\.lock is held: another git command is running, or one stopped and left it; check that no other git process is running/);
  assert.ok(fs.existsSync(lock), 'the run never deletes a lock itself');
  assert.ok(!fs.existsSync(r.fwt), 'no worktree was made');
  // Companion: a real failure that is not a lock is not retried or reworded.
  const plain = repo();
  fs.mkdirSync(path.join(plain.fwt, 'lib'), { recursive: true });
  const p = run('feature', '--home', plain.home, '--path', plain.fwt, '--branch', 'feature/1-x');
  assert.equal(p.code, 1, p.out);
  assert.doesNotMatch(p.out, /is held/);
});

// A4: `worktree.js git -- <args...>` runs one git command in the current folder with the same lock retry,
// so the story commit, the stuck-story restore and the PR push survive another session's lock file.
function runIn(cwd, ...args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd });
  return { code: r.status, out: r.stdout + r.stderr };
}

test('Git_IndexLockHeldBriefly_RetriedAndTheCommandSucceeds', async () => {
  const r = repo();
  fs.writeFileSync(path.join(r.home, 'new.txt'), 'x\n');
  const lock = path.join(r.home, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  const child = spawn(process.execPath, [SCRIPT, 'git', '--', 'add', '--', 'new.txt'], { cwd: r.home });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const done = new Promise((resolve) => child.on('close', resolve));
  // Timing is the criterion: the other session's lock is held for a second, then released.
  setTimeout(() => fs.rmSync(lock, { force: true }), 1000);
  const code = await done;
  assert.equal(code, 0, out);
  assert.match(git(r.home, 'status', '--porcelain'), /^A {2}new\.txt$/m, 'the add really happened');
});

test('Git_LockNeverReleased_NamesItAndNeverDeletesIt_AndAPlainFailureIsNotRetried', () => {
  const r = repo();
  fs.writeFileSync(path.join(r.home, 'new.txt'), 'x\n');
  const lock = path.join(r.home, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  const held = runIn(r.home, 'git', '--', 'add', '--', 'new.txt');
  assert.equal(held.code, 1, held.out);
  assert.match(held.out, /index\.lock is held/);
  assert.match(held.out, /check that no other git process is running/);
  assert.doesNotMatch(held.out, /remove it/, 'never tells the person to delete a lock');
  assert.ok(fs.existsSync(lock), 'the lock was never deleted');
  fs.rmSync(lock);
  // Companion: a failure that is not a lock comes back at once (no 2 s waits) with git's own message.
  const plain = runIn(r.home, 'git', '--', 'restore', '--worktree', '--', 'no-such-file');
  assert.equal(plain.code, 1, plain.out);
  assert.match(plain.out, /no-such-file/);
  assert.doesNotMatch(plain.out, /is held/, 'not retried: no is-held line');
  // And no git arguments is a usage error.
  assert.equal(runIn(r.home, 'git', '--').code, 2);
});

// A non-lock failure that merely contains the words "cannot lock ref" (a branch `feature` already
// exists, so `feature/x` cannot be made) is not a lock held by another session: not retried.
test('Feature_CannotLockRefThatIsNotALockFile_IsNotRetried', () => {
  const r = repo();
  git(r.home, 'branch', 'feature');
  const f = run('feature', '--home', r.home, '--path', r.fwt, '--branch', 'feature/x');
  assert.equal(f.code, 1, f.out);
  assert.match(f.out, /cannot lock ref/, 'git really did say cannot lock ref');
  assert.doesNotMatch(f.out, /is held/, 'not retried: no is-held line');
});

// A line the remote printed (prefixed `remote:`) is never this machine's lock file.
test('Git_RemoteSaysLockFileExists_IsNotRetried', () => {
  const r = repo();
  const bare = path.join(r.root, 'origin.git');
  const counter = path.join(r.root, 'attempts.txt');
  git(r.root, 'init', '-q', '--bare', '-b', 'main', bare);
  const hook = path.join(bare, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, `#!/bin/sh\necho 1 >> "${counter}"\necho "Unable to create '/srv/x.lock': File exists." >&2\nexit 1\n`);
  fs.chmodSync(hook, 0o755);
  git(r.home, 'remote', 'add', 'origin', bare);
  git(r.home, 'checkout', '-q', '-b', 'feature/y');
  const p = runIn(r.home, 'git', '--', 'push', '-u', 'origin', 'feature/y');
  assert.equal(p.code, 1, p.out);
  assert.match(p.out, /remote: Unable to create/, 'the remote line really came through');
  assert.doesNotMatch(p.out, /is held/);
  assert.equal(fs.readFileSync(counter, 'utf8').trim().split('\n').length, 1, 'not retried: the remote ran once');
});

test('Git_RemoteSaysLockFileExists_SlowRemote_IsNotRetried', () => {
  const r = repo();
  const bare = path.join(r.root, 'origin.git');
  const counter = path.join(r.root, 'attempts.txt');
  git(r.root, 'init', '-q', '--bare', '-b', 'main', bare);
  const hook = path.join(bare, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, `#!/bin/sh\necho 1 >> "${counter}"\nsleep 2\necho "Unable to create '/srv/x.lock': File exists." >&2\nexit 1\n`);
  fs.chmodSync(hook, 0o755);
  git(r.home, 'remote', 'add', 'origin', bare);
  git(r.home, 'checkout', '-q', '-b', 'feature/y');
  const p = runIn(r.home, 'git', '--', 'push', '-u', 'origin', 'feature/y');
  assert.equal(p.code, 1, p.out);
  assert.match(p.out, /remote: Unable to create/, 'the remote line really came through');
  assert.doesNotMatch(p.out, /is held/);
  assert.equal(fs.readFileSync(counter, 'utf8').trim().split('\n').length, 1, 'not retried: the remote ran once');
});

// ── `git --` runs only the run's own fixed shapes (round 2, item 1a) ─────────

test('Git_EachAllowedShape_Runs', () => {
  const r = repo();
  const bare = path.join(r.root, 'origin.git');
  git(r.root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(r.home, 'remote', 'add', 'origin', bare);
  fs.writeFileSync(path.join(r.home, 'new.txt'), 'x\n');
  // add -N -- <paths>: intent to add
  const n = runIn(r.home, 'git', '--', 'add', '-N', '--', 'new.txt');
  assert.equal(n.code, 0, n.out);
  assert.match(git(r.home, 'status', '--porcelain'), /^ ?A new\.txt$/m); // the helper trims the leading space of the first line
  // add -- <paths>, with a -C prefix from another folder
  const a = runIn(r.root, 'git', '--', '-C', r.home, 'add', '--', 'new.txt');
  assert.equal(a.code, 0, a.out);
  assert.match(git(r.home, 'status', '--porcelain'), /^A {2}new\.txt$/m);
  // restore --staged --worktree --source=HEAD -- <paths> takes the new file out of both
  const re = runIn(r.home, 'git', '--', 'restore', '--staged', '--worktree', '--source=HEAD', '--', 'new.txt');
  assert.equal(re.code, 0, re.out);
  assert.equal(fs.existsSync(path.join(r.home, 'new.txt')), false, 'the new file is gone from the tree');
  // restore --worktree -- <paths> puts a changed tracked file back
  fs.writeFileSync(path.join(r.home, 'app.txt'), 'changed\n');
  const rw = runIn(r.home, 'git', '--', 'restore', '--worktree', '--', 'app.txt');
  assert.equal(rw.code, 0, rw.out);
  assert.equal(fs.readFileSync(path.join(r.home, 'app.txt'), 'utf8'), 'line 1\n');
  // commit -F <file>
  fs.writeFileSync(path.join(r.home, 'c.txt'), 'c\n');
  git(r.home, 'add', '--', 'c.txt');
  const msg = path.join(r.root, 'msg.txt');
  fs.writeFileSync(msg, 'feat: c\n');
  const c = runIn(r.home, 'git', '--', '-C', r.home, 'commit', '-F', msg);
  assert.equal(c.code, 0, c.out);
  assert.equal(git(r.home, 'log', '-1', '--format=%s'), 'feat: c');
  // push -u origin <branch>
  git(r.home, 'checkout', '-q', '-b', 'feature/z');
  const p = runIn(r.home, 'git', '--', 'push', '-u', 'origin', 'feature/z');
  assert.equal(p.code, 0, p.out);
  assert.match(git(r.root, '--git-dir', bare, 'branch', '--list'), /feature\/z/);
});

test('Git_RefusedFlagsAndSubcommands_Exit2_AndGitNeverRuns', () => {
  const r = repo();
  const bare = path.join(r.root, 'origin.git');
  git(r.root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(r.home, 'remote', 'add', 'origin', bare);
  fs.writeFileSync(path.join(r.home, 'app.txt'), 'dirty\n');
  const refused = [
    ['push', '--force', 'origin', 'feature/x'],
    ['push', '-f', 'origin', 'feature/x'],
    ['push', '-u', 'origin', '+feature/x'],
    ['push', 'origin', '+main:main'],
    ['push', '--mirror', 'origin'],
    ['push', '--delete', 'origin', 'feature/x'],
    ['push', '-u', 'origin', 'feature/x', '--force'],
    ['push', '--upload-pack=evil', '-u', 'origin', 'feature/x'],
    ['push', '--receive-pack=evil', '-u', 'origin', 'feature/x'],
    ['push', '--exec=evil', '-u', 'origin', 'feature/x'],
    ['-c', 'core.hooksPath=/x', 'add', '--', 'app.txt'],
    ['-C', r.home, '-c', 'core.hooksPath=/x', 'add', '--', 'app.txt'],
    ['checkout', '--', 'app.txt'],
    ['reset', '--hard'],
    ['config', 'user.name', 'x'],
    ['commit', '-m', 'x'],
    ['commit', '-F', 'f', '--amend'],
    ['add', '.'],
    ['restore', '--source=other', '--', 'app.txt'],
    ['push', '-u', 'origin', '--bad'],
  ];
  for (const args of refused) {
    const s = runIn(r.home, 'git', '--', ...args);
    assert.equal(s.code, 2, `${args.join(' ')}: ${s.out}`);
    assert.match(s.out, /refused/, `${args.join(' ')} is named as refused`);
  }
  // Companions: git never ran (the dirty file was not restored, nothing was pushed or configured).
  assert.equal(fs.readFileSync(path.join(r.home, 'app.txt'), 'utf8'), 'dirty\n');
  assert.equal(git(r.root, '--git-dir', bare, 'branch', '--list'), '');
  assert.equal(spawnSync('git', ['config', '--get', 'user.name'], { cwd: r.home, encoding: 'utf8' }).stdout.trim(), 'Test');
  // The refusal names the offending thing.
  assert.match(runIn(r.home, 'git', '--', 'push', '--force', 'origin', 'x').out, /--force/);
  assert.match(runIn(r.home, 'git', '--', 'reset', '--hard').out, /reset/);
});

// Round 4, item 3: add and restore take only named files; push takes only the run's own branches.
test('Git_AddAndRestoreWithABroadPath_RefusedAndGitNeverRuns', () => {
  const r = repo();
  fs.mkdirSync(path.join(r.home, 'sub'));
  fs.writeFileSync(path.join(r.home, 'sub', 'in.txt'), 'x\n');
  fs.writeFileSync(path.join(r.home, 'app.txt'), 'dirty\n');
  const broad = ['.', '..', ':/', ':(top)app.txt', ':!app.txt', 'sub', './sub', 'sub/'];
  for (const sub of [['add'], ['add', '-N'], ['restore', '--worktree'], ['restore', '--staged', '--worktree', '--source=HEAD']]) {
    for (const p of broad) {
      const s = runIn(r.home, 'git', '--', ...sub, '--', p);
      assert.equal(s.code, 2, `${sub.join(' ')} -- ${p}: ${s.out}`);
      assert.match(s.out, /refused/, `${sub.join(' ')} -- ${p}`);
    }
    // a named file beside a broad one is still refused
    assert.equal(runIn(r.home, 'git', '--', ...sub, '--', 'app.txt', '.').code, 2);
  }
  // With -C the directory is looked up in that folder, not in the caller's.
  assert.equal(runIn(r.root, 'git', '--', '-C', r.home, 'add', '--', 'sub').code, 2);
  // Companions: git never ran.
  assert.equal(fs.readFileSync(path.join(r.home, 'app.txt'), 'utf8'), 'dirty\n');
  assert.doesNotMatch(git(r.home, 'status', '--porcelain'), /^A/m);
});

test('Git_AddAndRestoreWithNamedFiles_StillRun', () => {
  const r = repo();
  fs.mkdirSync(path.join(r.home, 'sub'));
  fs.writeFileSync(path.join(r.home, 'sub', 'in.txt'), 'x\n');
  fs.writeFileSync(path.join(r.home, 'app.txt'), 'dirty\n');
  const a = runIn(r.home, 'git', '--', 'add', '--', 'sub/in.txt', 'app.txt');
  assert.equal(a.code, 0, a.out);
  assert.match(git(r.home, 'status', '--porcelain'), /A {2}sub\/in\.txt/);
  const re = runIn(r.root, 'git', '--', '-C', r.home, 'restore', '--staged', '--worktree', '--source=HEAD', '--', 'sub/in.txt', 'app.txt');
  assert.equal(re.code, 0, re.out);
  assert.equal(fs.readFileSync(path.join(r.home, 'app.txt'), 'utf8'), 'line 1\n');
});

test('Git_PushOfABranchThatIsNotTheRunsOwn_RefusedAndNothingPushed', () => {
  const r = repo();
  const bare = path.join(r.root, 'origin.git');
  git(r.root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(r.home, 'remote', 'add', 'origin', bare);
  for (const b of ['main', 'master', 'HEAD', 'refs/heads/main', 'refs/tags/v1', 'develop', 'release/1']) {
    const s = runIn(r.home, 'git', '--', 'push', '-u', 'origin', b);
    assert.equal(s.code, 2, `${b}: ${s.out}`);
    assert.match(s.out, /refused/, b);
  }
  assert.equal(git(r.root, '--git-dir', bare, 'branch', '--list'), '', 'nothing was pushed');
  git(r.home, 'checkout', '-q', '-b', 'implement/42-x');
  assert.equal(runIn(r.home, 'git', '--', 'push', '-u', 'origin', 'implement/42-x').code, 0, 'the run\'s own implement/ branch is pushed');
  assert.match(git(r.root, '--git-dir', bare, 'branch', '--list'), /implement\/42-x/);
});

// Round 5, item 2: push takes only the branch that is checked out in the folder git runs in.
function withOrigin(r) {
  const bare = path.join(r.root, 'origin.git');
  git(r.root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(r.home, 'remote', 'add', 'origin', bare);
  return bare;
}

test('Git_PushOfTheCheckedOutFixBranch_Runs', () => {
  const r = repo();
  const bare = withOrigin(r);
  git(r.home, 'checkout', '-q', '-b', 'fix/x');
  const p = runIn(r.home, 'git', '--', 'push', '-u', 'origin', 'fix/x');
  assert.equal(p.code, 0, p.out);
  assert.match(git(r.root, '--git-dir', bare, 'branch', '--list'), /fix\/x/);
  // with -C, "checked out" is read in that folder, not in the caller's
  git(r.home, 'checkout', '-q', '-b', 'chore/y');
  const c = runIn(r.root, 'git', '--', '-C', r.home, 'push', '-u', 'origin', 'chore/y');
  assert.equal(c.code, 0, c.out);
});

test('Git_PushOfABranchThatIsNotTheCheckedOutOne_Refused', () => {
  const r = repo();
  const bare = withOrigin(r);
  git(r.home, 'branch', 'fix/other');
  git(r.home, 'checkout', '-q', '-b', 'fix/x');
  for (const b of ['fix/other', 'feature/x', 'fix/x2']) {
    const s = runIn(r.home, 'git', '--', 'push', '-u', 'origin', b);
    assert.equal(s.code, 2, `${b}: ${s.out}`);
    assert.match(s.out, /refused/, b);
  }
  assert.equal(git(r.root, '--git-dir', bare, 'branch', '--list'), '', 'nothing was pushed');
});

test('Git_PushOfMainOrMasterEvenWhenCheckedOut_Refused', () => {
  const r = repo();
  const bare = withOrigin(r);
  assert.equal(runIn(r.home, 'git', '--', 'push', '-u', 'origin', 'main').code, 2, 'main is checked out here');
  git(r.home, 'checkout', '-q', '-b', 'master');
  const s = runIn(r.home, 'git', '--', 'push', '-u', 'origin', 'master');
  assert.equal(s.code, 2, s.out);
  assert.match(s.out, /refused/);
  assert.equal(git(r.root, '--git-dir', bare, 'branch', '--list'), '', 'nothing was pushed');
});

// The push line the SKILL's Rework mode tells the run to type must be one the wrapper accepts for a
// head branch that is not feature/ or implement/ (pins the two together).
test('Git_ReworkPushLineInTheSkill_AcceptedForAFixHead', () => {
  const skill = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8');
  const section = skill.match(/## Rework mode[\s\S]*?(?=\n## )/)[0];
  const line = section.split('\n').find((l) => /worktree\.js" git -- push -u origin /.test(l));
  assert.ok(line, 'the Rework mode section has a push line through worktree.js');
  const m = line.match(/git -- push -u origin "<[^>]*>"/);
  assert.ok(m, `the push line names the branch as a quoted placeholder: ${line}`);
  const r = repo();
  const bare = withOrigin(r);
  git(r.home, 'checkout', '-q', '-b', 'fix/x');
  const p = runIn(r.home, 'git', '--', 'push', '-u', 'origin', 'fix/x'); // "<head branch>" := fix/x
  assert.equal(p.code, 0, p.out);
  assert.match(git(r.root, '--git-dir', bare, 'branch', '--list'), /fix\/x/);
});

// Round 5, item 3: a tracked folder moved away from disk is still a folder.
test('Git_AddAndRestoreOfATrackedFolderMissingFromDisk_Refused', () => {
  const r = repo();
  fs.mkdirSync(path.join(r.home, 'sub'));
  fs.writeFileSync(path.join(r.home, 'sub', 'in.txt'), 'x\n');
  git(r.home, 'add', '.');
  git(r.home, 'commit', '-q', '-m', 'sub');
  fs.renameSync(path.join(r.home, 'sub'), path.join(r.root, 'moved-away'));
  for (const sub of [['add'], ['restore', '--worktree'], ['restore', '--staged', '--worktree', '--source=HEAD']]) {
    for (const p of ['sub', 'sub/']) {
      const s = runIn(r.home, 'git', '--', ...sub, '--', p);
      assert.equal(s.code, 2, `${sub.join(' ')} -- ${p}: ${s.out}`);
      assert.match(s.out, /refused/);
    }
  }
  // companion: a deleted tracked FILE is still restorable
  fs.rmSync(path.join(r.home, 'app.txt'));
  assert.equal(runIn(r.home, 'git', '--', 'restore', '--worktree', '--', 'app.txt').code, 0);
  assert.equal(fs.existsSync(path.join(r.home, 'app.txt')), true);
});

// A file name holding `[ * ?` is a name, never a pattern: git reads the paths literally.
const put = (dir, name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
const staged = (dir) => git(dir, 'diff', '--cached', '--name-only').split('\n').filter(Boolean).sort();
const read = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');

for (const [named, sibling] of [['app/[id]/page.tsx', 'app/i/page.tsx'], ['[ab].txt', 'a.txt']]) {
  test(`Git_AddAndRestoreOfANameThatReadsAsAPattern_TouchThatFileOnly: ${named}`, () => {
    const r = repo();
    put(r.home, named, 'one\n');
    put(r.home, sibling, 'one\n');
    const added = runIn(r.home, 'git', '--', 'add', '--', named);
    assert.equal(added.code, 0, added.out);
    assert.deepEqual(staged(r.home), [named]);
    git(r.home, 'add', '-A');
    git(r.home, 'commit', '-q', '-m', 'both');
    put(r.home, named, 'two\n');
    put(r.home, sibling, 'two\n');
    const back = runIn(r.home, 'git', '--', 'restore', '--worktree', '--', named);
    assert.equal(back.code, 0, back.out);
    assert.equal(read(r.home, named), 'one\n');
    assert.equal(read(r.home, sibling), 'two\n', 'the sibling keeps its change');
    // in git but gone from disk: the deletion is staged, then taken back
    fs.rmSync(path.join(r.home, named));
    const gone = runIn(r.home, 'git', '--', 'add', '--', named);
    assert.equal(gone.code, 0, gone.out);
    assert.deepEqual(staged(r.home), [named]);
    const restored = runIn(r.home, 'git', '--', 'restore', '--staged', '--worktree', '--source=HEAD', '--', named);
    assert.equal(restored.code, 0, restored.out);
    assert.equal(read(r.home, named), 'one\n');
    assert.equal(read(r.home, sibling), 'two\n');
  });
}

test('Git_APatternThatNamesNoFile_FailsAndTouchesNothing', () => {
  const r = repo();
  put(r.home, 'other.txt', 'x\n');
  put(r.home, 'app.txt', 'dirty\n');
  for (const sub of [['add'], ['restore', '--worktree']]) {
    for (const p of ['*.txt', 'a?p.txt', '[a]pp.txt', '*']) {
      const s = runIn(r.home, 'git', '--', ...sub, '--', p);
      assert.equal(s.code, 1, `${sub[0]} -- ${p}: ${s.out}`);
    }
  }
  assert.deepEqual(staged(r.home), []);
  assert.equal(read(r.home, 'app.txt'), 'dirty\n');
});

test('Git_AStarInAName_AddsAndRestoresThatFileOnly', { skip: process.platform === 'win32' && 'Windows has no * in file names' }, () => {
  const r = repo();
  put(r.home, '*.txt', 'one\n');
  put(r.home, 'other.txt', 'one\n');
  const added = runIn(r.home, 'git', '--', 'add', '--', '*.txt');
  assert.equal(added.code, 0, added.out);
  assert.deepEqual(staged(r.home), ['*.txt']);
  git(r.home, 'add', '-A');
  git(r.home, 'commit', '-q', '-m', 'both');
  put(r.home, '*.txt', 'two\n');
  put(r.home, 'other.txt', 'two\n');
  const back = runIn(r.home, 'git', '--', 'restore', '--worktree', '--', '*.txt');
  assert.equal(back.code, 0, back.out);
  assert.equal(read(r.home, '*.txt'), 'one\n');
  assert.equal(read(r.home, 'other.txt'), 'two\n');
});

test('Git_ATrackedPatternNamedFolderMissingFromDisk_StillRefused', () => {
  const r = repo();
  put(r.home, 'app/[id]/page.tsx', 'x\n');
  git(r.home, 'add', '.');
  git(r.home, 'commit', '-q', '-m', 'page');
  fs.renameSync(path.join(r.home, 'app', '[id]'), path.join(r.root, 'moved-away'));
  const s = runIn(r.home, 'git', '--', 'add', '--', 'app/[id]');
  assert.equal(s.code, 2, s.out);
  assert.match(s.out, /tracked folder/);
});

// ── One push at the end (#6j2VQwhfrHJfqMm2) ─────────────────────────

test('Push_TwoStories_OriginHasNothingUntilTheOnePush (AC1)', () => {
  const r = repo();
  const bare = withOrigin(r);
  git(r.home, 'push', '-q', 'origin', 'main');
  const main = git(r.root, '--git-dir', bare, 'rev-parse', 'main');
  feature(r);
  const msg = path.join(r.root, 'msg.txt');
  const commits = [1, 2].map((story) => {
    fs.writeFileSync(path.join(r.fwt, `s${story}.txt`), `story ${story}\n`);
    fs.writeFileSync(msg, `feat: story ${story}\n`);
    assert.equal(runIn(r.fwt, 'git', '--', 'add', '--', `s${story}.txt`).code, 0);
    const c = runIn(r.fwt, 'git', '--', 'commit', '-F', msg);
    assert.equal(c.code, 0, c.out);
    assert.equal(git(r.fwt, 'ls-remote', '--heads', 'origin', 'feature/1-x'), '', `nothing on origin after story ${story}`);
    return git(r.fwt, 'rev-parse', 'HEAD');
  });
  const p = runIn(r.fwt, 'git', '--', 'push', '-u', 'origin', 'feature/1-x');
  assert.equal(p.code, 0, p.out);
  assert.equal(git(r.root, '--git-dir', bare, 'rev-parse', 'feature/1-x'), commits[1]);
  assert.equal(git(r.root, '--git-dir', bare, 'rev-parse', 'feature/1-x~1'), commits[0]);
  assert.equal(git(r.root, '--git-dir', bare, 'rev-parse', 'main'), main, 'origin main has not moved');
  const progress = path.join(__dirname, '..', 'bin', 'progress.js');
  const logged = spawnSync(process.execPath, [progress, '--root', r.home, '--feature', '1', '-', 'branch-pushed', 'shipping', '2 commits scanned, 0 found'], { encoding: 'utf8' });
  assert.equal(logged.status, 0, logged.stderr);
  const log = fs.readFileSync(path.join(r.home, 'tasks', 'features', '1', 'progress.log'), 'utf8');
  assert.equal(log.match(/event=branch-pushed /g).length, 1);
});

test('Push_FailureMessage_HidesTheSignIn (AC3)', () => {
  const r = repo();
  const bare = withOrigin(r);
  const hook = path.join(bare, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\necho "cannot reach https://SIGNINUSER:PLANTED-FIND@example.invalid/shop.git" >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  git(r.home, 'checkout', '-q', '-b', 'feature/y');
  const p = runIn(r.home, 'git', '--', 'push', '-u', 'origin', 'feature/y');
  assert.equal(p.code, 1, p.out);
  assert.match(p.out, /cannot reach https:\/\/\S*example\.invalid\/shop\.git/, "git's message is still there, with the host");
  assert.doesNotMatch(p.out, /SIGNINUSER|PLANTED-FIND/, 'the sign-in inside the address is blanked');
});

test('CheckBranch_ReportsAMovedBranch', () => {
  const r = repo();
  feature(r);
  assert.equal(run('check-branch', '--path', r.fwt, '--expect', 'feature/1-x').code, 0);
  git(r.fwt, 'checkout', '-q', '-b', 'other');
  const c = run('check-branch', '--path', r.fwt, '--expect', 'feature/1-x');
  assert.equal(c.code, 5, c.out);
});

// ── Prove it's scratch copy (F6 #60) ─────────────────────────────────

test('Scratch_DetachedCopyAtTheFeatureBranch_NoBranchCreated', () => {
  const r = repo();
  run('feature', '--home', r.home, '--path', r.fwt, '--branch', 'feature/1-x');
  const branches = git(r.home, 'branch', '--list');
  const p = path.join(r.root, 'shop-f1-prove');
  const s = run('scratch', '--home', r.home, '--path', p, '--from', 'feature/1-x');
  assert.equal(s.code, 0, s.out);
  assert.equal(git(p, 'branch', '--show-current'), '', 'detached');
  assert.equal(git(r.home, 'branch', '--list'), branches, 'no branch was added');
  assert.equal(run('scratch', '--home', r.home, '--path', p, '--from', 'feature/1-x').code, 1, 'an existing path is refused');
});

test('RemoveScratch_ABrokenLineNotPutBack_IsRefused', () => {
  const r = repo();
  const p = path.join(r.root, 'shop-prove');
  run('scratch', '--home', r.home, '--path', p, '--from', 'main');
  fs.writeFileSync(path.join(p, 'app.txt'), 'line 1 broken\n');
  const refused = run('remove-scratch', '--home', r.home, '--path', p);
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /not-clean: [\s\S]*app\.txt/);
  assert.ok(fs.existsSync(p), 'never forced');
  fs.writeFileSync(path.join(p, 'app.txt'), 'line 1\n');
  const ok = run('remove-scratch', '--home', r.home, '--path', p);
  assert.equal(ok.code, 0, ok.out);
  assert.ok(!fs.existsSync(p));
});

test('RemoveScratch_AWorktreeOnABranch_IsNeverRemoved', () => {
  const r = repo();
  run('feature', '--home', r.home, '--path', r.fwt, '--branch', 'feature/1-x');
  const c = run('remove-scratch', '--home', r.home, '--path', r.fwt);
  assert.equal(c.code, 1, c.out);
  assert.match(c.out, /not a scratch copy/);
  assert.ok(fs.existsSync(r.fwt));
});

// ── story #6jG5GQXGgM2jvqH2, AC5: a Feature that gets another story ──────────
// The folder is made ready by `feature --carry-on`, then the existing `catch-up` brings origin's base in.

// The Feature has one commit of its own, and main on origin has moved since; the home repo has not fetched.
function carried(t) {
  const r = originRepo();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true, maxRetries: 5 }));
  const work = commit(r.wt, { 'story.txt': 'story 1\n' }, 'feat: story 1');
  const newest = advanceMain(r, { 'new.txt': 'newer\n' });
  return { ...r, work, newest };
}

const carryOn = (r) => run('feature', '--home', r.home, '--path', r.wt, '--branch', BRANCH, '--base', 'main', '--carry-on');

function assertReady(r, { keepsWork = true } = {}) {
  const made = carryOn(r);
  assert.equal(made.code, 0, made.out);
  const caught = run('catch-up', '--path', r.wt, '--branch', BRANCH, '--base', 'main', '--feature', '1', '--root', r.home);
  assert.equal(caught.code, 0, caught.out);
  assert.equal(inRepo(r.wt, 'branch', '--show-current'), BRANCH);
  const listed = inRepo(r.home, 'worktree', 'list', '--porcelain');
  assert.equal(listed.split('\n').filter((l) => l === `branch refs/heads/${BRANCH}`).length, 1, listed);
  const log = inRepo(r.wt, 'log', '--format=%H').split('\n');
  assert.ok(log.includes(r.newest), 'the newest commit of the base branch is in the folder');
  if (keepsWork) assert.ok(log.includes(r.work), "the Feature's own commit is in the folder");
  assert.equal(inRepo(r.home, 'branch', '--show-current'), 'main', 'the home folder stays on main');
}

// The branch is on origin too, and this computer keeps no memory of that.
function pushThenForget(r) {
  inRepo(r.wt, 'push', '-q', 'origin', BRANCH);
  inRepo(r.home, 'worktree', 'remove', r.wt);
  inRepo(r.home, 'branch', '-q', '-D', BRANCH);
  inRepo(r.home, 'update-ref', '-d', `refs/remotes/origin/${BRANCH}`);
}

test('feature --carry-on finds the branch wherever it is: the folder is there (AC5)', (t) => {
  assertReady(carried(t));
});

test('feature --carry-on finds the branch wherever it is: the folder has uncommitted work (AC5)', (t) => {
  const r = carried(t);
  fs.writeFileSync(path.join(r.wt, 'story.txt'), 'half done\n');
  fs.writeFileSync(path.join(r.wt, 'untracked.txt'), 'not yet added\n');
  const made = carryOn(r);
  assert.equal(made.code, 0, made.out);
  assert.equal(inRepo(r.wt, 'branch', '--show-current'), BRANCH);
  assert.equal(fs.readFileSync(path.join(r.wt, 'story.txt'), 'utf8'), 'half done\n');
  assert.equal(fs.readFileSync(path.join(r.wt, 'untracked.txt'), 'utf8'), 'not yet added\n');
});

test('feature --carry-on finds the branch wherever it is: only the branch is here (AC5)', (t) => {
  const r = carried(t);
  inRepo(r.home, 'worktree', 'remove', r.wt);
  assertReady(r);
});

test('feature --carry-on finds the branch wherever it is: the folder was deleted by hand (AC5)', (t) => {
  const r = carried(t);
  fs.rmSync(r.wt, { recursive: true, force: true, maxRetries: 5 });
  assertReady(r);
});

test('feature --carry-on finds the branch wherever it is: it is only on origin (AC5)', (t) => {
  const r = carried(t);
  pushThenForget(r);
  assertReady(r);
});

test('feature --carry-on finds the branch wherever it is: it is gone everywhere (AC5)', (t) => {
  const r = carried(t);
  pushThenForget(r);
  inRepo(r.other, 'push', '-q', 'origin', '--delete', BRANCH);
  assert.equal(inRepo(r.other, 'ls-remote', '--heads', 'origin', BRANCH), '', 'companion: origin no longer has it');
  assertReady(r, { keepsWork: false });
  assert.equal(inRepo(r.wt, 'rev-parse', 'HEAD'), r.newest, "made again from the base branch on origin, not from this computer's old main");
});

// A paused build: work that is staged, unstaged, untracked, and one file both staged and edited again.
function paused(t, onBase) {
  const r = originRepo({ 'app.txt': 'line 1\n', 'staged.txt': 'old\n', 'both.txt': 'old\n' });
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true, maxRetries: 5 }));
  commit(r.wt, { 'story.txt': 'story 1\n' }, 'feat: story 1');
  const newest = advanceMain(r, onBase);
  return { ...r, newest };
}
const write = (r, file, text) => fs.writeFileSync(path.join(r.wt, file), text);
const readIn = (r, file) => fs.readFileSync(path.join(r.wt, file), 'utf8');
const catchUpKeeping = (r) => run('catch-up', '--path', r.wt, '--branch', BRANCH, '--base', 'main', '--feature', '1', '--root', r.home, '--keep-uncommitted');

test('a paused build gets the newest base code and keeps its uncommitted work (AC5)', (t) => {
  const r = paused(t, { 'new.txt': 'newer\n' });
  write(r, 'staged.txt', 'staged work\n');
  write(r, 'both.txt', 'staged half\n');
  inRepo(r.wt, 'add', '--', 'staged.txt', 'both.txt');
  write(r, 'both.txt', 'unstaged half\n');
  write(r, 'app.txt', 'unstaged work\n');
  write(r, 'untracked.txt', 'not yet added\n');

  const made = carryOn(r);
  assert.equal(made.code, 0, made.out);
  const caught = catchUpKeeping(r);
  assert.equal(caught.code, 0, caught.out);

  assert.equal(inRepo(r.wt, 'branch', '--show-current'), BRANCH);
  assert.ok(inRepo(r.wt, 'log', '--format=%H').split('\n').includes(r.newest), 'the newest base commit is in the branch');
  assert.equal(readIn(r, 'new.txt'), 'newer\n');
  assert.equal(readIn(r, 'staged.txt'), 'staged work\n');
  assert.equal(readIn(r, 'both.txt'), 'unstaged half\n');
  assert.equal(readIn(r, 'app.txt'), 'unstaged work\n');
  assert.equal(readIn(r, 'untracked.txt'), 'not yet added\n');
  assert.deepStrictEqual(inRepo(r.wt, 'diff', '--cached', '--name-only').split('\n'), ['both.txt', 'staged.txt'], 'what was staged is staged, and only that');
  assert.equal(inRepo(r.wt, 'show', ':staged.txt'), 'staged work');
  assert.equal(inRepo(r.wt, 'show', ':both.txt'), 'staged half');
});

for (const [name, { onBase, file, stage }] of Object.entries({
  'an unstaged change': { onBase: { 'app.txt': 'base line\n' }, file: 'app.txt', stage: false },
  'a staged change': { onBase: { 'staged.txt': 'base line\n' }, file: 'staged.txt', stage: true },
  'an untracked file': { onBase: { 'added.txt': 'base line\n' }, file: 'added.txt', stage: false },
})) {
  test(`new base code on the same lines as ${name} changes nothing and names the file (AC5)`, (t) => {
    const r = paused(t, onBase);
    write(r, file, 'my line\n');
    if (stage) inRepo(r.wt, 'add', '--', file);
    write(r, 'story.txt', 'no clash here\n');
    const made = carryOn(r);
    assert.equal(made.code, 0, made.out);
    const head = inRepo(r.wt, 'rev-parse', 'HEAD');
    const status = inRepo(r.wt, 'status', '--porcelain');
    const staged = inRepo(r.wt, 'diff', '--cached');

    const caught = catchUpKeeping(r);
    assert.notEqual(caught.code, 0, caught.out);
    assert.notEqual(caught.code, 2, caught.out);
    assert.match(caught.out, /clash/i);
    assert.ok(caught.out.includes(file), `names ${file}: ${caught.out}`);
    assert.ok(!caught.out.includes('story.txt'), `names only what clashes: ${caught.out}`);

    assert.equal(inRepo(r.wt, 'rev-parse', 'HEAD'), head);
    assert.equal(inRepo(r.wt, 'status', '--porcelain'), status);
    assert.equal(inRepo(r.wt, 'diff', '--cached'), staged);
    assert.equal(readIn(r, file), 'my line\n');
    assert.equal(readIn(r, 'story.txt'), 'no clash here\n');
    assert.equal(inRepo(r.wt, 'stash', 'list'), '', 'nothing is put away');
    assert.notEqual(spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: r.wt }).status, 0, 'no merge is left open');
  });
}
