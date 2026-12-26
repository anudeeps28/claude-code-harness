// Tests for skills/implement/bin/gitleaks.js, the scan inside `worktree.js git -- commit|push`
// (#6j2VQwhfrHJfqMm2). No test needs gitleaks: the stub in gitleaks-stub.js stands in for it.

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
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
  assert.doesNotMatch(p.out, /commits scanned|^scanned for/m, 'nothing was scanned, so no count is claimed');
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

// ── git set to colour everything: gitleaks cannot read a coloured diff ──

test('Scan_GitleaksSeesNoColour_WhateverTheSettingsSay (AC6)', () => {
  const r = repo();
  const seen = path.join(r.root, 'seen.jsonl');
  git(r.home, 'config', 'color.ui', 'always');
  git(r.home, 'config', 'color.diff', 'always');
  // Settings handed down in the environment, which outrank the repository's own, are kept or beaten.
  const env = { ...stubEnv(), STUB_GITLEAKS_SEEN: seen, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name',
    GIT_CONFIG_VALUE_0: 'Handed Down', GIT_CONFIG_PARAMETERS: "'color.diff=always'" };
  write(r.home, 'a.txt', 'clean\n');
  const c = commitThroughWrapper(r, env);
  assert.equal(c.code, 0, c.out);
  const p = push(r, env);
  assert.equal(p.code, 0, p.out);
  const calls = fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.command === 'git');
  assert.ok(calls.length >= 2, 'the commit scan and the push scan ran');
  for (const call of calls) assert.deepEqual([call.ui, call.diff, call.name], ['false', 'false', 'Handed Down']);
});

// ── with the real gitleaks, which parses git's output itself ─────────

const skipNoGitleaks = spawnSync('gitleaks', ['version']).status === 0 ? false : 'gitleaks is not installed on this computer';

// A random token in GitHub's shape, made at run time so that none stands in this file.
function token() {
  const body = crypto.randomBytes(48).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 36);
  return ['gh', 'p_', body].join('');
}

test('RealGitleaks_GitSetToAlwaysColour_CommitAndPushStillFindTheToken (AC6)', { skip: skipNoGitleaks }, () => {
  const r = repo();
  git(r.home, 'config', 'color.ui', 'always');
  git(r.home, 'config', 'color.diff', 'always');
  const value = token();
  write(r.home, 'a.txt', `token = "${value}"\n`);
  const c = commitThroughWrapper(r, process.env);
  assert.equal(c.code, 8, c.out);
  git(r.home, 'commit', '-q', '-m', 'past the wrapper');
  const p = push(r, process.env);
  assert.equal(p.code, 8, p.out);
  assert.ok(!c.out.includes(value) && !p.out.includes(value), 'the value is never printed');
  assert.doesNotMatch(originBranches(r), /feature\/1-x/, 'nothing was pushed');
});

// ── a merge an old git cannot show ───────────────────────────────────

test('Push_OldGitAndAMerge_SaysWhatWasNotScanned (AC7)', { skip: WIN ? 'the old git here is a shell script' : false }, () => {
  const r = repo();
  commit(r.home, 'a.txt', 'ours\n');
  git(r.home, 'checkout', '-q', 'main');
  commit(r.home, 'm.txt', 'theirs\n');
  git(r.home, 'push', '-q', 'origin', 'main');
  git(r.home, 'checkout', '-q', 'feature/1-x');
  git(r.home, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main');
  const env = stubEnv();
  const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'old-git-'));
  const real = pathDirs().map((d) => path.join(d, 'git')).find((g) => fs.existsSync(g));
  // The product asks with `git -C <dir> --version`, so the flag is looked for in every argument.
  fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "--version" ]; then echo "git version 2.33.1"; exit 0; fi
done
exec "${real}" "$@"
`);
  fs.chmodSync(path.join(shim, 'git'), 0o755);
  const p = push(r, { ...env, ...withPath([shim, ...env.PATH.split(path.delimiter)]) });
  assert.equal(p.code, 0, p.out);
  const said = p.out.split('\n').filter((l) => /scanned for pass/.test(l));
  assert.deepEqual(said, [
    'scanned for passwords: 2 commits scanned, 0 found',
    'not scanned for passwords: what resolving 1 merge(s) changed (needs git 2.36)',
  ], 'the count comes first, then what was left out');
});

// ── a branch that switches its own scan off ──────────────────────────

const HIDDEN = {
  'an allow comment on the line': (r) => commit(r.home, 'a.txt', 'PLANTED-FIND # gitleaks:allow\n'),
  'an added ignore line': (r) => {
    const sha = commit(r.home, 'a.txt', 'PLANTED-FIND\n');
    commit(r.home, '.gitleaksignore', `${sha}:a.txt:generic-api-key:1\n`);
  },
  'a changed config': (r) => {
    commit(r.home, '.gitleaks.toml', '# stub-allow-file: a.txt\n');
    commit(r.home, 'a.txt', 'PLANTED-FIND\n');
  },
};

test('Push_BranchSwitchesTheScanOff_StoppedAndThePlaceNamed (AC6)', () => {
  for (const [how, hide] of Object.entries(HIDDEN)) {
    const r = repo();
    hide(r);
    const p = push(r, stubEnv());
    assert.equal(p.code, 8, `${how}: ${p.out}`);
    assert.match(p.out, /^\s*place: '[0-9a-f]{40}:a\.txt:generic-api-key:1'$/m, how);
    assert.doesNotMatch(p.out, /PLANTED-FIND/, `${how}: the value is never printed`);
    assert.doesNotMatch(originBranches(r), /feature\/1-x/, `${how}: nothing was pushed`);
  }
});

// The places a stopped push printed, without their quotes.
const placesOf = (out) => [...out.matchAll(/^\s*place: '(.+)'$/gm)].map((m) => m[1]);
const exempting = (r, env, ...places) => wrapper(r, env, 'push', '-u', 'origin', 'feature/1-x', ...places.flatMap((x) => ['--scan-exempt', x]));
const approvedLine = (file, line, sha) => `not scanned for passwords: ${file}:${line} in commit ${sha.slice(0, 7)} (kind generic-api-key), switched off on this branch and approved by the person`;

test('Push_OnlyTheExemptedPlacesPass_AndEachIsSaid (AC6)', () => {
  const r = repo();
  const a = commit(r.home, 'a.txt', 'PLANTED-FIND # gitleaks:allow\n');
  const b = commit(r.home, 'b.txt', 'one\nPLANTED-FIND # gitleaks:allow\n');
  const env = stubEnv();
  const [first, second] = [`${a}:a.txt:generic-api-key:1`, `${b}:b.txt:generic-api-key:2`];
  const one = exempting(r, env, first);
  assert.equal(one.code, 8, one.out);
  assert.deepEqual(placesOf(one.out), [second]);
  const wrong = exempting(r, env, first, `${b}:b.txt:generic-api-key:1`);
  assert.equal(wrong.code, 8, `another line of the file is not the find: ${wrong.out}`);
  assert.doesNotMatch(originBranches(r), /feature\/1-x/);
  const both = exempting(r, env, first, second);
  assert.equal(both.code, 0, both.out);
  for (const said of [approvedLine('a.txt', 1, a), approvedLine('b.txt', 2, b)]) assert.ok(both.out.split('\n').includes(said), both.out);
  assert.match(originBranches(r), /feature\/1-x/);
});

test('Push_AnExemptionNamesOneFind_NotWhateverStandsOnThatLine (AC6)', () => {
  const r = repo();
  const older = commit(r.home, 'a.txt', 'PLANTED-FIND one # gitleaks:allow\n');
  const newer = commit(r.home, 'a.txt', 'PLANTED-FIND two # gitleaks:allow\n');
  const env = stubEnv();
  const stopped = push(r, env);
  const places = placesOf(stopped.out);
  assert.deepEqual([...places].sort(), [`${older}:a.txt:generic-api-key:1`, `${newer}:a.txt:generic-api-key:1`].sort(), stopped.out);
  const one = exempting(r, env, `${older}:a.txt:generic-api-key:1`);
  assert.equal(one.code, 8, `approving one still stops the push: ${one.out}`);
  assert.deepEqual(placesOf(one.out), [`${newer}:a.txt:generic-api-key:1`]);
  assert.doesNotMatch(originBranches(r), /feature\/1-x/);
  const both = exempting(r, env, ...places);
  assert.equal(both.code, 0, both.out);
  assert.equal(both.out.split('\n').filter((l) => l.startsWith('not scanned for passwords: a.txt:1 ')).length, 2, `one line per find: ${both.out}`);
});

const skipNoBash = spawnSync('bash', ['-c', 'true']).status === 0 && !WIN ? false : 'no bash, or Windows: the file name holds a quote';

test('Push_ThePlaceIsReadyToPaste_WhateverTheFileIsCalled (AC6)', { skip: skipNoBash }, () => {
  const r = repo();
  const name = "it's $(touch pwned) x.txt";
  const sha = commit(r.home, name, 'PLANTED-FIND # gitleaks:allow\n');
  const env = stubEnv();
  const stopped = push(r, env);
  const quoted = (stopped.out.match(/^\s*place: (.+)$/m) || [])[1];
  const pasted = spawnSync('bash', ['-c', `printf %s ${quoted}`], { cwd: r.root, encoding: 'utf8' }).stdout;
  assert.equal(pasted, `${sha}:${name}:generic-api-key:1`, stopped.out);
  assert.ok(!fs.existsSync(path.join(r.root, 'pwned')), 'nothing in the name is run');
  const p = exempting(r, env, pasted);
  assert.equal(p.code, 0, p.out);
});

test('Push_ExemptFlagWithoutAPlace_Refused (AC6)', () => {
  const r = repo();
  const env = stubEnv();
  for (const extra of [['--scan-exempt'], ['--scan-exempt', 'a.txt'], ['--scan-exempt', 'a.txt:1'], ['--scan-exempt', '--force']]) {
    const p = wrapper(r, env, 'push', '-u', 'origin', 'feature/1-x', ...extra);
    assert.equal(p.code, 2, `${extra.join(' ')}: ${p.out}`);
  }
});

test('Push_WhatTheBaseAlreadySwitchesOff_AndAMereMention_Pass (AC6)', () => {
  const r = repo();
  git(r.home, 'checkout', '-q', 'main');
  commit(r.home, '.gitleaks.toml', '# stub-allow-file: fixtures.txt\n');
  git(r.home, 'push', '-q', 'origin', 'main');
  git(r.home, 'checkout', '-q', 'feature/1-x');
  git(r.home, 'merge', '-q', '--ff-only', 'main');
  commit(r.home, 'fixtures.txt', 'PLANTED-FIND\n');
  commit(r.home, 'README.md', 'Never add a gitleaks:allow comment.\n');
  const p = push(r, stubEnv());
  assert.equal(p.code, 0, p.out);
  assert.match(p.out, /scanned for passwords: 2 commits scanned, 0 found/);
});

// A run pushes from the Feature worktree with -C, and the real program reads its own three switches.
test('RealGitleaks_EachSwitchInAWorktreeStopsThePush_TheBasesOwnDoesNot (AC6)', { skip: skipNoGitleaks }, () => {
  const switches = {
    'an allow comment': (wt, value) => commit(wt, 'a.txt', `token = "${value}" # ${'gitleaks'}:allow\n`),
    'an added ignore line': (wt, value) => {
      const sha = commit(wt, 'a.txt', `token = "${value}"\n`);
      commit(wt, '.gitleaksignore', `${sha}:a.txt:github-pat:1\n`);
    },
    'a changed config': (wt, value) => {
      commit(wt, '.gitleaks.toml', "[extend]\nuseDefault = true\n\n[allowlist]\npaths = ['''a\\.txt''']\n");
      commit(wt, 'a.txt', `token = "${value}"\n`);
    },
  };
  for (const [how, add] of Object.entries(switches)) {
    const r = repo();
    git(r.home, 'checkout', '-q', 'main');
    const wt = path.join(r.root, 'shop-f1');
    git(r.home, 'worktree', 'add', '-q', wt, 'feature/1-x');
    const value = token();
    add(wt, value);
    const stopped = spawnSync(process.execPath, [WORKTREE, 'git', '--', '-C', wt, 'push', '-u', 'origin', 'feature/1-x'], { cwd: r.home, encoding: 'utf8' });
    assert.equal(stopped.status, 8, `${how}: ${stopped.stdout}${stopped.stderr}`);
    assert.match(stopped.stdout, /^\s*place: '[0-9a-f]{40}:a\.txt:github-pat:1'$/m, how);
    assert.ok(!stopped.stdout.includes(value), `${how}: the value is never printed`);
  }
  const r = repo();
  git(r.home, 'checkout', '-q', 'main');
  commit(r.home, '.gitleaks.toml', "[extend]\nuseDefault = true\n\n[allowlist]\npaths = ['''a\\.txt''']\n");
  git(r.home, 'push', '-q', 'origin', 'main');
  git(r.home, 'checkout', '-q', '-B', 'feature/1-x');
  commit(r.home, 'a.txt', `token = "${token()}"\n`);
  commit(r.home, 'README.md', `Never add a ${'gitleaks'}:allow comment.\n`);
  const p = push(r, process.env);
  assert.equal(p.code, 0, p.out);
});

// ── submodules and the commit message ────────────────────────────────

test('Push_SubmoduleCommitsAreNotPushedWithIt (AC6)', () => {
  const r = repo();
  const bare = path.join(r.root, 'lib.git');
  const seed = path.join(r.root, 'lib-seed');
  git(r.root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(r.root, 'init', '-q', '-b', 'main', seed);
  const identify = (dir) => {
    git(dir, 'config', 'user.email', 'test@example.com');
    git(dir, 'config', 'user.name', 'Test');
  };
  identify(seed);
  commit(seed, 'lib.txt', 'one\n');
  git(seed, 'push', '-q', bare, 'main');
  git(r.home, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', bare, 'lib');
  const lib = path.join(r.home, 'lib');
  identify(lib);
  // Git hands the pushed branch's name on to the submodule, so it has a branch of that name.
  git(lib, 'checkout', '-q', '-b', 'feature/1-x');
  commit(lib, 'lib.txt', 'PLANTED-FIND\n');
  git(r.home, 'add', 'lib');
  git(r.home, 'commit', '-q', '-m', 'take lib');
  git(r.home, 'config', 'push.recurseSubmodules', 'on-demand');
  git(r.home, 'config', 'submodule.recurse', 'true');
  const p = push(r, { ...stubEnv(), GIT_ALLOW_PROTOCOL: 'file' });
  assert.equal(p.code, 0, p.out);
  assert.match(originBranches(r), /feature\/1-x/, 'the branch itself is pushed');
  assert.equal(git(r.root, '--git-dir', bare, 'branch', '--list'), '* main', "the submodule's commit was not pushed");
});

test('Commit_FindInTheMessage_NothingCommitted (AC6)', () => {
  const r = repo();
  const before = git(r.home, 'rev-parse', 'HEAD');
  write(r.home, 'a.txt', 'clean\n');
  const msg = path.join(r.root, 'msg.txt');
  fs.writeFileSync(msg, 'feat: a story\n\nPLANTED-FIND\n');
  const c = wrapper(r, stubEnv(), 'commit', '-F', msg);
  assert.equal(c.code, 8, c.out);
  assert.match(c.out, /commit message line 3, kind generic-api-key/);
  assert.doesNotMatch(c.out, /PLANTED-FIND|ignore line/, 'no value, and a message has no ignore line');
  assert.equal(git(r.home, 'rev-parse', 'HEAD'), before, 'no new commit');
});

test('RealGitleaks_TwoTokensOnOneLine_EachNeedsItsOwnApproval (AC6)', { skip: skipNoGitleaks }, () => {
  const r = repo();
  commit(r.home, 'a.txt', `token = "${token()}" # ${'gitleaks'}:allow\n`);
  commit(r.home, 'a.txt', `token = "${token()}" # ${'gitleaks'}:allow\n`);
  const places = placesOf(push(r, process.env).out);
  assert.equal(places.length, 2);
  assert.equal(exempting(r, process.env, places[0]).code, 8, 'approving one still stops the push');
  assert.equal(exempting(r, process.env, ...places).code, 0);
});

// A find of the second scan in a plain commit must not end the look before the merges are read.
test('Push_AHiddenFindInAMergeResolution_NeedsItsOwnApproval (AC6)', { skip: skipOldGit }, () => {
  const { r, env } = resolvedMerge(`${MAINS_LINE_FIRST}typed PLANTED-FIND # gitleaks:allow\n`);
  const plain = commit(r.home, 'b.txt', 'PLANTED-FIND # gitleaks:allow\n');
  const p = exempting(r, env, `${plain}:b.txt:generic-api-key:1`);
  assert.equal(p.code, 8, p.out);
  assert.match(p.out, /file app\.txt line 5,/);
  assert.doesNotMatch(originBranches(r), /feature/);
});

test('Push_SecondScanFails_NothingPushed (AC7)', () => {
  const r = repo();
  commit(r.home, 'a.txt', 'clean\n');
  const p = push(r, stubEnv('strictfail'));
  assert.equal(p.code, 9, p.out);
  assert.match(p.out, /gitleaks failed: .*bad revision/);
  assert.doesNotMatch(originBranches(r), /feature\/1-x/, 'nothing is pushed on a failed scan');
});

test('Push_WhatTheBasesIgnoreFileSwitchesOff_Passes (AC6)', () => {
  const r = repo();
  const sha = commit(r.home, 'a.txt', 'PLANTED-FIND\n');
  git(r.home, 'checkout', '-q', 'main');
  commit(r.home, '.gitleaksignore', `${sha}:a.txt:generic-api-key:1\n`);
  git(r.home, 'push', '-q', 'origin', 'main');
  git(r.home, 'checkout', '-q', 'feature/1-x');
  git(r.home, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main');
  const p = push(r, stubEnv());
  assert.equal(p.code, 0, p.out);
  assert.match(originBranches(r), /feature\/1-x/);
});

// Another user's repository that safe.directory trusts by its path: the second scan looks from a folder of
// its own, which is not on that list.
test('Push_RepoTrustedByItsPath_IsStillScannedTwice (AC7)', { skip: NEW_GIT ? false : 'no git 2.36 or newer on this computer' }, () => {
  const r = repo();
  commit(r.home, 'a.txt', 'clean\n');
  const config = path.join(r.root, 'global.gitconfig');
  const trusted = [r.home, r.bare].map((d) => `\tdirectory = ${fs.realpathSync(d).replace(/\\/g, '/')}`);
  fs.writeFileSync(config, `[safe]\n${trusted.join('\n')}\n`);
  const env = stubEnv();
  const [stub, ...rest] = env.PATH.split(path.delimiter);
  const p = push(r, { ...env, ...withPath([stub, NEW_GIT, ...rest]), GIT_CONFIG_GLOBAL: config, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' });
  assert.equal(p.code, 0, p.out);
  assert.match(originBranches(r), /feature\/1-x/);
});

test('Commit_MessageBehindASymlink_IsScanned (AC6)', { skip: WIN ? 'a symlink needs a right Windows does not give by default' : false }, () => {
  const r = repo();
  const before = git(r.home, 'rev-parse', 'HEAD');
  write(r.home, 'a.txt', 'clean\n');
  fs.writeFileSync(path.join(r.root, 'real.txt'), 'feat: a story\n\nPLANTED-FIND\n');
  const link = path.join(r.root, 'msg.txt');
  fs.symlinkSync(path.join(r.root, 'real.txt'), link);
  const c = wrapper(r, stubEnv(), 'commit', '-F', link);
  assert.equal(c.code, 8, c.out);
  assert.equal(git(r.home, 'rev-parse', 'HEAD'), before, 'no new commit');
});

test('Push_SwitchedOff_SaysWhoseSettingsItCompared (AC6)', () => {
  const r = repo();
  commit(r.home, 'a.txt', 'PLANTED-FIND # gitleaks:allow\n');
  assert.match(push(r, stubEnv()).out, /settings of origin\/main\b/);
  git(r.home, 'update-ref', '-d', 'refs/remotes/origin/main');
  assert.match(push(r, stubEnv()).out, /gitleaks' own default rules \(origin has no default branch here\)/);
});
