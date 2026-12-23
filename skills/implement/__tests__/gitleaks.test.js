// Tests for skills/implement/bin/gitleaks.js, the scan inside `worktree.js git -- commit|push`
// (#6j2VQwhfrHJfqMm2). No test needs gitleaks: the stub in gitleaks-stub.js stands in for it.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BIN = path.join(__dirname, '..', 'bin');
const WORKTREE = path.join(BIN, 'worktree.js');
const { read, pushRanges, realPaths } = require(path.join(BIN, 'gitleaks.js'));
const { stubEnv, pathDirs, withPath } = require('./gitleaks-stub.js');
const WIN = process.platform === 'win32';

// A PATH with git and without any gitleaks, whatever this computer has installed.
function envWithoutGitleaks() {
  if (WIN) return withPath(pathDirs().filter((d) => !fs.existsSync(path.join(d, 'gitleaks.exe'))));
  const only = fs.mkdtempSync(path.join(os.tmpdir(), 'leaks-none-'));
  const gitPath = pathDirs().map((d) => path.join(d, 'git')).find((p) => fs.existsSync(p));
  fs.symlinkSync(gitPath, path.join(only, 'git'));
  return withPath([only]);
}

// ── a home repo on a Feature branch, with a bare origin ──────────────

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function write(home, file, content) {
  fs.writeFileSync(path.join(home, file), content);
  git(home, 'add', '--', file);
}

function commit(home, file, content) {
  write(home, file, content);
  git(home, 'commit', '-q', '-m', `change ${file}`);
  return git(home, 'rev-parse', 'HEAD');
}

function repo({ onOrigin } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leaks-'));
  const home = path.join(root, 'shop');
  const bare = path.join(root, 'origin.git');
  fs.mkdirSync(home);
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(home, 'init', '-q', '-b', 'main');
  git(home, 'config', 'user.email', 'test@example.com');
  git(home, 'config', 'user.name', 'Test');
  git(home, 'config', 'core.autocrlf', 'false');
  commit(home, 'app.txt', 'line 1\n');
  if (onOrigin) commit(home, onOrigin, 'PLANTED-FIND\n');
  git(home, 'remote', 'add', 'origin', bare);
  git(home, 'push', '-q', 'origin', 'main');
  git(home, 'checkout', '-q', '-b', 'feature/1-x');
  return { root, home, bare };
}

function wrapper(r, env, ...args) {
  const p = spawnSync(process.execPath, [WORKTREE, 'git', '--', ...args], { cwd: r.home, encoding: 'utf8', env });
  return { code: p.status, out: p.stdout + p.stderr };
}

function commitThroughWrapper(r, env) {
  const msg = path.join(r.root, 'msg.txt');
  fs.writeFileSync(msg, 'feat: a story\n');
  return wrapper(r, env, 'commit', '-F', msg);
}

const push = (r, env) => wrapper(r, env, 'push', '-u', 'origin', 'feature/1-x');
const originBranches = (r) => git(r.root, '--git-dir', r.bare, 'branch', '--list');

// ── tests ────────────────────────────────────────────────────────────

test('Read_EveryAnswerOfGitleaks (AC7)', () => {
  const clean = read({ status: 0, stderr: '3:04PM INF no leaks found\n', report: '[]' });
  assert.equal(clean.state, 'clean');

  const report = JSON.stringify([{ RuleID: 'generic-api-key', File: 'a.txt', StartLine: 2, Commit: 'abc1234', Match: 'PLANTED-FIND' }]);
  const found = read({ status: 42, stderr: '3:04PM WRN leaks found: 1\n', report });
  assert.equal(found.state, 'found');
  assert.deepEqual(found.finds, [{ commit: 'abc1234', file: 'a.txt', line: 2, kind: 'generic-api-key' }]);
  assert.doesNotMatch(JSON.stringify(found), /PLANTED-FIND/, 'the value is never passed on');

  const missing = read({ status: null, error: { code: 'ENOENT' }, stderr: '', report: '' });
  assert.equal(missing.state, 'missing');
  assert.match(missing.note, /^not scanned for pass\w+: gitleaks is not installed$/);

  const broken = read({ status: 1, stderr: '3:04PM FTL Failed to load config\n', report: '' });
  assert.equal(broken.state, 'failed');
  assert.match(broken.note, /^not scanned for pass\w+: gitleaks failed: .*Failed to load config/);

  // The real program exits 0 and says "no leaks found" when git gave it an error.
  const gitError = read({ status: 0, stderr: "3:04PM ERR [git] fatal: bad revision 'x'\n3:04PM INF no leaks found\n", report: '[]' });
  assert.equal(gitError.state, 'failed');
  assert.match(gitError.note, /bad revision/);

  const tooOld = read({ status: 1, stderr: 'Error: unknown command "git" for "gitleaks"\nRun \'gitleaks --help\' for usage.\n', report: '' });
  assert.equal(tooOld.state, 'failed');
  assert.match(tooOld.note, /older than 8\.19/);
});

// gitleaks' own Fingerprint is the only ignore line it accepts, so it is passed on as it stands.
test('Read_KeepsTheIgnoreLineGitleaksPrinted (AC8)', () => {
  const report = JSON.stringify([{ RuleID: 'planted-marker', File: 'b/f.txt', StartLine: 1, Commit: 'abc1234', Fingerprint: 'abc1234:b/f.txt:planted-marker:1' }]);
  const found = read({ status: 42, stderr: '', report });
  assert.equal(found.finds[0].ignore, 'abc1234:b/f.txt:planted-marker:1');
});

// The merge scan names a file it had a conflict in as `b/<path>`: the file asked about must be real.
test('RealPaths_MergeScanNameIsTheRealFile (AC6)', () => {
  const real = ['abc1234:f.txt', 'abc1234:b/g.txt', 'abc1234:b/new.txt'];
  const isFile = (commit, file) => real.includes(`${commit}:${file}`);
  const find = (file) => ({ commit: 'abc1234', file, line: 1, kind: 'planted-marker', ignore: `abc1234:${file}:planted-marker:1` });
  const shown = realPaths(['b/f.txt', 'b/b/g.txt', 'b/new.txt'].map(find), isFile);
  assert.deepEqual(shown.map((f) => f.file), ['f.txt', 'b/g.txt', 'b/new.txt']);
  assert.equal(shown[0].ignore, 'abc1234:b/f.txt:planted-marker:1', 'the ignore line stays as gitleaks printed it');
});

// git prints no diff for a merge unless asked, and can show what resolving it added only from 2.36.
test('PushRanges_MergesGetASecondScanFromGit236 (AC6)', () => {
  const all = '--text --no-textconv';
  const range = 'b --not --remotes=origin --';
  const plain = [`${all} ${range}`];
  assert.deepEqual(pushRanges('b', 'git version 2.36.0', true), [...plain, `${all} --diff-merges=remerge --merges ${range}`]);
  assert.equal(pushRanges('b', 'git version 3.0.1 (Apple Git-9)', true).length, 2);
  assert.deepEqual(pushRanges('b', 'git version 2.35.9', true), plain);
  assert.deepEqual(pushRanges('b', 'git version 2.39.5', false), plain);
});

test('Commit_Find_NothingCommitted (AC6)', () => {
  const r = repo();
  const env = stubEnv();
  const before = git(r.home, 'rev-parse', 'HEAD');
  write(r.home, 'a.txt', 'first\nPLANTED-FIND\n');
  const c = commitThroughWrapper(r, env);
  assert.equal(c.code, 8, c.out);
  assert.match(c.out, /a\.txt\D{1,12}2\b/, 'file and line');
  assert.match(c.out, /generic-api-key/, 'the kind');
  assert.match(c.out, /^\s*ignore line: a\.txt:generic-api-key:2$/m, 'the line .gitleaksignore takes');
  assert.doesNotMatch(c.out, /PLANTED-FIND/, 'the value is never printed');
  assert.equal(git(r.home, 'rev-parse', 'HEAD'), before, 'no new commit');
});

test("Push_FindInAnEarlierCommit_NothingPushed_OriginsCommitsNotScanned (AC6)", () => {
  const r = repo({ onOrigin: 'old.txt' });
  const env = stubEnv();
  const adds = commit(r.home, 'a.txt', 'first\nPLANTED-FIND\n');
  const takesOut = commit(r.home, 'a.txt', 'first\n');
  const p = push(r, env);
  assert.equal(p.code, 8, p.out);
  assert.ok(p.out.includes(adds.slice(0, 7)), `the commit that added it is named: ${p.out}`);
  assert.match(p.out, /a\.txt\D{1,12}2\b/);
  assert.match(p.out, /generic-api-key/);
  assert.ok(!p.out.includes(takesOut.slice(0, 7)), 'the commit that takes it out is not named');
  assert.doesNotMatch(p.out, /old\.txt/, 'what origin already has is not looked at');
  assert.doesNotMatch(p.out, /PLANTED-FIND/, 'the value is never printed');
  assert.doesNotMatch(originBranches(r), /feature\/1-x/, 'nothing was pushed');
});

test('Push_BranchNamedLikeAPath_StillSaysHowManyCommits (AC6)', () => {
  const r = repo();
  const env = stubEnv();
  fs.mkdirSync(path.join(r.home, 'feature'));
  commit(r.home, 'feature/1-x', 'clean\n');
  const p = push(r, env);
  assert.equal(p.code, 0, p.out);
  assert.match(p.out, /scanned for pass\w+: 1 commits scanned, 0 found/);
});

test('Missing_CommitsAndPushesAndSaysSo (AC7)', () => {
  const r = repo();
  const env = envWithoutGitleaks();
  const { note } = read({ status: null, error: { code: 'ENOENT' }, stderr: '', report: '' });
  write(r.home, 'a.txt', 'PLANTED-FIND\n');
  const c = commitThroughWrapper(r, env);
  assert.equal(c.code, 0, c.out);
  assert.ok(note && c.out.includes(note), `the commit says it was not scanned: ${c.out}`);
  const p = push(r, env);
  assert.equal(p.code, 0, p.out);
  assert.ok(p.out.includes(note), `the push says it was not scanned: ${p.out}`);
  assert.match(originBranches(r), /feature\/1-x/);
});

test('Failed_CommitIsMade_PushIsNot (AC7)', () => {
  const r = repo();
  const env = stubEnv('errline');
  write(r.home, 'a.txt', 'clean\n');
  const c = commitThroughWrapper(r, env);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /gitleaks failed: .*bad revision/, 'the commit says why it was not scanned');
  assert.equal(git(r.home, 'log', '-1', '--format=%s'), 'feat: a story');
  const p = push(r, env);
  assert.equal(p.code, 9, p.out);
  assert.match(p.out, /bad revision/);
  assert.doesNotMatch(originBranches(r), /feature\/1-x/, 'nothing is pushed on a failed scan');
});

test('Push_FindInAFileMarkedNoDiff_NothingPushed (AC6)', () => {
  const r = repo();
  const env = stubEnv();
  commit(r.home, '.gitattributes', '*.dat -diff\n');
  commit(r.home, 'a.dat', 'PLANTED-FIND\n');
  const p = push(r, env);
  assert.equal(p.code, 8, p.out);
  assert.doesNotMatch(originBranches(r), /feature\/1-x/, 'nothing was pushed');
});

// ── a merge resolved outside the run: the scan of what the resolution changed ──

// A git that can show what a resolution changed (2.36 or newer), or null.
function newGitDir() {
  const name = WIN ? 'git.exe' : 'git';
  return [...pathDirs(), '/usr/bin'].find((dir) => {
    const [, major, minor] = String(spawnSync(path.join(dir, name), ['--version'], { encoding: 'utf8' }).stdout).match(/(\d+)\.(\d+)/) || [0, 0, 0];
    return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 36);
  }) || null;
}

const NEW_GIT = newGitDir();
const skipOldGit = NEW_GIT ? false : 'no git 2.36 or newer on this computer: it cannot show what a merge resolution changed';

// Main (on origin) holds a marker line; the branch merges it in by hand and commits `resolution`.
function resolvedMerge(resolution) {
  const r = repo();
  git(r.home, 'config', 'commit.gpgsign', 'false');
  commit(r.home, 'app.txt', 'ours 1\nours 2\nours 3\n');
  git(r.home, 'checkout', '-q', 'main');
  commit(r.home, 'app.txt', 'theirs PLANTED-FIND\n');
  git(r.home, 'push', '-q', 'origin', 'main');
  git(r.home, 'checkout', '-q', 'feature/1-x');
  assert.notEqual(spawnSync('git', ['merge', '-q', 'main'], { cwd: r.home }).status, 0, 'the merge clashes');
  write(r.home, 'app.txt', resolution);
  git(r.home, 'commit', '-q', '-m', 'merge main');
  const env = stubEnv();
  const [stub, ...rest] = env.PATH.split(path.delimiter);
  return { r, env: { ...env, ...withPath([stub, NEW_GIT, ...rest]) } };
}

// Main's line moved above the branch's, so the resolution's diff shows it as added.
const MAINS_LINE_FIRST = 'theirs PLANTED-FIND\nours 1\nours 2\nours 3\n';

test('Push_ResolutionTakesMainsMarkerLine_Pushed (AC6)', { skip: skipOldGit }, () => {
  const { r, env } = resolvedMerge(MAINS_LINE_FIRST);
  const p = push(r, env);
  assert.equal(p.code, 0, p.out);
  assert.match(originBranches(r), /feature\/1-x/);
});

test('Push_ValueTypedBesideMainsLine_StoppedAndOnlyItIsNamed (AC6)', { skip: skipOldGit }, () => {
  const { r, env } = resolvedMerge(`${MAINS_LINE_FIRST}typed PLANTED-FIND\n`);
  const p = push(r, env);
  assert.equal(p.code, 8, p.out);
  assert.deepEqual([...p.out.matchAll(/file app\.txt line (\d+)/g)].map((x) => x[1]), ['5'], p.out);
  assert.doesNotMatch(originBranches(r), /feature/);
});
