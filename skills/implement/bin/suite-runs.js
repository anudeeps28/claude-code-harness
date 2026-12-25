#!/usr/bin/env node
// suite-runs.js — one `event=suite-run` line in progress.log per whole-suite run, with its duration. The
// main session is the only writer. The duration comes before the result, and the whole line stays under the
// 200 characters progress.js keeps.
//
// Usage: node suite-runs.js record (--feature <fid> [--story <sid>] | --story <id>) [--root <home>]
//          --suite <name> --seconds <n>
//          (--passed <p> --failed <f> --skipped <s> | --no-tests | --build-failed | --did-not-run <reason>
//           | --ci <check name>)
//          [--crashed] [--skipped-here <file>]
//
// --crashed says the suite started and then crashed, so an unknown number of tests never ran. It goes with the
// counts, --failed at least 1, and pr-gate.js never excuses such a run.
// --ci says the suite was not run here and the project's CI runs it, under that check name (ci-checks.js).
// A did-not-run reason is stored on one line, `"` as `'`, cut at 100 characters, and the stored text cannot
// hold the word pass, passes or passed (pr-gate.js refuses such a line). Suite names match in any case.
// --skipped-here names the tests of the run skipped because of this machine, one "<test>: <reason>" per line.
// They are kept in skipped-here.md beside progress.log (a log line is cut at 200 characters), for the latest
// run of each suite only: a run given none keeps its own suite's when --skipped is above 0, else clears them.
// A Feature's story-level run (--story with --feature) leaves the file alone, as the report gives
// Feature-level results.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validId, stateFolder, writeFileAtomic } = require('./questions.js');
const { cleanDetail, parseLine } = require('./progress.js');

const MAX_SUITE = 60;
const MAX_CHECK = 100;
// Short enough that progress.js cuts nothing off, so a reason is stored the same whatever the run took.
const MAX_REASON = 100;
const PASS_WORD = /\bpass(es|ed)?\b/i;
const COUNTS = ['passed', 'failed', 'skipped'];
const VALUES = ['feature', 'story', 'root', 'suite', 'seconds', 'ci', 'did-not-run', 'skipped-here', ...COUNTS];
const SWITCHES = { '--no-tests': 'noTests', '--build-failed': 'buildFailed', '--crashed': 'crashed' };

class UsageError extends Error {}

// The reason as progress.js will store it. Tabs and line breaks become a space first, so none is lost.
const storedReason = (text) => cleanDetail(String(text).replace(/\s+/g, ' ')).slice(0, MAX_REASON).trimEnd();

// A check name is kept in one-line records, so it must survive them unchanged.
const validCheck = (name) => typeof name === 'string' && name.length > 0 && name.length <= MAX_CHECK
  // Control characters are what this refuses, so the pattern names them.
  // eslint-disable-next-line no-control-regex
  && name === name.trim() && !/["\x00-\x1f\x7f]|\s{2}/.test(name);

// Suite names match in any case.
const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

function resultText(run) {
  const given = COUNTS.filter((k) => run[k] !== undefined);
  const kinds = [given.length > 0, Boolean(run.noTests), Boolean(run.buildFailed), run.didNotRun !== undefined, run.ci !== undefined];
  if (kinds.filter(Boolean).length !== 1) throw new UsageError('give one result: the three counts, no tests, a failed build, did not run or left to CI');
  if (run.crashed && !(Number(run.failed) > 0)) throw new UsageError('--crashed goes with the three counts, --failed at least 1');
  if (run.noTests) return 'no tests';
  if (run.buildFailed) return 'build failed';
  if (run.ci !== undefined) {
    if (!validCheck(run.ci)) throw new UsageError('--ci is a check name of at most 100 characters, with no double quote or double space');
    return `ci: ${run.ci}`;
  }
  if (run.didNotRun !== undefined) {
    const reason = storedReason(run.didNotRun);
    if (!reason) throw new UsageError('did not run needs a reason');
    if (PASS_WORD.test(reason)) throw new UsageError('the reason for a suite that did not run cannot say "pass", "passes" or "passed"');
    return `did not run: ${reason}`;
  }
  if (!COUNTS.every((k) => /^\d+$/.test(String(run[k])))) throw new UsageError('give --passed, --failed and --skipped as whole numbers');
  const [passed, failed, skipped] = COUNTS.map((k) => Number(run[k]));
  const result = failed ? 'failed' : passed ? 'passed' : 'no tests';
  return `${result}; ${passed} passed, ${failed} failed, ${skipped} skipped${run.crashed ? '; crashed' : ''}`;
}

// The detail of one progress line: "<suite>; <n>s; <result>".
function suiteLine(run) {
  const suite = String(run.suite ?? '').trim();
  if (!suite || suite.length > MAX_SUITE || /[;\r\n]/.test(suite)) throw new UsageError(`--suite is a name of at most ${MAX_SUITE} characters with no ";"`);
  if (!/^\d+(\.\d+)?$/.test(String(run.seconds))) throw new UsageError('--seconds is the duration in seconds');
  return `${suite}; ${Number(run.seconds)}s; ${resultText(run)}`;
}

const LINE = /^([^;]+); (\d+(?:\.\d+)?)s; (?:(passed|failed|no tests)(?:; (\d+) passed, (\d+) failed, (\d+) skipped(; crashed)?)?|(build failed)|did not run(?:: (.*))?|ci: (.*))$/;

function parseDetail(detail) {
  const m = detail.match(LINE);
  if (!m) return null;
  const [, suite, seconds, counted, passed, failed, skipped, crashed, broken, reason, check] = m;
  const run = { suite, seconds: Number(seconds) };
  if (broken) return { ...run, result: 'build-failed' };
  if (check !== undefined) return { ...run, result: 'ci', check };
  if (!counted) return { ...run, result: 'did-not-run', reason: reason || '' };
  const result = counted === 'no tests' ? 'no-tests' : counted;
  if (passed === undefined) return { ...run, result };
  return { ...run, result, passed: Number(passed), failed: Number(failed), skipped: Number(skipped), ...(crashed && { crashed: true }) };
}

const logFile = (root, scope) => path.join(stateFolder(root, scope), 'progress.log');

// The suite runs of a Feature ({feature}; a story's run carries `story`) or of a standalone run ({story}).
function readSuiteRuns(root, scope) {
  const file = logFile(root, scope);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').replace(/\r/g, '').split('\n').flatMap((line) => {
    const parsed = parseLine(line);
    const run = parsed?.event === 'suite-run' && parseDetail(parsed.detail);
    if (!run) return [];
    const story = scope.feature !== undefined && (parsed.who.match(/(?:^| )story=(\S+)/) || [])[1];
    return [story ? { ...run, story } : run];
  });
}

// The last run of each suite among those of the run's own level (no story).
function latestPerSuite(records) {
  return [...new Map(records.filter((r) => r.story === undefined).map((r) => [r.suite.toLowerCase(), r])).values()];
}

const skippedFile = (root, scope) => path.join(stateFolder(root, scope), 'skipped-here.md');
const readLines = (file) => fs.readFileSync(file, 'utf8').replace(/\r/g, '').split('\n');

// skipped-here.md as a Map: suite → its "<test>: <reason>" lines ("## <suite>", then "- " lines).
function skippedBySuite(root, scope) {
  const file = skippedFile(root, scope);
  if (!fs.existsSync(file)) return new Map();
  return readLines(file).reduce(({ map, suite }, line) => {
    if (line.startsWith('## ')) return { map, suite: line.slice(3) };
    if (suite === null || !line.startsWith('- ')) return { map, suite };
    return { map: new Map([...map, [suite, [...(map.get(suite) || []), line.slice(2)]]]), suite };
  }, { map: new Map(), suite: null }).map;
}

// The lines of a --skipped-here file, each "<test>: <reason>".
function skippedInput(file) {
  const lines = readLines(file).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const bad = lines.find((l) => !/.: ./.test(l));
  if (bad) throw new UsageError(`--skipped-here needs "<test>: <reason>" on each line, not "${bad}"`);
  return lines;
}

// Replaces one suite's lines, leaving the others.
function writeSkippedHere(root, scope, suite, lines) {
  const file = skippedFile(root, scope);
  if (!lines.length && !fs.existsSync(file)) return;
  const others = [...skippedBySuite(root, scope)].filter(([name]) => name.toLowerCase() !== suite.toLowerCase());
  const next = lines.length ? [...others, [suite, lines]] : others;
  writeFileAtomic(file, next.map(([name, list]) => `## ${name}\n${list.map((l) => `- ${l}\n`).join('')}`).join(''));
}

function parseArgs(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i].replace(/^--/, '');
    if (Object.hasOwn(SWITCHES, args[i])) flags[SWITCHES[args[i]]] = true;
    else if (args[i].startsWith('--') && VALUES.includes(name) && args[i + 1] !== undefined) flags[name] = args[++i];
    else throw new UsageError(`bad argument: ${args[i]}`);
  }
  return flags;
}

function record(args) {
  const { feature, story, root, 'did-not-run': didNotRun, 'skipped-here': skippedHere, ...rest } = parseArgs(args);
  const ids = [feature, story].filter((v) => v !== undefined);
  if (!ids.length || !ids.every(validId)) throw new UsageError('give --feature <fid> [--story <sid>] or --story <id>');
  const detail = suiteLine({ ...rest, ...(didNotRun === undefined ? {} : { didNotRun }) });
  // Read before anything is recorded, so a bad file records nothing.
  const skipped = skippedHere === undefined ? [] : skippedInput(skippedHere);
  const who = feature === undefined ? [story] : ['--feature', feature, story ?? '-'];
  const script = path.join(__dirname, 'progress.js');
  const home = path.resolve(root || '.');
  const r = spawnSync(process.execPath, [script, '--root', home, ...who, 'suite-run', 'testing', detail], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error((r.stderr || String(r.error || 'progress.js failed')).trim());
  // Skips with no names given say nothing about the names on file.
  const unnamed = skippedHere === undefined && Number(rest.skipped) > 0;
  const runLevel = feature === undefined || story === undefined;
  if (runLevel && !unnamed) writeSkippedHere(home, feature === undefined ? { story } : { feature }, String(rest.suite).trim(), skipped);
  process.stdout.write(r.stdout);
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command !== 'record') throw new UsageError('commands: record');
    record(args);
  } catch (e) {
    process.stderr.write(`suite-runs.js: ${e.message}\n`);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  }
}

module.exports = { suiteLine, parseDetail, readSuiteRuns, latestPerSuite, skippedBySuite, validCheck, sameName, PASS_WORD };

if (require.main === module) main();
