// gitleaks.js — private helper of worktree.js and pr-gate.js: the gitleaks scan before a commit, before a
// push and of the PR body.
// The program is used only when this computer already has it. Values are always hidden (--redact) and
// only commit, file, line, gitleaks' name for the kind and its ignore line (Fingerprint) are passed on.
//
//   scanStaged(dir)              what is about to be committed
//   scanText(file)               a text about to be published: a commit message, the PR body
//   scanUnpushed(dir, branch)    every commit of the branch that origin does not have, scanned a second time
//                                without the switches the branch itself could set (switchedOff)
//   pushRanges(branch, version, hasMerges)   the `git log` options of each scan scanUnpushed runs
//   read(result)                 {status, error, stderr, report} -> {state, finds, note}
//   inVersion(find, now, then)   whether the lines a find names in one text stand in another
//
// state: clean | found | missing | failed. A scan is clean only on exit 0 AND with no error line: when git
// gives gitleaks an error it still says "no leaks found" and exits 0. gitleaks reads git's diffs as plain
// text, so a coloured one shows it nothing: every call turns colour off for the git it starts.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const FOUND_EXIT = 42; // its own code: gitleaks' default is 1 for a find and for a failure alike
const NOT_SCANNED = 'not scanned for passwords:';
// The escape character is what a terminal colour code starts with, so it is meant here.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;
const ERROR_LINE = /^\s*\d{1,2}:\d{2}\s?(?:AM|PM)\s+(?:ERR|FTL|PNC)\s+(.*)$/;
const REMERGE = '--diff-merges=remerge';
const WHY_LIMIT = 200;
const MAX_OUTPUT = 16 * 1024 * 1024;

// Control characters are what is taken out of gitleaks' own words before they are shown.
const CONTROL = /[\x00-\x1f\x7f]+/g; // eslint-disable-line no-control-regex
const PLAIN = [['color.ui', 'false'], ['color.diff', 'false']];
// The newest gitleaks ignore and config of origin's default branch (origin/HEAD, else main or master),
// whichever branch the PR goes into.
const BASES = ['refs/remotes/origin/main', 'refs/remotes/origin/master'];
const DEFAULT_CONFIG = '[extend]\nuseDefault = true\n';

// GIT_CONFIG_COUNT (git 2.31) beats every config file; GIT_CONFIG_PARAMETERS, which `git -c` sets, beats
// that and is read by older git too. What is already handed down is kept, and ours comes after it.
function plainGitEnv(env = process.env) {
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  const pairs = PLAIN.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${n + i}`, key], [`GIT_CONFIG_VALUE_${n + i}`, value]]);
  const parameters = [env.GIT_CONFIG_PARAMETERS, ...PLAIN.map(([key, value]) => `'${key}=${value}'`)].filter(Boolean).join(' ');
  return { ...env, ...Object.fromEntries(pairs), GIT_CONFIG_COUNT: String(n + PLAIN.length), GIT_CONFIG_PARAMETERS: parameters };
}

const failed = (why) => ({
  state: 'failed',
  finds: [],
  note: `${NOT_SCANNED} gitleaks failed: ${why.replace(CONTROL, ' ').slice(0, WHY_LIMIT)}`,
});

function findsIn(report) {
  try {
    const list = JSON.parse(report);
    if (!Array.isArray(list)) return null;
    return list.map((f) => ({
      commit: f.Commit || '', file: f.File, line: f.StartLine, kind: f.RuleID,
      ...(f.Fingerprint ? { ignore: f.Fingerprint } : {}),
      ...(f.EndLine > f.StartLine ? { end: f.EndLine } : {}),
    }));
  } catch {
    return null;
  }
}

function read({ status, error, stderr, report }) {
  if (error) {
    if (error.code === 'ENOENT') return { state: 'missing', finds: [], note: `${NOT_SCANNED} gitleaks is not installed` };
    return failed(String(error.message || error.code));
  }
  const lines = String(stderr || '').replace(ANSI, '').split(/\r?\n/).filter((l) => l.trim());
  if (status !== 0 && lines.some((l) => l.includes('unknown command "git"'))) {
    return failed('it is older than 8.19 and has no "git" command');
  }
  const errorLine = lines.map((l) => l.match(ERROR_LINE)).find(Boolean);
  if (status === FOUND_EXIT) {
    const finds = findsIn(report);
    return finds && finds.length ? { state: 'found', finds, note: '' } : failed('it reported a find but wrote no readable report');
  }
  if (errorLine) return failed(errorLine[1]);
  if (status !== 0) return failed(lines.length ? lines[lines.length - 1] : `exit code ${status}`);
  return { state: 'clean', finds: [], note: '' };
}

// The report goes to a folder of its own, removed afterwards. gitleaks is started from that folder, so
// that a program of the same name inside the scanned one is never the one run (Windows looks there first).
function run(command, target, extra, env = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-scan-'));
  const report = path.join(temp, 'report.json');
  try {
    const args = [command, target, ...extra, '--redact', '--exit-code', String(FOUND_EXIT), '--report-format', 'json',
      '--report-path', report, '--no-banner', '--no-color'];
    const r = spawnSync('gitleaks', args, { cwd: temp, env: plainGitEnv({ ...process.env, ...env }), encoding: 'utf8', maxBuffer: MAX_OUTPUT });
    let text = '';
    try { text = fs.readFileSync(report, 'utf8'); } catch { /* none written: read() judges that */ }
    return read({ status: r.status, error: r.error, stderr: r.stderr, report: text });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

const scan = (dir, range, env) => run('git', dir, [...range, '--gitleaks-ignore-path', dir], env);

const scanStaged = (dir) => scan(dir, ['--staged']);
// A published text has no allow comment of its own, so one in it hides nothing. gitleaks skips a symlink and
// reports it clean, so it is given the file the link leads to.
const scanText = (file) => run('dir', fs.realpathSync(file), ['--ignore-gitleaks-allow']);
// --text and --no-textconv: a file marked `-diff` or `binary`, or with a textconv driver, would otherwise
// show gitleaks nothing. `--` ends the revisions, so a branch name that is also a path is no error.
// git log prints no diff for a merge, so a value added while resolving one gets a scan of its own, of what
// the resolution changed; git can show that from 2.36.
function pushRanges(branch, gitVersion, hasMerges) {
  const [, major, minor] = String(gitVersion).match(/(\d+)\.(\d+)/) || [0, 0, 0];
  const remerge = Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 36);
  const range = (extra) => ['--text', '--no-textconv', ...extra, branch, '--not', '--remotes=origin', '--'].join(' ');
  return remerge && hasMerges ? [range([]), range([REMERGE, '--merges'])] : [range([])];
}

// The merge scan names a file it had a conflict in as `b/<path>`. The `b/` is taken off the name shown,
// unless the commit really has such a file. `ignore` keeps it: gitleaks accepts only its own form.
const realPaths = (finds, isFile) =>
  finds.map((f) => (f.file.startsWith('b/') && !isFile(f.commit, f.file) ? { ...f, file: f.file.slice(2) } : f));

// True when the lines a find names in `now` stand, together, somewhere in `then`.
function inVersion(find, now, then) {
  if (now === null || then === null) return false;
  const split = (text) => text.split('\n').map((l) => l.replace(/\r$/, ''));
  const wanted = split(now).slice(find.line - 1, find.end || find.line);
  const had = split(then);
  return wanted.length > 0 && had.some((_, i) => wanted.every((line, j) => had[i + j] === line));
}

// A resolution may take a file over whole from the base branch: what a parent on origin already has is not new.
function notOnOrigin(finds, git) {
  const show = (spec) => {
    const r = git('cat-file', 'blob', spec);
    return r.status === 0 ? r.stdout : null;
  };
  const pushed = (commit) => {
    const r = git('rev-list', '--max-count=1', commit, '--not', '--remotes=origin', '--');
    return r.status === 0 && r.stdout.trim() === '';
  };
  return finds.filter((f) => {
    const parents = git('rev-list', '--parents', '--max-count=1', f.commit, '--').stdout.trim().split(' ').slice(2);
    return !parents.some((p) => pushed(p) && inVersion(f, show(`${f.commit}:${f.file}`), show(`${p}:${f.file}`)));
  });
}

// Every range is scanned and their finds are put together: an exemption that covers the finds of one range
// must not end the look before the next. A scan that did not work answers at once. `dir` is where the scan
// looks; git is asked about the real one.
function scanRanges(dir, ranges, extra, git, env) {
  const isFile = (commit, file) => git('cat-file', '-t', `${commit}:${file}`).stdout.trim() === 'blob';
  const finds = [];
  for (const range of ranges) {
    const result = scan(dir, [...extra, '--log-opts', range], env);
    if (result.state === 'clean') continue;
    if (result.state !== 'found') return result;
    finds.push(...(range.includes(REMERGE) ? notOnOrigin(realPaths(result.finds, isFile), git) : result.finds));
  }
  return { state: finds.length ? 'found' : 'clean', finds, note: '' };
}

// The same commits scanned as origin's default branch alone would have them: no `gitleaks:allow` comment counts,
// and only that branch's .gitleaksignore and .gitleaks.toml. gitleaks always reads the ignore file and the
// config of the folder it scans, so it is given a folder holding only git's address and that branch's ignore
// lines. git is told the repository by GIT_DIR too: that folder is on no safe.directory list, and a
// repository trusted only by its path would be refused from there. A config the person set for this computer
// in the environment stays. `settingsOf` names the branch whose settings were used, null when origin has none.
function scanWithoutSwitches(ranges, git) {
  const head = git('symbolic-ref', '-q', 'refs/remotes/origin/HEAD').stdout.trim();
  const base = [head, ...BASES].find((ref) => ref && git('rev-parse', '-q', '--verify', `${ref}^{commit}`).status === 0);
  const ofBase = (file) => {
    const r = base ? git('cat-file', 'blob', `${base}:${file}`) : { status: 1 };
    return r.status === 0 ? r.stdout : null;
  };
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-base-'));
  try {
    const view = path.join(temp, 'view');
    fs.mkdirSync(view);
    const gitDir = git('rev-parse', '--absolute-git-dir').stdout.trim();
    fs.writeFileSync(path.join(view, '.git'), `gitdir: ${gitDir}\n`);
    fs.writeFileSync(path.join(view, '.gitleaksignore'), ofBase('.gitleaksignore') || '');
    const extra = ['--ignore-gitleaks-allow'];
    if (!process.env.GITLEAKS_CONFIG && !process.env.GITLEAKS_CONFIG_TOML) {
      const config = path.join(temp, 'base.toml');
      fs.writeFileSync(config, ofBase('.gitleaks.toml') ?? DEFAULT_CONFIG);
      extra.push('--config', config);
    }
    const result = scanRanges(view, ranges, extra, git, { GIT_DIR: gitDir });
    return { ...result, settingsOf: base ? base.replace(/^refs\/remotes\//, '') : null };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

// `switchedOff`: what only the branch's own comment, ignore line or config keeps the scan from finding.
function scanUnpushed(dir, branch) {
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: MAX_OUTPUT });
  const merges = git('rev-list', '--count', '--merges', branch, '--not', '--remotes=origin', '--');
  // A question git did not answer counts as "there are merges": the scan then says what is wrong.
  const hasMerges = merges.status !== 0 || merges.stdout.trim() !== '0';
  const ranges = pushRanges(branch, git('--version').stdout, hasMerges);
  const result = scanRanges(dir, ranges, [], git);
  if (result.state !== 'clean') return result;
  const strict = scanWithoutSwitches(ranges, git);
  if (strict.state === 'failed' || strict.state === 'missing') return strict;
  const unseen = hasMerges && !ranges.some((range) => range.includes(REMERGE));
  const note = unseen ? `${NOT_SCANNED} what resolving ${merges.stdout.trim()} merge(s) changed (needs git 2.36)` : '';
  return { ...result, note, switchedOff: strict.finds, settingsOf: strict.settingsOf };
}

module.exports = { scanStaged, scanText, scanUnpushed, pushRanges, read, realPaths, inVersion };
