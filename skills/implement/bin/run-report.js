#!/usr/bin/env node
// run-report.js — the run report and combined decisions log for a Feature's one PR (F4 #47;
// ARCHITECTURE.md §7). Reads tasks/features/<fid>/feature-state.md and the Feature's one
// tasks/features/<fid>/decisions-log.md (primary); each story's own tasks/stories/<sid>/decisions-log.md
// is a fallback for single-story runs and older Feature runs. Prints Markdown for the PR body: the run table,
// "Your answers at the plan gate" (the lines approve.js marked), "Your answers during the run" (the lines starting
// "[pause-<n>] ") and "Decisions made on your behalf" (every other line).
//
// Usage: node run-report.js --feature <fid> [--root <home folder>]
//        node run-report.js --story <id> [--root <home folder>]   only a standalone run's test and red-test sections
//        node run-report.js --story <id> --decisions [--root <home folder>]   only its three log sections
// Both print "## Tests" when a suite run is recorded: the latest result of each suite (suite-runs.js), a suite
// that did not run with its reason, then one line per test skipped because of this machine, and one per suite
// with skips whose names were not reported. A suite left to CI reads "not run here, CI runs it: <check>" while
// a ci-owed line names that check, and "passed in CI: <check>" once the last CI result says so (ci-checks.js).
// Both list the red tests this change did not cause
// (red-tests.json), when there are any.
//
// In a later PR the rows with merged=<PR#> are not in the table; "## Merged before" names them and their PRs,
// and their own "#<sid>:" decision lines, shown in those PRs, are left out.
//
// Per story it shows time taken (started → finished), attempts, findings, and the measured agent
// count, tokens and agents per model the orchestrator recorded from each agent's result (agents=,
// tokens=, models=sonnet:7,opus:2). A story with no measurement shows "not measured" rather than a
// guess. Decisions and the person's answers come from the Feature's own decisions-log.md, then any per-story logs.
// A Feature's report too long for a PR body has those lines, and nothing else, shortened (pr-size.js).

const fs = require('node:fs');
const path = require('node:path');
const { readState } = require('./feature-state.js');
const { PLAN_GATE_MARKER } = require('./approve.js');
const { validId } = require('./questions.js');
const { readRecords } = require('./red-tests.js');
const { ciState } = require('./ci-checks.js');
const { readSuiteRuns, latestPerSuite, skippedBySuite } = require('./suite-runs.js');
const { fitReport } = require('./pr-size.js');

function duration(start, end) {
  const ms = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const s = Math.round(ms / 1000);
  return s;
}

function fmtDuration(s) {
  if (s === null) return 'not measured';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m ${s % 60}s` : `${m}m ${s % 60}s`;
}

const num = (v) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const fmtNum = (n) => n.toLocaleString('en-US');

// The "- " lines of a decisions log, without the dash; [] when the file does not exist.
function logLines(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').replace(/\r/g, '').split('\n')) {
    const m = line.match(/^\s*-\s+(.*\S)/);
    if (m) out.push(m[1]);
  }
  return out;
}

// The sections pr-gate.js reads back from the PR body. Each line, or its start and the part the gate looks
// for, is built here, once, for both.
const TESTS_HEADING = '## Tests';
const RED_HEADING = '## Red tests this change did not cause';
const ADDED_HEADING = '## Stories added to this Feature';
// A decisions-log line that is the person's answer to a `pause-<n>` question.
const PAUSE_ANSWER = /^\[pause-\d+\] /;
const redStart = (r) => `- ${r.test}: `;
const addedStart = (s) => `- #${s.id} `;
const repairsPart = (s) => `: repairs ${s.added};`;

// The line of a suite left to CI, by its ciState.
const CI_LINES = {
  passed: (run) => `- ${run.suite}: passed in CI: ${run.check}`,
  owed: (run) => `- ${run.suite}: not run here, CI runs it: ${run.check}`,
  unowed: (run) => `- ${run.suite}: not run here, and no ci-owed line names its check`,
};

// One suite's result. A suite that did not run has its reason and no other word.
function suiteReportLine(run) {
  if (run.result === 'ci') return CI_LINES[run.ciState](run);
  if (run.result === 'did-not-run') return `- ${run.suite}: did not run: ${run.reason}`;
  return `- ${run.suite}: ${outcomeText(run)} (${run.seconds}s)`;
}

// What a suite that ran came to. A run of no tests is never shown as three zeros.
function outcomeText(run) {
  if (run.result === 'no-tests') return run.skipped ? `no tests, ${run.skipped} skipped` : 'no tests';
  if (run.passed === undefined) return run.result.replace(/-/g, ' ');
  return `${run.passed} passed, ${run.failed} failed, ${run.skipped} skipped${run.crashed ? ', then crashed' : ''}`;
}

// One line per suite with more skips than names on file. `bySuite` is suite → its named lines.
function unnamedSkipLines(runs, bySuite) {
  const named = new Map([...bySuite].map(([suite, list]) => [suite.toLowerCase(), list.length]));
  return runs.map((r) => ({ suite: r.suite, count: (r.skipped || 0) - (named.get(r.suite.toLowerCase()) || 0) }))
    .filter(({ count }) => count > 0)
    .map(({ suite, count }) => `- ${count} ${count === 1 ? 'test' : 'tests'} skipped in ${suite}, names not reported`);
}

// The latest result of each suite and the tests skipped because of this machine; [] when there are none.
function testLines(root, scope) {
  const runs = ciState(root, scope, latestPerSuite(readSuiteRuns(root, scope)));
  const skippedHere = skippedBySuite(root, scope);
  const rows = [
    ...runs.map(suiteReportLine),
    ...[...skippedHere.values()].flat().map((l) => `- did not run: ${l}`),
    ...unnamedSkipLines(runs, skippedHere),
  ];
  return rows.length ? [TESTS_HEADING, '', ...rows] : [];
}

// The tests judged as broken on main, not by this change: verdict, evidence, and how each was settled.
// [] when there are none.
function redTestLines(records) {
  const rows = records.filter((r) => r.origin === 'main').map((r) => {
    const evidence = [`alone ${r.alone}`, r.longer && `longer limit ${r.longer}`, `main ${r.main}`].filter(Boolean).join(', ');
    const done = [r.commit && `commit ${r.commit}`, r.item && `#${r.item}`].filter(Boolean).join(', ') || 'not settled';
    return `${redStart(r)}${r.verdict}; ${evidence}; ${done}`;
  });
  return rows.length ? [RED_HEADING, '', ...rows] : [];
}

// The stories added to the Feature to repair a test it did not break (`feature-state.js add-story`).
// [] when there are none.
function addedStoryLines(stories) {
  const rows = stories.filter((s) => s.added !== undefined && !s.merged)
    .map((s) => `${addedStart(s)}${s.title || ''}${repairsPart(s)} points ${s.points || 'not recorded'}; commit ${s.commit || 'none'}`);
  return rows.length ? [ADDED_HEADING, '', ...rows] : [];
}

// The stories that went out in earlier PRs of the Feature; [] for a first PR.
function mergedBeforeLines(stories) {
  const merged = stories.filter((s) => s.merged);
  if (!merged.length) return [];
  const prs = [...new Set(merged.map((s) => s.merged))];
  return [
    '## Merged before', '', `Earlier ${prs.length === 1 ? 'PR' : 'PRs'} of this Feature: ${prs.map((n) => `#${n}`).join(', ')}.`, '',
    ...merged.map((s) => `- #${s.id} ${s.title || ''} (PR #${s.merged})`),
  ];
}

// Whether a line under that heading of the body, before the next heading, starts so and passes `holds`.
function hasLine(body, heading, start, holds) {
  const lines = String(body ?? '').replace(/\r/g, '').split('\n');
  const at = lines.findIndex((l) => l.trimEnd() === heading);
  if (at === -1) return false;
  for (const line of lines.slice(at + 1)) {
    if (/^#{1,2}\s/.test(line)) return false;
    if (line.startsWith(start) && holds(line)) return true;
  }
  return false;
}

// The line a suite that did not run has, exactly as printed.
const listsSuiteLine = (body, run) => {
  const line = suiteReportLine(run);
  return hasLine(body, TESTS_HEADING, line, (l) => l.trimEnd() === line);
};
// The added story's own line, with the test it repairs.
const listsAddedStory = (body, s) => hasLine(body, ADDED_HEADING, addedStart(s), (l) => l.includes(repairsPart(s)));
// Whether a text links the tracker item, as "#<id>".
const links = (text, item) => text !== null && new RegExp(`#${String(item).replace(/\./g, '\\.')}\\b`).test(text);
// The red test's own line, with the item it was settled as.
const listsRedItem = (body, r) => hasLine(body, RED_HEADING, redStart(r), (l) => links(l, r.item));

// The person's answers and the run's decisions, after the lines before them. `note` says the log lines were
// shortened; `leftOut` counts the decisions that did not fit at all.
function withLog(before, { answers, pauses, decisions }, note, leftOut) {
  const lines = [...before];
  if (note) lines.push('', note);
  if (answers.length) lines.push('', '## Your answers at the plan gate', '', ...answers);
  if (pauses.length) lines.push('', '## Your answers during the run', '', ...pauses);
  lines.push('', '## Decisions made on your behalf', '');
  if (leftOut) lines.push(...decisions, '', `${leftOut} ${leftOut === 1 ? 'decision' : 'decisions'} more, from the end, left out here.`);
  else lines.push(...(decisions.length ? decisions : ['None.']));
  // A standalone story has nothing before its log, so no blank line starts it.
  return lines.join('\n').replace(/^\n+/, '') + '\n';
}

// The log lines in their three lists. The person's own answers have their own sections: the lines
// `approve` wrote at the plan gate, and the "[pause-<n>] " lines for the questions answered during the run.
function emptyLog() {
  return { answers: [], pauses: [], decisions: [] };
}
function addLine(log, text, line) {
  if (text.startsWith(PLAN_GATE_MARKER)) log.answers.push(line);
  else (PAUSE_ANSWER.test(text) ? log.pauses : log.decisions).push(line);
}

const printLog = (before, log, files) =>
  process.stdout.write(fitReport(log, (shorter, note, leftOut) => withLog(before, shorter, note, leftOut), files));

// A standalone story's decisions, for its PR body.
function storyDecisions(root, sid) {
  const file = `tasks/stories/${sid}/decisions-log.md`;
  const log = emptyLog();
  for (const text of logLines(path.join(root, file))) addLine(log, text, `- ${text}`);
  printLog([], log, [file]);
}

function report() {
  const argv = process.argv.slice(2);
  const opt = (k) => { const i = argv.indexOf(k); return i === -1 ? undefined : argv[i + 1]; };
  const fid = opt('--feature');
  const sid = opt('--story');
  const root = opt('--root') || process.cwd();
  const id = fid ?? sid;
  if (!validId(id) || (fid !== undefined && sid !== undefined)) { process.stderr.write('usage: run-report.js (--feature <fid> | --story <id> [--decisions]) [--root <dir>]\n'); process.exit(2); }
  if (sid !== undefined && argv.includes('--decisions')) { storyDecisions(root, sid); return; }
  if (sid !== undefined) {
    const sections = [testLines(root, { story: sid }), redTestLines(readRecords(root, { story: sid }))].filter((s) => s.length);
    if (sections.length) process.stdout.write(sections.map((s) => s.join('\n')).join('\n\n') + '\n');
    return;
  }
  const state = readState(root, fid);
  if (!state) { process.stderr.write(`no feature-state.md for Feature #${fid}\n`); process.exit(1); }

  const lines = ['## Run report', '', '| Story | Status | Time | Attempts | Findings | Agents | Tokens | By model |', '|---|---|---|---|---|---|---|---|'];
  const total = { time: 0, attempts: 0, findings: 0, agents: 0, tokens: 0, noAgents: 0, noTokens: 0 };
  const totalModels = new Map();
  const stories = state.stories.filter((s) => !s.merged);
  for (const s of stories) {
    // models=sonnet:7,opus:2 -> "sonnet 7, opus 2"
    const models = (s.models || '').split(',').map((p) => p.split(':')).filter(([name, n]) => name && Number.isFinite(Number(n)) && n !== '');
    for (const [name, n] of models) totalModels.set(name, (totalModels.get(name) || 0) + Number(n));
    const byModel = models.length ? models.map(([name, n]) => `${name} ${Number(n)}`).join(', ') : 'not measured';
    const t = duration(s.started, s.finished);
    const agents = num(s.agents);
    const tokens = num(s.tokens);
    if (t !== null) total.time += t;
    total.attempts += num(s.attempts) || 0;
    total.findings += num(s.findings) || 0;
    if (agents === null) total.noAgents++; else total.agents += agents;
    if (tokens === null) total.noTokens++; else total.tokens += tokens;
    lines.push(`| #${s.id} ${s.title || ''} | ${s.status} | ${fmtDuration(t)} | ${num(s.attempts) ?? 0} | ${num(s.findings) ?? 0} | ${agents === null ? 'not measured' : fmtNum(agents)} | ${tokens === null ? 'not measured' : fmtNum(tokens)} | ${byModel} |`);
  }
  const totalByModel = totalModels.size ? [...totalModels].map(([name, n]) => `${name} ${n}`).join(', ') : 'not measured';
  const missing = (n) => (n ? ` (${n} ${n === 1 ? 'story' : 'stories'} not measured)` : '');
  lines.push(`| **Total** | | ${fmtDuration(total.time)} | ${total.attempts} | ${total.findings} | ${fmtNum(total.agents)}${missing(total.noAgents)} | ${fmtNum(total.tokens)}${missing(total.noTokens)} | ${totalByModel} |`);

  const tests = testLines(root, { feature: fid });
  if (tests.length) lines.push('', ...tests);

  for (const section of [addedStoryLines(stories), mergedBeforeLines(state.stories)]) {
    if (section.length) lines.push('', ...section);
  }

  const log = emptyLog();
  const featureLog = `tasks/features/${fid}/decisions-log.md`;
  const files = [featureLog];
  // The Feature's own log first (since F72 the main session builds every story and writes here, each
  // line already prefixed "#<sid>:" when it is a story's), shown as written.
  const earlier = state.stories.filter((s) => s.merged).map((s) => `#${s.id}:`);
  const own = logLines(path.join(root, featureLog)).filter((text) => !earlier.some((tag) => text.startsWith(tag)));
  for (const text of own) addLine(log, text, `- ${text}`);
  // Then any per-story logs (older runs, and /implement's single-story runs).
  for (const s of stories) {
    const storyLog = `tasks/stories/${s.id}/decisions-log.md`;
    const logged = logLines(path.join(root, storyLog));
    if (logged.length) files.push(storyLog);
    for (const text of logged) {
      const line = text.startsWith(`#${s.id}:`) ? `- ${text}` : `- #${s.id}: ${text}`;
      addLine(log, text, line);
    }
  }
  const red = redTestLines(readRecords(root, { feature: fid }));
  if (red.length) lines.push('', ...red);
  printLog(lines, log, files);
}

// A file that cannot be read is told in one line, not as a stack trace.
function main() {
  try {
    report();
  } catch (e) {
    process.stderr.write(`run-report.js: ${e.message}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { links, listsAddedStory, listsRedItem, listsSuiteLine, suiteReportLine };
