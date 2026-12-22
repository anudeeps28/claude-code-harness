// Tests for skills/implement/bin/gitleaks.js, the scan inside `worktree.js git -- commit|push`
// (#6j2VQwhfrHJfqMm2). No test needs gitleaks: a stub program named gitleaks, first on the PATH,
// "finds" the harmless marker PLANTED-FIND and refuses a call without the arguments the run must give it.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BIN = path.join(__dirname, '..', 'bin');
const WORKTREE = path.join(BIN, 'worktree.js');
const { read, pushRanges, realPaths } = require(path.join(BIN, 'gitleaks.js'));
const WIN = process.platform === 'win32';

// ── the stub ─────────────────────────────────────────────────────────

// Runs as the stub's own process. STUB_GITLEAKS_MODE: `errline` (git failed inside gitleaks, which
// still says "no leaks found" and exits 0) or unset (a real scan for the marker).
function stubMain(args) {
  const fsx = require('node:fs');
  const { spawnSync: sp } = require('node:child_process');
  const TAKES_VALUE = ['--exit-code', '--report-path', '-r', '--report-format', '-f', '--log-opts', '--gitleaks-ignore-path', '-i',
    '--config', '-c', '--log-level', '-l', '--baseline-path', '-b', '--timeout', '--platform', '--max-target-megabytes'];
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const eq = args[i].startsWith('--') ? args[i].indexOf('=') : -1;
    if (eq !== -1) opts[args[i].slice(0, eq)] = args[i].slice(eq + 1);
    else if (TAKES_VALUE.includes(args[i])) opts[args[i]] = args[++i];
    else if (args[i].startsWith('-')) opts[args[i]] = true;
    else positional.push(args[i]);
  }
  const refuse = (why) => { process.stderr.write(`stub gitleaks: ${why}: ${args.join(' ')}\n`); process.exit(99); };
  if (positional[0] !== 'git') refuse('expected the git command');
  if (!('--redact' in opts)) refuse('no --redact');
  if (opts['--exit-code'] !== '42') refuse('no --exit-code 42');
  const dir = positional[1] || process.cwd();
  const git = (...a) => sp('git', ['-C', dir, ...a], { encoding: 'utf8' }).stdout;

  if (process.env.STUB_GITLEAKS_MODE === 'errline') {
    const stamp = opts['--no-color'] ? '3:04PM ERR' : '\x1b[90m3:04PM\x1b[0m \x1b[31mERR\x1b[0m';
    process.stderr.write(`${stamp} [git] fatal: bad revision 'planted'\n3:04PM INF no leaks found\n`);
    const report = opts['--report-path'] || opts['-r'];
    if (report && report !== '-' && report !== '/dev/stdout') fsx.writeFileSync(report, '[]');
    else if (report) process.stdout.write('[]');
    process.exit(0);
  }

  let text;
  if (opts['--staged']) text = git('diff', '--cached', '-U0', '--no-color');
  else {
    const range = String(opts['--log-opts'] || '').split(/\s+/);
    const branch = git('branch', '--show-current').trim();
    const wanted = `--text --no-textconv ${branch} --not --remotes=origin --`;
    if (range.join(' ') !== wanted) refuse(`wrong log range, expected "${wanted}"`);
    text = git('log', '-p', '-U0', '--no-color', '--format=COMMIT %H', ...range);
  }
  const finds = [];
  let commit = '';
  let file = '';
  let line = 0;
  for (const l of text.split('\n')) {
    if (l.startsWith('COMMIT ')) commit = l.slice(7).trim();
    else if (l.startsWith('+++ ')) file = l.slice(6).trim();
    else if (l.startsWith('@@')) line = Number(l.match(/\+(\d+)/)[1]);
    else if (l.startsWith('+')) {
      if (l.includes('PLANTED-FIND')) finds.push({ RuleID: 'generic-api-key', File: file, StartLine: line, Commit: commit, Match: 'REDACTED',
        Fingerprint: `${commit ? `${commit}:` : ''}${file}:generic-api-key:${line}` });
      line++;
    }
  }
  const report = opts['--report-path'] || opts['-r'];
  if (report && report !== '-' && report !== '/dev/stdout') fsx.writeFileSync(report, JSON.stringify(finds));
  else if (report) process.stdout.write(JSON.stringify(finds));
  process.stderr.write(finds.length ? `3:04PM WRN leaks found: ${finds.length}\n` : '3:04PM INF no leaks found\n');
  process.exit(finds.length ? 42 : 0);
}

// The folder holding the stub program. Windows only starts a real .exe without a shell, so there it is
// a copy of node named gitleaks.exe that runs the stub from a preload.
let stubDir;
function stubEnv(mode) {
  if (!stubDir) {
    stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaks-stub-'));
    const script = path.join(stubDir, 'stub.js');
    const guard = WIN
      ? "if (/gitleaks\\.exe$/i.test(process.execPath)) { const p = require('node:path'); stubMain([p.basename(process.argv[1]), ...process.argv.slice(2)]); }"
      : 'stubMain(process.argv.slice(2));';
    fs.writeFileSync(script, `${stubMain.toString()}\n${guard}\n`);
    if (WIN) fs.copyFileSync(process.execPath, path.join(stubDir, 'gitleaks.exe'));
    else {
      fs.writeFileSync(path.join(stubDir, 'gitleaks'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
      fs.chmodSync(path.join(stubDir, 'gitleaks'), 0o755);
    }
  }
  const env = withPath([stubDir, ...pathDirs()]);
  if (WIN) env.NODE_OPTIONS = `--require "${path.join(stubDir, 'stub.js').replace(/\\/g, '/')}"`;
  if (mode) env.STUB_GITLEAKS_MODE = mode;
  return env;
}

function pathDirs() {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH');
  return process.env[key].split(path.delimiter).filter(Boolean);
}

function withPath(dirs) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  env.PATH = dirs.join(path.delimiter);
  return env;
}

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
