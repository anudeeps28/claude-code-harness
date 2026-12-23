// gitleaks.js — private helper of worktree.js: the gitleaks scan before a commit and before a push.
// The program is used only when this computer already has it. Values are always hidden (--redact) and
// only commit, file, line, gitleaks' name for the kind and its ignore line (Fingerprint) are passed on.
//
//   scanStaged(dir)              what is about to be committed
//   scanUnpushed(dir, branch)    every commit of the branch that origin does not have
//   pushRanges(branch, version, hasMerges)   the `git log` options of each scan scanUnpushed runs
//   read(result)                 {status, error, stderr, report} -> {state, finds, note}
//   inVersion(find, now, then)   whether the lines a find names in one text stand in another
//
// state: clean | found | missing | failed. A scan is clean only on exit 0 AND with no error line: when git
// gives gitleaks an error it still says "no leaks found" and exits 0.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const FOUND_EXIT = 42; // its own code: gitleaks' default is 1 for a find and for a failure alike
const NOT_SCANNED = 'not scanned for passwords:';
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;
const ERROR_LINE = /^\s*\d{1,2}:\d{2}\s?(?:AM|PM)\s+(?:ERR|FTL|PNC)\s+(.*)$/;
const REMERGE = '--diff-merges=remerge';
const WHY_LIMIT = 200;
const MAX_OUTPUT = 16 * 1024 * 1024;

const CONTROL = /[\x00-\x1f\x7f]+/g; // eslint-disable-line no-control-regex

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
function scan(dir, range) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-scan-'));
  const report = path.join(temp, 'report.json');
  try {
    const args = ['git', dir, ...range, '--redact', '--exit-code', String(FOUND_EXIT), '--report-format', 'json',
      '--report-path', report, '--gitleaks-ignore-path', dir, '--no-banner', '--no-color'];
    const r = spawnSync('gitleaks', args, { cwd: temp, encoding: 'utf8', maxBuffer: MAX_OUTPUT });
    let text = '';
    try { text = fs.readFileSync(report, 'utf8'); } catch { /* none written: read() judges that */ }
    return read({ status: r.status, error: r.error, stderr: r.stderr, report: text });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

const scanStaged = (dir) => scan(dir, ['--staged']);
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

// The first scan that is not clean answers for the push.
function scanUnpushed(dir, branch) {
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: MAX_OUTPUT });
  const merges = git('rev-list', '--merges', '--max-count=1', branch, '--not', '--remotes=origin', '--');
  // A question git did not answer counts as "there are merges": the scan then says what is wrong.
  const hasMerges = merges.status !== 0 || merges.stdout.trim() !== '';
  const isFile = (commit, file) => git('cat-file', '-t', `${commit}:${file}`).stdout.trim() === 'blob';
  let result;
  for (const range of pushRanges(branch, git('--version').stdout, hasMerges)) {
    result = scan(dir, ['--log-opts', range]);
    if (result.state === 'clean') continue;
    if (!range.includes(REMERGE) || result.state !== 'found') return result;
    const finds = notOnOrigin(realPaths(result.finds, isFile), git);
    return finds.length ? { ...result, finds } : { state: 'clean', finds: [], note: '' };
  }
  return result;
}

module.exports = { scanStaged, scanUnpushed, pushRanges, read, realPaths, inVersion };
