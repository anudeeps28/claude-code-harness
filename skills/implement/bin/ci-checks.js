#!/usr/bin/env node
// ci-checks.js — a suite only CI can run: whether CI runs it on pull requests, and what CI answered
// ("Following CI" in ../SKILL.md).
//
// Usage: node ci-checks.js covers --work <dir> --suite <name> --check <name> [--base <branch>]
//          prints "covered" (exit 0) or "not covered" (exit 1): a job of that check name, in a CI file of the
//          branch at <dir> that runs on pull requests into <branch>, runs the suite. With no --base, a
//          workflow with a branch filter is not covered
//        node ci-checks.js wait --pr <PR#> --check <name> --work <dir> [--limit <seconds>] [--root <home>]
//                                [--feature <fid>] [--platform-dir <dir>]
//          the whole wait for one check: waits until the PR's head is the HEAD of <dir> (20 looks, 15 seconds
//          apart), then reads get-pr-checks.sh of --platform-dir (default .claude/code-platform/active, then
//          code-platform/active) once a minute, and prints the one answer it ends with (exit 0): passed, failed,
//          waiting, ran nothing, tests skipped or missing. That is a final one, "missing" after 10 minutes of it,
//          or the last one at the limit (default 3600 seconds). "passed" needs a test summary in the log with a
//          test passed and none skipped, one per check of that name. A check not listed while another is pending
//          is "waiting". Stderr says what was read in the log. The head is read again at every look: a head that
//          moved ends the wait at once. Each gh or az call, get-pr-checks.sh included, has 5 minutes. A look
//          that fails is tried once more, then exit 1 says why, never an answer. --root (default .) holds the
//          manifest naming the platform (gh or az) and, with --feature, gets tasks/features/<fid>/heartbeat
//          rewritten at every look, so the Feature stays claimed.
//
// Exit 2: usage error.
//
// The state is a "ci-owed: <suite> = <check>" line in feature-state.md (a standalone run:
// executor-state.md), read with progress.log: see suiteState.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { stateFolder, validId } = require('./questions.js');
const { covers } = require('./ci-jobs.js');
const { parseLine } = require('./progress.js');
const { parseDetail, sameName } = require('./suite-runs.js');
const { codePlatform } = require('./settings.js');

const STATES = ['pass', 'fail', 'pending', 'skipped'];
const MAX_LOG = 256 * 1024 * 1024;
// How the PR's source commit is asked for, by the manifest's codePlatform. "$1" is the PR number.
const HEAD_COMMANDS = {
  github: 'gh pr view "$1" --json headRefOid --jq .headRefOid',
  'azure-repos': 'az repos pr show --id "$1" --query lastMergeSourceCommit.commitId -o tsv',
};
const HEAD_LOOKS = 20;
const HEAD_GAP_MS = 15 * 1000;
const LOOK_GAP_MS = 60 * 1000;
const MISSING_MS = 10 * 60 * 1000;
const DEFAULT_LIMIT_S = 3600;
const CALL_MS = 5 * 60 * 1000;

class UsageError extends Error {}

// ── what CI's log says ───────────────────────────────────────────────

// A log line without its job and step columns, its timestamp and its colours.
const bareLine = (line) => line
  // The escape character is what a terminal colour code starts with, so it is meant here.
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

// "<suite> = <check name>", the value of a ci-owed line, as {suite, check}, or null.
function parseOwed(value) {
  const m = value.match(/^([^=;]+?) = (.*)$/);
  return m && { suite: m[1], check: m[2] };
}

const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r/g, '').split('\n') : []);

// The "ci-owed:" lines of a Feature's ({feature}) or a standalone run's ({story}) state file.
function readOwed(root, scope) {
  const file = scope.feature !== undefined ? 'feature-state.md' : 'executor-state.md';
  return readLines(path.join(stateFolder(root, scope), file)).flatMap((line) => {
    const m = line.match(/^ci-owed:[ \t]*(.*?)[ \t]*$/);
    const owed = m && parseOwed(m[1]);
    return owed ? [owed] : [];
  });
}

const OWED_EVENTS = new Set(['ci-waiting', 'ci-result', 'suite-run']);

// What one event of a suite makes of it: "owed", "passed" or "nowhere" (recorded as did not run). `detail`
// is the line's, which starts "<suite>;".
function afterEvent(state, { event, detail }, check) {
  if (event === 'ci-waiting') return 'owed';
  if (event === 'suite-run') {
    const result = parseDetail(detail)?.result;
    if (result === 'did-not-run') return 'nowhere';
    return result === 'ci' && state === 'nowhere' ? 'owed' : state;
  }
  if (detail.slice(detail.indexOf(';') + 1).trim() === `passed; ${check}`) return 'passed';
  return state === 'passed' ? 'owed' : state;
}

// A suite left to CI is owed until a ci-result says passed or it is recorded as did not run, whichever is
// last; --ci or a new ci-waiting after that owes it again.
function suiteState(root, scope, { suite, check }) {
  return readLines(path.join(stateFolder(root, scope), 'progress.log')).reduce((state, line) => {
    const parsed = parseLine(line);
    const at = parsed && OWED_EVENTS.has(parsed.event) ? parsed.detail.indexOf(';') : -1;
    if (at < 0 || !sameName(parsed.detail.slice(0, at), suite)) return state;
    return afterEvent(state, parsed, check);
  }, 'owed');
}

const stillOwed = (root, scope) => readOwed(root, scope).filter((o) => suiteState(root, scope, o) === 'owed');

// The runs, each one left to CI marked: `ciState` passed, owed or unowed, and the check its ci-owed line names.
function ciState(root, scope, runs) {
  const owed = readOwed(root, scope);
  return runs.map((run) => {
    if (run.result !== 'ci') return run;
    const line = owed.find((o) => sameName(o.suite, run.suite));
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

// A call of bash that reaches the platform. A hung one would outlast the wait's limit, so it has its own.
function bash(args, run = spawnSync) {
  const r = run('bash', args, { encoding: 'utf8', maxBuffer: MAX_LOG, timeout: CALL_MS });
  return r.error?.code === 'ETIMEDOUT' ? { ...r, error: new Error(`no answer within ${CALL_MS / 60000} minutes`) } : r;
}

function getChecks(dir, args, run) {
  // Forward slashes: the script finds its libraries from its own path, under git bash too.
  const script = path.join(dir, 'get-pr-checks.sh').split(path.sep).join('/');
  const r = bash([script, ...args], run);
  if (r.error || r.status !== 0) {
    const why = String(r.error?.message || r.stderr).replace(/\s+/g, ' ').trim().slice(0, 300);
    throw new Error(`get-pr-checks.sh failed: ${why || `exit ${r.status}`}`);
  }
  return r.stdout;
}

function listChecks(dir, pr, run) {
  const out = getChecks(dir, [pr], run);
  let list;
  try { list = JSON.parse(out); } catch { list = null; }
  if (!Array.isArray(list) || !list.every((c) => typeof c?.name === 'string' && STATES.includes(c.state))) {
    throw new Error('get-pr-checks.sh did not print a list of checks');
  }
  return list;
}

// One look at a check: {answer, note}, the note being what the look has to say on stderr.
function look(dir, pr, check, run) {
  const all = listChecks(dir, pr, run);
  const named = all.filter((c) => c.name === check);
  // A job that needs another is listed late: while CI is busy, an unlisted check is waited for.
  if (!named.length && all.some((c) => c.state === 'pending')) {
    return { answer: 'waiting', note: 'not listed yet; other checks of the PR are pending' };
  }
  // The log is read only for checks that are all green: it decides between passed and the rest.
  const green = named.length > 0 && named.every((c) => c.state === 'pass');
  const log = green ? getChecks(dir, [pr, check], run) : '';
  return { answer: decide(named, log), note: green ? readText(log) : '' };
}

function print({ answer, note }) {
  if (note) process.stderr.write(`${note}\n`);
  process.stdout.write(`${answer}\n`);
}

// ── the wait for one check ───────────────────────────────────────────

function headCommand(root) {
  const platform = codePlatform(root);
  if (!Object.hasOwn(HEAD_COMMANDS, platform ?? '')) {
    throw new Error(`no codePlatform of ${Object.keys(HEAD_COMMANDS).join(' or ')} in ${path.join(root, '.claude', '.harness-manifest.json')}`);
  }
  return HEAD_COMMANDS[platform];
}

function headOf(command, pr, run) {
  const r = bash(['-c', command, 'bash', pr], run);
  const head = String(r.stdout ?? '').trim();
  if (!r.error && r.status === 0 && /^[0-9a-f]{40,64}$/i.test(head)) return head;
  const why = String(r.error?.message || r.stderr || head).replace(/\s+/g, ' ').trim().slice(0, 300);
  throw new Error(`the PR's head could not be read: ${why || `exit ${r.status}`}`);
}

function pushedCommit(work) {
  const r = spawnSync('git', ['-C', work, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`cannot read the HEAD of ${work}: ${String(r.stderr || r.error).trim()}`);
  return r.stdout.trim();
}

// Rewrites the file `feature-state.js claim` and `live` read as a sign of life; a standalone run has none.
function heartbeatOf(root, fid) {
  if (fid === undefined) return () => {};
  const dir = validId(fid) && stateFolder(root, { feature: fid });
  if (!dir || !fs.existsSync(dir)) throw new Error(`no Feature folder for "${fid}" under ${root}`);
  return () => {
    try {
      fs.writeFileSync(path.join(dir, 'heartbeat'), `${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}\n`);
    } catch (e) {
      // The wait goes on; the person is told why the Feature may read as idle.
      process.stderr.write(`heartbeat not written: ${e.message}\n`);
    }
  };
}

const pause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// A look that fails is tried once more; the second failure is the error.
function twice(run, sleep) {
  try { return run(); } catch {
    sleep(HEAD_GAP_MS);
    return run();
  }
}

function awaitHead(head, pushed, { beat, sleep }) {
  for (let i = 1; ; i++) {
    beat();
    if (twice(head, sleep) === pushed) return;
    if (i >= HEAD_LOOKS) throw new Error(`the PR does not show ${pushed} as its head`);
    sleep(HEAD_GAP_MS);
  }
}

// Looks once a minute until the answer is final, missing for 10 minutes, or the limit is reached. Each look
// ends with `stillThere`, which throws when the PR's head moved: what was just seen is another commit's.
function followCheck(seeCheck, stillThere, limitMs, { beat, now, sleep }) {
  const start = now();
  let missingSince = null;
  for (;;) {
    beat();
    const seen = twice(seeCheck, sleep);
    stillThere();
    if (seen.answer === 'missing') missingSince ??= now();
    else if (seen.answer === 'waiting') missingSince = null;
    else return seen;
    const gone = missingSince !== null && now() - missingSince >= MISSING_MS;
    if (gone || now() - start >= limitMs) return seen;
    sleep(LOOK_GAP_MS);
  }
}

// The answer for the pushed commit's check. `clock` is {now, sleep, spawn?}; tests give their own.
function wait(options, clock = { now: Date.now, sleep: pause }) {
  const { pr, check, work, feature, limit = String(DEFAULT_LIMIT_S), 'platform-dir': given } = options;
  if (!/^\d+$/.test(pr ?? '') || !check || !work || !/^\d+$/.test(limit)) {
    throw new UsageError('wait needs --pr <number>, --check <name> and --work <dir>; --limit is in seconds');
  }
  const root = path.resolve(options.root || '.');
  const dir = platformDir(given);
  const command = headCommand(root);
  const head = () => headOf(command, pr, clock.spawn);
  const pushed = pushedCommit(work);
  const run = { ...clock, beat: heartbeatOf(root, feature) };
  awaitHead(head, pushed, run);
  const stillThere = () => {
    const seenHead = twice(head, run.sleep);
    if (seenHead !== pushed) throw new Error(`the PR's head is now ${seenHead}, not the pushed commit ${pushed}: it moved during the wait`);
  };
  return followCheck(() => look(dir, pr, check, clock.spawn), stillThere, Number(limit) * 1000, run);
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
    if (command === 'wait') return print(wait(flags));
    if (command !== 'covers') throw new UsageError('commands: covers, wait');
    if (!flags.work || !flags.suite || !flags.check) throw new UsageError('covers needs --work <dir>, --suite <name> and --check <name>');
    const found = covers(flags);
    process.stdout.write(found ? 'covered\n' : 'not covered\n');
    process.exitCode = found ? 0 : 1;
  } catch (e) {
    process.stderr.write(`ci-checks.js: ${e.message}\n`);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  }
}

module.exports = { covers, decide, parseOwed, stillOwed, ciState, wait };

if (require.main === module) main();
