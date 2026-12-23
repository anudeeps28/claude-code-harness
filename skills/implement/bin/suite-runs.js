#!/usr/bin/env node
// suite-runs.js — one `event=suite-run` line in progress.log per whole-suite run, with its duration. The
// main session is the only writer. The duration comes before the result, so a long reason that progress.js
// cuts at 200 characters never takes it with it.
//
// Usage: node suite-runs.js record (--feature <fid> [--story <sid>] | --story <id>) [--root <home>]
//          --suite <name> --seconds <n>
//          (--passed <p> --failed <f> --skipped <s> | --no-tests | --build-failed | --did-not-run <reason>)

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validId, stateFolder } = require('./questions.js');

const MAX_SUITE = 60;
const COUNTS = ['passed', 'failed', 'skipped'];
const VALUES = ['feature', 'story', 'root', 'suite', 'seconds', 'did-not-run', ...COUNTS];
const SWITCHES = { '--no-tests': 'noTests', '--build-failed': 'buildFailed' };

class UsageError extends Error {}

function resultText(run) {
  const given = COUNTS.filter((k) => run[k] !== undefined);
  const kinds = [given.length > 0, Boolean(run.noTests), Boolean(run.buildFailed), run.didNotRun !== undefined];
  if (kinds.filter(Boolean).length !== 1) throw new UsageError('give one result: the three counts, no tests, a failed build or did not run');
  if (run.noTests) return 'no tests';
  if (run.buildFailed) return 'build failed';
  if (run.didNotRun !== undefined) {
    const reason = String(run.didNotRun).replace(/\s+/g, ' ').trim();
    if (!reason) throw new UsageError('did not run needs a reason');
    if (/passed/i.test(reason)) throw new UsageError('the reason for a suite that did not run cannot say "passed"');
    return `did not run: ${reason}`;
  }
  if (!COUNTS.every((k) => /^\d+$/.test(String(run[k])))) throw new UsageError('give --passed, --failed and --skipped as whole numbers');
  const [passed, failed, skipped] = COUNTS.map((k) => Number(run[k]));
  const result = failed ? 'failed' : passed ? 'passed' : 'no tests';
  return `${result}; ${passed} passed, ${failed} failed, ${skipped} skipped`;
}

// The detail of one progress line: "<suite>; <n>s; <result>".
function suiteLine(run) {
  const suite = String(run.suite ?? '').trim();
  if (!suite || suite.length > MAX_SUITE || /[;\r\n]/.test(suite)) throw new UsageError(`--suite is a name of at most ${MAX_SUITE} characters with no ";"`);
  if (!/^\d+(\.\d+)?$/.test(String(run.seconds))) throw new UsageError('--seconds is the duration in seconds');
  return `${suite}; ${Number(run.seconds)}s; ${resultText(run)}`;
}

const LINE = /^([^;]+); (\d+(?:\.\d+)?)s; (?:(passed|failed|no tests)(?:; (\d+) passed, (\d+) failed, (\d+) skipped)?|(build failed)|did not run(?:: (.*))?)$/;

function parseDetail(detail) {
  const m = detail.match(LINE);
  if (!m) return null;
  const [, suite, seconds, counted, passed, failed, skipped, broken, reason] = m;
  const run = { suite, seconds: Number(seconds) };
  if (broken) return { ...run, result: 'build-failed' };
  if (!counted) return { ...run, result: 'did-not-run', reason: reason || '' };
  const result = counted === 'no tests' ? 'no-tests' : counted;
  if (passed === undefined) return { ...run, result };
  return { ...run, result, passed: Number(passed), failed: Number(failed), skipped: Number(skipped) };
}

const logFile = (root, scope) => path.join(stateFolder(root, scope), 'progress.log');

// The suite runs of a Feature ({feature}; a story's run carries `story`) or of a standalone run ({story}).
function readSuiteRuns(root, scope) {
  const file = logFile(root, scope);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').replace(/\r/g, '').split('\n').flatMap((line) => {
    const m = line.match(/^\[harness\] ts=\S+ (.*?) event=suite-run phase=\S+ detail="(.*)"$/);
    const run = m && parseDetail(m[2]);
    if (!run) return [];
    const story = scope.feature !== undefined && (m[1].match(/(?:^| )story=(\S+)/) || [])[1];
    return [story ? { ...run, story } : run];
  });
}

// The last run of each suite among those of the run's own level (no story).
function latestPerSuite(records) {
  return [...new Map(records.filter((r) => r.story === undefined).map((r) => [r.suite, r])).values()];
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
  const { feature, story, root, 'did-not-run': didNotRun, ...rest } = parseArgs(args);
  const ids = [feature, story].filter((v) => v !== undefined);
  if (!ids.length || !ids.every(validId)) throw new UsageError('give --feature <fid> [--story <sid>] or --story <id>');
  const detail = suiteLine({ ...rest, ...(didNotRun === undefined ? {} : { didNotRun }) });
  const who = feature === undefined ? [story] : ['--feature', feature, story ?? '-'];
  const script = path.join(__dirname, 'progress.js');
  const r = spawnSync(process.execPath, [script, '--root', path.resolve(root || '.'), ...who, 'suite-run', 'testing', detail], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error((r.stderr || String(r.error || 'progress.js failed')).trim());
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

module.exports = { suiteLine, readSuiteRuns, latestPerSuite };

if (require.main === module) main();
