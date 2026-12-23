#!/usr/bin/env node
// ci-checks.js — a suite only CI can run: whether CI runs it on pull requests, and what CI answered
// ("Following CI" in ../SKILL.md).
//
// Usage: node ci-checks.js covers --work <dir> --suite <name> --check <name> [--base <branch>]
//          prints "covered" (exit 0) or "not covered" (exit 1): a job of that check name, in a CI file of the
//          branch at <dir> that runs on pull requests into <branch>, runs the suite. With no --base, a
//          workflow with a branch filter is not covered
//        node ci-checks.js result --pr <PR#> --check <name> [--platform-dir <dir>]
//          reads get-pr-checks.sh of <dir> (default .claude/code-platform/active, then code-platform/active)
//          and prints one of: passed, failed, waiting, ran nothing, tests skipped, missing (exit 0). "passed"
//          needs a test summary in the log with a test passed and none skipped, one per check of that name.
//          A check not listed while another is pending is "waiting". Stderr says what was read in the log.
//          A failed lookup is an error (exit 1), never an answer.
//
// Exit 2: usage error.
//
// The state is a "ci-owed: <suite> = <check>" line in feature-state.md (a standalone run:
// executor-state.md), read with progress.log: see suiteState.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { stateFolder } = require('./questions.js');
const { covers } = require('./ci-jobs.js');

const STATES = ['pass', 'fail', 'pending', 'skipped'];
const MAX_CHECK = 100;
const MAX_LOG = 256 * 1024 * 1024;

class UsageError extends Error {}

// A check name is kept in one-line records, so it must survive them unchanged.
const validCheck = (name) => typeof name === 'string' && name.length > 0 && name.length <= MAX_CHECK
  // eslint-disable-next-line no-control-regex
  && name === name.trim() && !/["\x00-\x1f\x7f]|\s{2}/.test(name);

// ── what CI's log says ───────────────────────────────────────────────

// A log line without its job and step columns, its timestamp and its colours.
const bareLine = (line) => line
  // eslint-disable-next-line no-control-regex
  .replace(/\x1b\[[0-9;]*m/g, '')
  .replace(/^(?:[^\t]*\t[^\t]*\t)?\uFEFF?(?:\d{4}-\d\d-\d\dT[\d:.]+Z ?)?/, '')
  .trimEnd();

const countOf = (text, word) => Number((text.match(new RegExp(`(\\d+) ${word}`)) || [0, 0])[1]);

// node --test prints its counts on separate lines, "tests" first.
function nodeSummaries(lines) {
  const found = [];
  for (const line of lines) {
    const m = line.match(/^(?:#|ℹ) (tests|pass|fail|cancelled|skipped) (\d+)$/);
    if (!m) continue;
    if (m[1] === 'tests') found.push({});
    else if (found.length) found[found.length - 1][m[1]] = Number(m[2]);
  }
  return found.filter((s) => s.pass !== undefined)
    .map((s) => ({ passed: s.pass, failed: (s.fail || 0) + (s.cancelled || 0), skipped: s.skipped || 0 }));
}

// The one-line summaries of jest, vitest, pytest and dotnet test.
function lineSummary(line) {
  const dotnet = line.match(/^(?:Passed|Failed|Skipped)!\s+-\s+Failed:\s+(\d+), Passed:\s+(\d+), Skipped:\s+(\d+), Total:/);
  if (dotnet) return { passed: Number(dotnet[2]), failed: Number(dotnet[1]), skipped: Number(dotnet[3]) };
  const js = line.match(/^\s*Tests:?\s+((?:\d+ (?:passed|failed|skipped|todo)[ ,|]*)+)(?:\d+ total|\(\d+\))$/);
  const py = line.match(/^=+ (.*(?:\d+ (?:passed|failed|skipped|errors?)|no tests ran).*) in [\d.]+s(?: \([^)]*\))? =+$/);
  const counts = (js || py || [])[1];
  if (counts === undefined) return null;
  return { passed: countOf(counts, 'passed'), failed: countOf(counts, 'failed') + countOf(counts, 'error'), skipped: countOf(counts, 'skipped') };
}

// Playwright lists its counts one under another, "passed" last and with the time; test names sit further in.
const PLAYWRIGHT = /^ {2}(\d+) (passed|failed|flaky|interrupted|skipped|did not run)( \([\d.]+(?:ms|s|m|h)\))?$/;
const PLAYWRIGHT_COUNT = { passed: 'passed', failed: 'failed', flaky: 'failed', interrupted: 'failed', skipped: 'skipped', 'did not run': 'skipped' };

function playwrightSummaries(lines) {
  const found = [];
  let open = false;
  for (const line of lines) {
    const m = line.match(PLAYWRIGHT);
    if (!m || (m[2] === 'passed' && !m[3])) {
      open = open && line.startsWith('    ');
      continue;
    }
    if (!open) found.push({ passed: 0, failed: 0, skipped: 0 });
    found[found.length - 1][PLAYWRIGHT_COUNT[m[2]]] += Number(m[1]);
    open = m[2] !== 'passed';
  }
  return found;
}

// Test files that failed, as jest and vitest count them: a file that did not load has no failed test.
function failedFiles(lines) {
  return lines.reduce((n, line) => n + Number((line.match(/^\s*Test (?:Suites|Files):?\s+(\d+) failed\b/) || [0, 0])[1]), 0);
}

const logLines = (log) => String(log).split(/\r?\n/).map(bareLine);

function summaries(lines) {
  return [...nodeSummaries(lines), ...lines.map(lineSummary).filter(Boolean), ...playwrightSummaries(lines)];
}

// What the checks of one name, and their logs, come to.
function decide(checks, log = '') {
  if (!checks.length) return 'missing';
  const states = checks.map((c) => c.state);
  if (states.includes('fail')) return 'failed';
  if (states.includes('pending')) return 'waiting';
  if (states.some((s) => s !== 'pass')) return 'ran nothing';
  const lines = logLines(log);
  const runs = summaries(lines);
  if (failedFiles(lines) || runs.some((r) => r.failed > 0)) return 'failed';
  if (runs.length >= checks.length && runs.every((r) => r.passed > 0 && r.skipped === 0)) return 'passed';
  return runs.some((r) => r.passed > 0) && runs.some((r) => r.skipped > 0) ? 'tests skipped' : 'ran nothing';
}

// What was read in the log, for the person's question.
function readText(log) {
  const lines = logLines(log);
  const runs = summaries(lines);
  const files = failedFiles(lines);
  if (!runs.length && !files) return 'no test summary found in the log';
  const sum = (key) => runs.reduce((n, r) => n + r[key], 0);
  const broken = files ? `, ${files} test files failed` : '';
  return `read in the log: ${sum('passed')} passed, ${sum('failed')} failed, ${sum('skipped')} skipped${broken} `
    + `(summaries: ${runs.length}; a test command that prints none is not seen)`;
}

// ── what CI still owes ───────────────────────────────────────────────

const sameSuite = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r/g, '').split('\n') : []);

// The "ci-owed:" lines of a Feature's ({feature}) or a standalone run's ({story}) state file.
function readOwed(root, scope) {
  const file = scope.feature !== undefined ? 'feature-state.md' : 'executor-state.md';
  return readLines(path.join(stateFolder(root, scope), file)).flatMap((line) => {
    const m = line.match(/^ci-owed:[ \t]*([^=]+?) = (.*?)[ \t]*$/);
    return m ? [{ suite: m[1], check: m[2] }] : [];
  });
}

const EVENT_LINE = /^\[harness\] ts=\S+ .*? event=(ci-waiting|ci-result|suite-run) phase=\S+ detail="(.*)"$/;

// What one event of a suite makes of it: "owed", "passed" or "nowhere" (recorded as did not run).
function afterEvent(state, { event, said }, check) {
  if (event === 'ci-waiting') return 'owed';
  if (event === 'suite-run') {
    if (/^[\d.]+s; did not run(:|$)/.test(said)) return 'nowhere';
    return /^[\d.]+s; ci: /.test(said) && state === 'nowhere' ? 'owed' : state;
  }
  if (said === `passed; ${check}`) return 'passed';
  return state === 'passed' ? 'owed' : state;
}

// A suite left to CI is owed until a ci-result says passed or it is recorded as did not run, whichever is
// last; --ci or a new ci-waiting after that owes it again.
function suiteState(root, scope, { suite, check }) {
  return readLines(path.join(stateFolder(root, scope), 'progress.log')).reduce((state, line) => {
    const m = line.match(EVENT_LINE);
    const at = m ? m[2].indexOf(';') : -1;
    if (at < 0 || !sameSuite(m[2].slice(0, at), suite)) return state;
    return afterEvent(state, { event: m[1], said: m[2].slice(at + 1).trim() }, check);
  }, 'owed');
}

const stillOwed = (root, scope) => readOwed(root, scope).filter((o) => suiteState(root, scope, o) === 'owed');

// The runs, each one left to CI marked: `ciState` passed, owed or unowed, and the check its ci-owed line names.
function ciState(root, scope, runs) {
  const owed = readOwed(root, scope);
  return runs.map((run) => {
    if (run.result !== 'ci') return run;
    const line = owed.find((o) => sameSuite(o.suite, run.suite));
    if (line?.check !== run.check) return { ...run, ciState: 'unowed', owedCheck: line?.check };
    return { ...run, ciState: suiteState(root, scope, line) === 'passed' ? 'passed' : 'owed', owedCheck: line.check };
  });
}

// ── command line ─────────────────────────────────────────────────────

function platformDir(given) {
  const found = given || ['.claude/code-platform/active', 'code-platform/active'].find((d) => fs.existsSync(d));
  if (!found) throw new Error('no code-platform/active folder; give --platform-dir');
  return path.resolve(found);
}

function getChecks(dir, args) {
  // Forward slashes: the script finds its libraries from its own path, under git bash too.
  const script = path.join(dir, 'get-pr-checks.sh').split(path.sep).join('/');
  const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', maxBuffer: MAX_LOG });
  if (r.error || r.status !== 0) {
    const why = String(r.error?.message || r.stderr).replace(/\s+/g, ' ').trim().slice(0, 300);
    throw new Error(`get-pr-checks.sh failed: ${why || `exit ${r.status}`}`);
  }
  return r.stdout;
}

function listChecks(dir, pr) {
  const out = getChecks(dir, [pr]);
  let list;
  try { list = JSON.parse(out); } catch { list = null; }
  if (!Array.isArray(list) || !list.every((c) => typeof c?.name === 'string' && STATES.includes(c.state))) {
    throw new Error('get-pr-checks.sh did not print a list of checks');
  }
  return list;
}

function result({ pr, check, 'platform-dir': given }) {
  if (!/^\d+$/.test(pr ?? '') || !check) throw new UsageError('result needs --pr <number> and --check <name>');
  const dir = platformDir(given);
  const all = listChecks(dir, pr);
  const named = all.filter((c) => c.name === check);
  // A job that needs another is listed late: while CI is busy, an unlisted check is waited for.
  if (!named.length && all.some((c) => c.state === 'pending')) {
    process.stderr.write('not listed yet; other checks of the PR are pending\n');
    process.stdout.write('waiting\n');
    return;
  }
  // The log is read only for checks that are all green: it decides between passed and the rest.
  const green = named.length > 0 && named.every((c) => c.state === 'pass');
  const log = green ? getChecks(dir, [pr, check]) : '';
  if (green) process.stderr.write(`${readText(log)}\n`);
  process.stdout.write(`${decide(named, log)}\n`);
}

function parseArgs(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!args[i].startsWith('--') || args[i + 1] === undefined) throw new UsageError(`bad argument: ${args[i]}`);
    flags[args[i].slice(2)] = args[i + 1];
  }
  return flags;
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  try {
    const flags = parseArgs(args);
    if (command === 'result') return result(flags);
    if (command !== 'covers') throw new UsageError('commands: covers, result');
    if (!flags.work || !flags.suite || !flags.check) throw new UsageError('covers needs --work <dir>, --suite <name> and --check <name>');
    const found = covers(flags);
    process.stdout.write(found ? 'covered\n' : 'not covered\n');
    process.exitCode = found ? 0 : 1;
  } catch (e) {
    process.stderr.write(`ci-checks.js: ${e.message}\n`);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  }
}

module.exports = { covers, decide, validCheck, stillOwed, ciState };

if (require.main === module) main();
