#!/usr/bin/env node
// red-tests.js — the one place that judges a red or too slow test (see "Red tests this run did not
// cause" in ../SKILL.md). The verdict and where the break came from are worked out from what the runs
// showed, never taken as input, and are kept in red-tests.json beside the run's state.
//
// Usage: node red-tests.js <command> (--feature <fid> | --story <id>) [--root <home>]
//   record --test <name> --level unit|integration|e2e --failure assertion|timeout|slow
//          --alone pass|fail|timeout [--longer pass|fail|unsupported] --main pass|fail|absent|could-not-run
//          --own yes|no      saves the evidence and prints the verdict and origin; with a check missing it
//                            saves nothing and names the next one (exit 1)
//   settle --test <name> (--commit <sha> | --item <id> --answered <question id>)
//   allow  --failing-file <file>   exit 0 only when every test listed (one per line) has origin main and no
//                            repair commit
//   open                           lists the origin-main tests not settled; exit 1 when there are any
//   small  --work <dir> [--paths-file <file>]   "small" (exit 0) or "bigger: <why>" (exit 1), from the
//          uncommitted changes of the work folder, or of the files listed

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validId, readQuestions, writeFileAtomic, stateFolder } = require('./questions.js');

const MAX_LINES = 20;
const CHECKS = {
  level: ['unit', 'integration', 'e2e'],
  failure: ['assertion', 'timeout', 'slow'],
  alone: ['pass', 'fail', 'timeout'],
  longer: ['pass', 'fail', 'unsupported'],
  main: ['pass', 'fail', 'absent', 'could-not-run'],
  own: ['yes', 'no'],
};
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;

class UsageError extends Error {}

// ── judging ───────────────────────────────────────────────────────────

// Why the evidence cannot be judged yet, in the order the checks are made, or null.
function missingCheck(e) {
  const bad = Object.keys(CHECKS).find((k) => e[k] !== undefined && !CHECKS[k].includes(e[k]));
  if (bad) return `--${bad} must be one of ${CHECKS[bad].join('|')}`;
  const need = (key) => (e[key] === undefined ? `the next check is missing: --${key} ${CHECKS[key].join('|')}` : null);
  if (e.level === 'unit' && e.longer !== undefined) return 'a unit test never gets a longer limit (--longer); one that runs out of time is a slow unit test';
  const first = need('level') || need('failure') || need('alone');
  if (first) return first;
  if (e.level !== 'unit' && e.alone === 'timeout' && e.longer === undefined) return need('longer');
  if (e.alone !== 'timeout' && e.longer !== undefined) return '--longer is only for a test that ran out of time alone';
  return need('main') || need('own');
}

// {verdict, origin} from the evidence, or {refused}.
function judge(evidence) {
  const refused = missingCheck(evidence);
  if (refused) return { refused };
  const { level, failure, alone, longer, main, own } = evidence;
  const onMain = main === 'fail' && own === 'no' && longer !== 'unsupported';
  const origin = onMain ? 'main' : 'this-feature';
  if (alone === 'pass' || longer === 'pass') return { verdict: 'flaky', origin };
  if (onMain) return { verdict: 'already-broken', origin };
  const slow = level === 'unit' && failure !== 'assertion';
  return { verdict: slow ? 'slow' : 'broken', origin };
}

// ── the size of a repair ──────────────────────────────────────────────

// The changed lines of one file's section of a diff, and whether one of them is under "## Interface".
// The diff must carry enough context to show the heading (the `small` command asks for all of it).
function sectionChanges(section) {
  const isMarkdown = /\.md"?\r?$/i.test(section.split('\n')[0]);
  const inside = { '-': false, '+': false };
  let inHunk = false;
  let lines = 0;
  let iface = false;
  for (const raw of section.split('\n')) {
    if (raw.startsWith('@@')) { inHunk = true; continue; }
    const mark = raw[0];
    if (!inHunk || !['+', '-', ' '].includes(mark)) continue;
    const text = raw.slice(1).replace(/\r$/, '');
    const sides = mark === ' ' ? ['-', '+'] : [mark];
    const was = sides.some((s) => inside[s]);
    for (const s of sides) {
      if (/^##\s+Interface\s*$/.test(text)) inside[s] = true;
      else if (/^#{1,2}\s/.test(text)) inside[s] = false;
    }
    if (mark === ' ') continue;
    lines++;
    if (isMarkdown && (was || sides.some((s) => inside[s]))) iface = true;
  }
  return { lines, iface };
}

// "small" (one file, at most 20 added plus removed lines, no Interface line) or "bigger: <why>".
function size(diff) {
  const sections = String(diff).split(/^diff --git /m).slice(1);
  if (!sections.length) return 'bigger: no changed file to measure';
  if (sections.length > 1) return `bigger: ${sections.length} files changed`;
  const [section] = sections;
  if (/^(Binary files .* differ|GIT binary patch)\r?$/m.test(section)) return 'bigger: a binary file changed';
  const { lines, iface } = sectionChanges(section);
  if (iface) return 'bigger: an ## Interface line changed';
  return lines > MAX_LINES ? `bigger: ${lines} changed lines, more than ${MAX_LINES}` : 'small';
}

function git(work, args, okStatus = [0]) {
  // --literal-pathspecs: a listed `app/[id]/page.tsx` is that file, not also `app/i/page.tsx`.
  const r = spawnSync('git', ['--literal-pathspecs', '-c', 'core.quotepath=false', ...args], { cwd: work, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (!okStatus.includes(r.status)) throw new Error(`git ${args[0]} failed in ${work}: ${(r.stderr || String(r.error || '')).trim()}`);
  return r.stdout;
}

// The uncommitted changes of the work folder, staged or not, new files included, with whole files as context.
function workDiff(work, only) {
  const flags = ['--no-color', '--no-ext-diff', '--no-textconv', '-U1000000'];
  const scope = only.length ? ['--', ...only] : [];
  const tracked = git(work, ['diff', 'HEAD', '-M', ...flags, ...scope]);
  const untracked = git(work, ['ls-files', '-o', '--exclude-standard', '-z', ...scope]).split('\0').filter(Boolean);
  // --no-index exits 1 when the two sides differ.
  return [tracked, ...untracked.map((f) => git(work, ['diff', '--no-index', ...flags, '--', '/dev/null', f], [0, 1]))].join('');
}

// ── settling and allowing ─────────────────────────────────────────────

const isSettled = (r) => Boolean(r.commit || r.item);
const openTests = (records) => records.filter((r) => r.origin === 'main' && !isSettled(r));

// The names that may not be committed over: not judged, judged as this run's own, or settled by a repair
// commit and red all the same (recording it again drops the commit).
function notAllowed(records, names) {
  return names.filter((n) => !records.some((r) => r.test === n && r.origin === 'main' && !r.commit));
}

// Whether a question's text names this test itself: the whole name in backticks, so that a longer name
// that holds it (spaces included) is another test.
const namesTest = (text, test) => String(text).includes(`\`${test}\``);

// {records} with the test settled, or {refused}. An item needs an answered question that names the test in
// backticks: only a person chooses it.
function settle(records, { test, commit, item, answered }, questions) {
  const found = records.find((r) => r.test === test);
  if (!found) return { refused: `${test} has not been judged; record it first` };
  if (found.origin !== 'main') return { refused: `${test} has origin this-feature: it is fixed, never settled` };
  if (Boolean(commit) === Boolean(item)) return { refused: 'give --commit <sha> or --item <id> --answered <question id>' };
  if (commit && !COMMIT_RE.test(commit)) return { refused: `not a commit id: ${commit}` };
  if (item) {
    if (!validId(item)) return { refused: `not an item id: ${item}` };
    const q = questions.find((x) => x && x.id === answered);
    if (!q || q.answer === null || q.answer === undefined) return { refused: `an item needs an answered question; ${answered || '(none given)'} has no answer` };
    if (!namesTest(q.text, test)) return { refused: `question ${answered} does not name ${test} in backticks` };
  }
  const how = commit ? { commit } : { item, question: answered };
  return { records: records.map((r) => (r === found ? { ...r, ...how } : r)) };
}

// A judged test replaces its old record. A person's choice of an item stands while the break is still
// main's; a repair commit does not, because the test is red again.
function withRecord(records, next) {
  const old = records.find((r) => r.test === next.test);
  const kept = old && old.item && next.origin === 'main' ? { item: old.item, question: old.question } : {};
  return [...records.filter((r) => r !== old), { ...next, ...kept }];
}

// ── the records file ──────────────────────────────────────────────────

const recordsFile = (root, scope) => path.join(stateFolder(root, scope), 'red-tests.json');

// The saved records, [] when there is no file. A file that cannot be read is an error, never an empty list.
function readRecords(root, scope) {
  const file = recordsFile(root, scope);
  if (!fs.existsSync(file)) return [];
  let list;
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`cannot read ${file}: ${e.message}`); }
  if (!Array.isArray(list)) throw new Error(`${file} is not a JSON array`);
  return list;
}

const writeRecords = (root, scope, list) => writeFileAtomic(recordsFile(root, scope), `${JSON.stringify(list, null, 2)}\n`);

// ── commands ──────────────────────────────────────────────────────────

const out = (line) => process.stdout.write(`${line}\n`);
function refuse(why) { out(`refused: ${why}`); return 1; }
const linesOf = (file) => fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);

function required(flags, names) {
  const missing = names.filter((n) => flags[n] === undefined);
  if (missing.length) throw new UsageError(`missing --${missing.join(', --')}`);
}

function cmdRecord(flags, root, scope) {
  required(flags, ['test']);
  const name = flags.test.trim();
  // The name is printed to a terminal and into the PR body.
  if (!name || /\p{Cc}/u.test(name)) throw new UsageError('--test is one non-empty line with no control characters');
  const checks = Object.keys(CHECKS).filter((k) => flags[k] !== undefined).map((k) => [k, flags[k]]);
  const evidence = { test: name, ...Object.fromEntries(checks) };
  const result = judge(evidence);
  if (result.refused) return refuse(result.refused);
  writeRecords(root, scope, withRecord(readRecords(root, scope), { ...evidence, ...result }));
  out(`${name}: verdict=${result.verdict} origin=${result.origin}`);
  return 0;
}

function cmdSettle(flags, root, scope) {
  required(flags, ['test']);
  const questions = readQuestions(root, scope);
  if (!Array.isArray(questions)) return refuse('questions.json cannot be read');
  const result = settle(readRecords(root, scope), flags, questions);
  if (result.refused) return refuse(result.refused);
  writeRecords(root, scope, result.records);
  out(`${flags.test}: settled ${flags.commit ? `by commit ${flags.commit}` : `as #${flags.item}`}`);
  return 0;
}

function cmdAllow(flags, root, scope) {
  required(flags, ['failing-file']);
  const names = linesOf(flags['failing-file']);
  if (!names.length) return refuse('the failing list is empty, so nothing shows why the run is red');
  const bad = notAllowed(readRecords(root, scope), names);
  for (const n of bad) out(`refused: ${n} is not shown to be broken on main`);
  if (bad.length) return 1;
  out('allowed: every failing test is broken on main');
  return 0;
}

function cmdOpen(flags, root, scope) {
  const open = openTests(readRecords(root, scope));
  for (const r of open) out(`open: ${r.test} (${r.verdict})`);
  return open.length ? 1 : 0;
}

function cmdSmall(flags) {
  required(flags, ['work']);
  const listed = flags['paths-file'] ? linesOf(flags['paths-file']) : [];
  if (flags['paths-file'] && !listed.length) throw new UsageError('--paths-file lists no file');
  const result = size(workDiff(flags.work, listed));
  out(result);
  return result === 'small' ? 0 : 1;
}

const COMMANDS = {
  record: { run: cmdRecord, flags: ['test', ...Object.keys(CHECKS)] },
  settle: { run: cmdSettle, flags: ['test', 'commit', 'item', 'answered'] },
  allow: { run: cmdAllow, flags: ['failing-file'] },
  open: { run: cmdOpen, flags: [] },
  small: { run: cmdSmall, flags: ['work', 'paths-file'] },
};

function parseFlags(args, allowed) {
  const flags = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].replace(/^--/, '');
    if (!args[i].startsWith('--') || !allowed.includes(name) || args[i + 1] === undefined) throw new UsageError(`bad argument: ${args[i]}`);
    flags[name] = args[i + 1];
  }
  return flags;
}

function run([command, ...args]) {
  const spec = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : null;
  if (!spec) throw new UsageError(`commands: ${Object.keys(COMMANDS).join(', ')}`);
  const flags = parseFlags(args, ['feature', 'story', 'root', ...spec.flags]);
  if ((flags.feature === undefined) === (flags.story === undefined) || !validId(flags.feature ?? flags.story)) {
    throw new UsageError('give one of --feature <fid> or --story <id>');
  }
  const scope = flags.feature !== undefined ? { feature: flags.feature } : { story: flags.story };
  return spec.run(flags, path.resolve(flags.root || '.'), scope);
}

function main() {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`red-tests.js: ${e.message}\n`);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  }
}

module.exports = { judge, size, settle, notAllowed, openTests, readRecords, namesTest };

if (require.main === module) main();
