#!/usr/bin/env node
// pr-gate.js — the gate before a Feature's PR (F6 #60). No PR while any criterion is not met or
// partly met, unless it is fixed and green, needs a person (its story stays needs-person), waits for CI,
// or the user chose to defer it and a tracker item for it exists and is linked from the PR body. Evidence
// is recorded by shape only (ARCHITECTURE.md §4): no raw rows, bodies or personal data.
//
// Usage: node pr-gate.js --feature <fid> [--root <home>] [--tracker-dir <dir>]
//
// Reads:
//   tasks/features/<fid>/feature-state.md      which stories are committed, the base and the Feature worktree
//                                              (`worktree.js behind` there: no gate while the Feature branch is
//                                              behind origin, or while `recheck: due` is set)
//   tasks/features/<fid>/plan.md               each committed story's (not yet merged=) criteria, from its "## Story #<sid>" section, as <sid>.<n>
//                                              (a committed story with no section is refused by name)
//   tasks/features/<fid>/test-strategy.md      Feature-level and carried-over criteria, as F.<n> (optional)
//   tasks/features/<fid>/prove-it.md           the "## Gate" list Prove it wrote, one line per criterion:
//       - <ref>: met | partly | not-met | needs-person | waits-for-ci | deferred #<id>  [; broke: red|green|n/a]  [— <note>]
//                                              and, once a row has merged=, the line `after-pr: #<the last merged PR>`
//   tasks/features/<fid>/pr-body.md            must link every deferral's #<id>, and hold the line run-report.js prints
//                                              for every story added to the Feature (a row with added=<test>),
//                                              in no more characters than GitHub takes (pr-size.js)
//   tasks/features/<fid>/red-tests.json        no test broken on main left unsettled; an item it was settled
//                                              as is linked on the test's own line, as run-report.js prints it
//   tasks/features/<fid>/progress.log          the latest Feature-level run of each suite (suite-runs.js): one must
//                                              be recorded, and none may be `failed` or `build failed`, unless
//                                              a failed count is covered by tests of that kind settled as items
//                                              in red-tests.json (counts only; no names are recorded; never for
//                                              a crashed run; see redSuiteProblems). A suite
//                                              that did not run needs its last `did-not-run`
//                                              question in questions.json answered open-pr, with `reason` as
//                                              recorded, its line in pr-body.md as run-report.js prints it, and no
//                                              line about it saying pass, passes or passed. A criterion is not met
//                                              when the suite named for its proof's kind (unit; integration; e2e,
//                                              also for ui-automation) did not run, or when one of that kind
//                                              (`<kind>-<name>`) did not run and neither it nor another of the
//                                              kind passed or failed. Suite names match in any case. A suite left
//                                              to CI (`--ci`) needs its "ci-owed:" line in feature-state.md, a job
//                                              on pull requests that runs it (ci-checks.js covers, in the Feature
//                                              worktree) and its line in pr-body.md as run-report.js prints it.
//                                              Until CI passed it counts as not run, no line about it says pass,
//                                              and `waits-for-ci` is accepted only for a criterion such a suite
//                                              proves
// pr-body.md is also scanned with gitleaks (gitleaks.js), since it holds tools' own error text: a find is
// refused (line and kind, never the value); no gitleaks or a failed scan is said as a
// `not scanned for passwords:` line and does not close the gate.
// A deferral's item is looked up with <tracker-dir>/get-issue.sh (default .claude/trackers/active,
// then trackers/active): it must exist and not be closed.
//
// Output: one line per problem ("refused: ..."), "needs-person: <ref>", "waits-for-ci: <ref>" and "deferred: <ref> → #<id>"
// lines, then "gate: open" (exit 0) or "gate: closed, <n> to fix" (exit 1). Exit 2: usage error.
// Never prints an evidence value it flags, only where it is and what kind.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readState } = require('./feature-state.js');
const { parseCriteria, proofKind, storySections } = require('./proof-check.js');
const { readRecords, openTests } = require('./red-tests.js');
const { links, listsAddedStory, listsRedItem, listsSuiteLine, suiteReportLine } = require('./run-report.js');
const { covers, ciState } = require('./ci-checks.js');
const { readSuiteRuns, latestPerSuite, sameName, PASS_WORD } = require('./suite-runs.js');
const { readQuestions } = require('./questions.js');
const { scanText } = require('./gitleaks.js');
const { BODY_LIMIT, sizeOf } = require('./pr-size.js');

// The kind of suite each kind of proof runs in, for the proofs a machine prerequisite can stop.
const PROOF_SUITES = new Map([['unit', 'unit'], ['integration', 'integration'], ['e2e', 'e2e'], ['ui-automation', 'e2e']]);
// The list, quote, table and emphasis marks a line may open with.
const LINE_MARKS = /^(?:[\s>|*_`#+-]|\d+\.\s)*/;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GATE_LINE = /^-\s+([A-Za-z0-9]+\.\d+):\s+(met|partly|not-met|needs-person|waits-for-ci|deferred)(?:\s+#([A-Za-z0-9._-]+))?\s*(?:;\s*broke:\s*(red|green|n\/a))?\s*(?:[—–-]\s+(.*))?$/i;

// Raw evidence: personal data, or a field written with its value rather than its shape.
const RAW = [
  ['an email address', /[A-Z0-9._%+-]+@[A-Z0-9-]+(\.[A-Z0-9-]+)*\.[A-Z]{2,}/i],
  ['an SSN-shaped number', /\b\d{3}-\d{2}-\d{4}\b/],
  ['a phone number', /(\(\d{3}\)\s?|\b\d{3}[-. ])\d{3}[-. ]\d{4}\b/],
  ['a date of birth', /\b(dob|birth\w*)\b\W{0,20}\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/i],
  ['a field with its value', /"(?!\w*(id|ids|status|code|type|kind|count|total|result|state)")\w+"\s*:\s*"[^"]{2,}"/i],
];

function shape(file) {
  if (!fs.existsSync(file)) return [];
  const found = [];
  fs.readFileSync(file, 'utf8').replace(/\r/g, '').split('\n').forEach((line, i) => {
    const hit = RAW.find(([, re]) => re.test(line));
    if (hit) found.push(`refused: ${path.basename(file)}:${i + 1} holds ${hit[0]}; record its shape only (counts, ids, field names, status codes, pass/fail)`);
  });
  return found;
}

// GitHub refuses a longer PR body, and only after the push.
function tooLong(body) {
  const size = sizeOf(body ?? '');
  return size > BODY_LIMIT ? `pr-body.md is ${size} characters; GitHub takes at most ${BODY_LIMIT} in a PR body: shorten it` : null;
}

// {refused: [...], note}: what gitleaks says about the PR body.
function passwords(file) {
  if (!fs.existsSync(file)) return { refused: [], note: '' };
  const { finds, note } = scanText(file);
  const refused = finds.map((f) => `${path.basename(file)}:${f.line} holds a password or key (gitleaks kind ${f.kind}); take it out`);
  return { refused, note: note && `${note} (${path.basename(file)})` };
}

function readGate(file) {
  const gate = new Map();
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').replace(/\r/g, '').split('\n');
  const start = lines.findIndex((l) => /^##\s+Gate\s*$/i.test(l));
  if (start === -1) return gate;
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    const m = line.match(GATE_LINE);
    if (m && !gate.has(m[1])) gate.set(m[1], { status: m[2].toLowerCase(), item: m[3], broke: m[4] && m[4].toLowerCase(), note: (m[5] || '').trim() });
  }
  return gate;
}

const criterion = (prefix) => (c) => ({ ref: `${prefix}.${c.n}`, text: c.text, proof: proofKind(c.fields.Proof) });

function criteriaOf(file, prefix) {
  if (!fs.existsSync(file)) return [];
  return (parseCriteria(fs.readFileSync(file, 'utf8')) || []).map(criterion(prefix));
}

function itemOpen(trackerDir, id) {
  const r = spawnSync('bash', [path.join(trackerDir, 'get-issue.sh'), id], { encoding: 'utf8' });
  if (r.status !== 0 || !(r.stdout || '').trim()) return 'does not exist';
  const state = (r.stdout.match(/\*\*State:\*\*\s*(\S+)/) || [])[1];
  if (state && /^(closed|done|resolved|completed|removed)$/i.test(state)) return `is ${state.toLowerCase()}`;
  return null;
}

// The kind of a suite, from its name (`<kind>` or `<kind>-<name>`), or null when the name says none.
const kindOf = (suite) => [...new Set(PROOF_SUITES.values())]
  .find((kind) => sameName(suite, kind) || suite.toLowerCase().startsWith(`${kind}-`)) || null;

// What the suites whose latest run is red leave wrong. A failed suite may stay red only when the failed tests of
// all red suites of its kind are no more than the tests of that level broken on main, settled by a person as an
// item and not repaired since. A slow test adds to no failed count, so it is not counted. With no integration
// suite recorded at all, settled integration tests count toward unit, the command that ran them. The run records
// hold counts, not test names, so a count is all there is to compare. A crashed run is never excused.
function redSuiteProblems(runs, records) {
  const red = latestPerSuite(runs).filter((r) => r.result === 'failed' || r.result === 'build-failed');
  const folded = runs.some((r) => kindOf(r.suite) === 'integration') ? [] : ['integration'];
  const levels = (kind) => (kind === 'unit' ? [kind, ...folded] : [kind]);
  const settled = (kind) => records
    .filter((r) => levels(kind).includes(r.level) && r.failure !== 'slow' && r.origin === 'main' && r.item && !r.commit).length;
  const failedOfKind = (kind) => red.filter((r) => r.result === 'failed' && kindOf(r.suite) === kind)
    .reduce((sum, r) => sum + (r.failed ?? Infinity), 0);
  const excused = (r) => r.result === 'failed' && !r.crashed && kindOf(r.suite) !== null
    && failedOfKind(kindOf(r.suite)) <= settled(kindOf(r.suite));
  return red.filter((r) => !excused(r)).map((r) => {
    const what = r.result === 'build-failed' ? 'build failed' : `${r.failed ?? 'some'} failed${r.crashed ? ' and crashed' : ''}`;
    return `suite ${r.suite} is red: its latest run recorded ${what}; sort each red test (red-tests.js), repair it, then run it again and record it (suite-runs.js record)`;
  });
}

// A red test this change did not cause stops the PR until it is repaired, or settled as an item the PR links.
// A red suite stops it too (redSuiteProblems); with records that cannot be read, none is excused.
function redProblems(root, fid, runs, body) {
  let records;
  try { records = readRecords(root, { feature: fid }); } catch (e) { return [e.message, ...redSuiteProblems(runs, [])]; }
  return [
    ...redSuiteProblems(runs, records),
    ...openTests(records).map((r) => `red test ${r.test} is ${r.verdict} on main and neither repaired nor settled`),
    ...records.filter((r) => r.item && !listsRedItem(body, r))
      .map((r) => `red test ${r.test} is settled as #${r.item}, but pr-body.md does not link it on the test's own line, as run-report.js prints it`),
  ];
}

// What the Feature branch leaves wrong: a suite left to CI, a red test or suite, an added story the body does not
// list, commits of the base branch it does not hold, or checks still owed after a merge.
function branchProblems(root, fid, state, runs, body) {
  const base = state.header.base || 'main';
  const worktree = state.header['feature-worktree'];
  const branch = { work: worktree && path.resolve(root, worktree), base };
  return [
    ...ciProblems(latestPerSuite(runs), body, branch),
    ...redProblems(root, fid, runs, body),
    ...state.stories.filter((s) => s.added !== undefined && !s.merged && !listsAddedStory(body, s))
      .map((s) => `story ${s.id} was added to repair ${s.added}, but pr-body.md does not list #${s.id} with that test, as run-report.js prints it`),
    behindProblem(behindOf(root, state.header, base), base),
    state.header.recheck === 'due' && `the checks after merging ${base} have not passed (recheck: due)`,
  ].filter(Boolean);
}

function gate(root, fid, trackerDir) {
  const state = readState(root, fid);
  if (!state) return { lines: [`refused: no feature-state.md for Feature ${fid}`], bad: 1 };
  const dir = path.join(root, 'tasks', 'features', fid);
  const planFile = path.join(dir, 'plan.md');
  const sections = fs.existsSync(planFile) ? storySections(fs.readFileSync(planFile, 'utf8')) : [];
  // A story's criteria come from its section of the Feature plan, and nowhere else: a committed story
  // with no section is refused by name (there is no per-story test-strategy.md to fall back on).
  const lines = [];
  let bad = 0;
  const refuse = (l) => { lines.push(`refused: ${l}`); bad++; };
  const storyCriteria = (s) => {
    const sec = sections.find((x) => x.sid === s.id);
    if (!sec) { refuse(`story ${s.id} is committed but the Feature plan has no "## Story #${s.id}" section`); return []; }
    const list = (parseCriteria(sec.text) || []).map(criterion(s.id));
    if (!list.length) refuse(`no criteria for story ${s.id}`);
    return list;
  };
  const criteria = [
    // A story with merged= went out in an earlier PR and was proven for it.
    ...state.stories.filter((s) => s.status === 'committed' && !s.merged).flatMap(storyCriteria),
    ...criteriaOf(path.join(dir, 'test-strategy.md'), 'F'),
  ];

  const unfinished = state.stories.filter((s) => !['committed', 'skipped'].includes(s.status));
  for (const s of unfinished) refuse(`story ${s.id} is ${s.status || 'pending'}, not committed; no PR while a story is unfinished`);

  const proved = readGate(path.join(dir, 'prove-it.md'));
  if (proved === null) refuse('no prove-it.md: Prove it has not run');
  const oldProof = oldProofProblem(path.join(dir, 'prove-it.md'), state.stories);
  if (oldProof) refuse(oldProof);
  const body = fs.existsSync(path.join(dir, 'pr-body.md')) ? fs.readFileSync(path.join(dir, 'pr-body.md'), 'utf8') : null;

  for (const c of criteria) {
    const g = proved && proved.get(c.ref);
    const name = `${c.ref} ("${c.text.slice(0, 70)}")`;
    if (!g) { if (proved) refuse(`${name} has no line in prove-it.md's Gate list`); continue; }
    const why = g.note ? `: ${g.note}` : '';
    if (g.broke === 'green') { refuse(`${name}: its test stayed green when the line that makes it true was changed; the proof lies`); continue; }
    if (g.status === 'not-met') refuse(`${name} is not met${why}`);
    else if (g.status === 'partly') refuse(`${name} is only partly met${why}`);
    else if (g.status === 'needs-person' || g.status === 'waits-for-ci') lines.push(`${g.status}: ${c.ref}`);
    else if (g.status === 'deferred') {
      if (!g.item || !ID_RE.test(g.item)) { refuse(`${name} is deferred with no tracker item; a deferral is an item, not a note`); continue; }
      const problem = itemOpen(trackerDir, g.item);
      if (problem) refuse(`${name} is deferred to #${g.item}, which ${problem}`);
      else if (!links(body, g.item)) refuse(`${name} is deferred to #${g.item}, but pr-body.md does not link it`);
      else lines.push(`deferred: ${c.ref} → #${g.item}`);
    }
  }

  const questions = readQuestions(root, { feature: fid });
  if (!Array.isArray(questions)) refuse('questions.json: not a JSON array');
  const proofs = criteria.map((c) => ({ ref: c.ref, proof: c.proof, status: proved?.get(c.ref)?.status }));
  const runs = ciState(root, { feature: fid }, readSuiteRuns(root, { feature: fid }));
  for (const problem of testProblems(runs, Array.isArray(questions) ? questions : [], body, proofs)) refuse(problem);
  for (const problem of branchProblems(root, fid, state, runs, body)) refuse(problem);
  if (tooLong(body)) refuse(tooLong(body));

  for (const f of ['prove-it.md', 'pr-body.md']) for (const l of shape(path.join(dir, f))) { lines.push(l); bad++; }
  const secrets = passwords(path.join(dir, 'pr-body.md'));
  secrets.refused.forEach(refuse);
  if (secrets.note) lines.push(secrets.note);
  lines.push(bad ? `gate: closed, ${bad} to fix` : 'gate: open');
  return { lines, bad };
}

// Whether the line is about that suite: it starts with the name, and not as part of a longer one.
const startsWithName = (line, name) => line.startsWith(name) && !/[\w-]/.test(line.charAt(name.length));

// Whether a line of the body about that suite says pass, passes or passed. `others` are the other suites'
// names, so a line about "unit (api)" is not read as one about "unit".
function claimsPass(body, suite, others) {
  const name = suite.toLowerCase();
  const longer = others.map((o) => o.toLowerCase()).filter((o) => o.length > name.length);
  return String(body ?? '').split('\n').some((line) => {
    const text = line.replace(LINE_MARKS, '').toLowerCase();
    return startsWithName(text, name) && !longer.some((o) => startsWithName(text, o)) && PASS_WORD.test(line);
  });
}

// Only the last question about the suite counts, and only for the reason now recorded. Only the open-pr
// option is a yes: a custom answer is not.
function saidYes(run, questions) {
  const last = questions.filter((q) => q && q.kind === 'did-not-run' && sameName(q.suite, run.suite)).pop();
  return Boolean(last) && last.answer === 'open-pr' && last.reason === run.reason;
}

// What one suite that did not run leaves wrong.
function didNotRunProblems(run, questions, body, others) {
  const { suite } = run;
  return [
    !saidYes(run, questions) && `suite ${suite} did not run and its last did-not-run question is not answered open-pr for the recorded reason; get it running, or ask the person`,
    !listsSuiteLine(body, run) && `suite ${suite} did not run, but pr-body.md has no "- ${suite}: did not run: <reason>" line under "## Tests", as run-report.js prints it`,
    claimsPass(body, suite, others) && `pr-body.md says pass on a line about suite ${suite}, which did not run`,
  ].filter(Boolean);
}

// A suite left to CI counts as not run until CI passed.
const outcomeOf = (run) => {
  if (run.result !== 'ci') return run.result;
  return run.ciState === 'passed' ? 'passed' : 'did-not-run';
};

// What one suite left to CI leaves wrong. `branch` is the Feature worktree and the base its PR goes into.
function ciRunProblems(run, body, branch, others) {
  const { suite, check, owedCheck } = run;
  const line = suiteReportLine(run);
  const rest = String(body ?? '').replace(/\r/g, '').split('\n').filter((l) => l.trimEnd() !== line).join('\n');
  return [
    owedCheck !== check && `suite ${suite} was left to CI as "${check}", but feature-state.md has ${owedCheck ? `"ci-owed: ${suite} = ${owedCheck}"` : 'no ci-owed line for it'}`,
    owedCheck && !covers({ ...branch, suite, check: owedCheck }) && `no job on pull requests in the branch's CI files runs suite ${suite} as "${owedCheck}"`,
    !listsSuiteLine(body, run) && `suite ${suite} was left to CI, but pr-body.md has no "${line}" line under "## Tests", as run-report.js prints it`,
    run.ciState !== 'passed' && claimsPass(rest, suite, others) && `pr-body.md says pass on a line about suite ${suite}, which CI has not passed`,
  ].filter(Boolean);
}

function ciProblems(latest, body, branch) {
  const names = latest.map((r) => r.suite);
  return latest.filter((r) => r.result === 'ci').flatMap((r) => ciRunProblems(r, body, branch, names));
}

// The suites of a kind that did not run, when that leaves the kind unproven: the main one (named as the kind)
// did not run, or none of the kind ran. Else [].
function unrunOfKind(latest, kind) {
  const ofKind = latest.filter((r) => sameName(r.suite, kind) || r.suite.toLowerCase().startsWith(`${kind}-`));
  const mainUnrun = ofKind.some((r) => sameName(r.suite, kind) && outcomeOf(r) === 'did-not-run');
  if (!mainUnrun && ofKind.some((r) => ['passed', 'failed'].includes(outcomeOf(r)))) return [];
  return ofKind.filter((r) => outcomeOf(r) === 'did-not-run');
}

// What one criterion's gate word gets wrong about the suites that prove it.
function proofProblem(latest, { ref, proof, status }) {
  if (status !== 'met' && status !== 'waits-for-ci') return null;
  const unrun = PROOF_SUITES.has(proof) ? unrunOfKind(latest, PROOF_SUITES.get(proof)) : [];
  const owedToCi = unrun.length > 0 && unrun.every((r) => r.ciState === 'owed');
  if (status === 'waits-for-ci') {
    return owedToCi ? null : `${ref} is marked waits-for-ci, but the suite that proves it is not one CI still owes (ci-owed)`;
  }
  if (!unrun.length) return null;
  const word = owedToCi ? 'waits-for-ci' : 'needs-person';
  return `${ref} is marked met, but suite ${unrun.map((r) => r.suite).join(', ')} that proves it did not run: it is ${word}`;
}

// What suites that did not run leave wrong. `suites` are the recorded runs, `criteria` are {ref, status, proof}.
function testProblems(suites, questions, body, criteria) {
  const latest = latestPerSuite(suites);
  if (!latest.length) return ['no suite run is recorded for this Feature (suite-runs.js record)'];
  const missed = latest.filter((r) => r.result === 'did-not-run');
  const names = latest.map((r) => r.suite);
  return [
    ...missed.flatMap((r) => didNotRunProblems(r, questions, body, names)),
    ...criteria.map((c) => proofProblem(latest, c)).filter(Boolean),
  ];
}

// A later PR is proven anew: with a merged row, prove-it.md says which merged PR it was written after, so that the
// proof of an earlier PR never passes.
function oldProofProblem(file, stories) {
  const last = Math.max(0, ...stories.map((s) => Number(s.merged) || 0));
  if (!last || !fs.existsSync(file)) return null;
  const marked = fs.readFileSync(file, 'utf8').split('\n').some((l) => l.trim() === `after-pr: #${last}`);
  return marked ? null : `prove-it.md was not written after PR #${last} was merged: prove the criteria of this PR again and write it anew, with the line "after-pr: #${last}"`;
}

// Why the gate is closed, given the result {status, stdout} of `worktree.js behind` (null when it could
// not be run), or null when the branch is known to hold everything on origin's base branch.
function behindProblem(result, base) {
  const n = result && (String(result.stdout).match(/^behind: (\d+)\r?$/m) || [])[1];
  if (n && n !== '0') return `the branch is ${n} behind ${base}`;
  return n === '0' && result.status === 0 ? null : 'cannot tell whether the branch is behind';
}

// `worktree.js behind` fetches, so an old origin/<base> here never counts as up to date.
function behindOf(root, header, base) {
  const { 'feature-worktree': worktree, 'feature-branch': branch } = header;
  const dir = worktree && path.resolve(root, worktree);
  if (!dir || !branch || !fs.existsSync(dir)) return null;
  const args = [path.join(__dirname, 'worktree.js'), 'behind', '--path', dir, '--branch', branch, '--base', base];
  return spawnSync(process.execPath, args, { encoding: 'utf8' });
}

function main() {
  const argv = process.argv.slice(2);
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) { process.stderr.write(`bad argument: ${argv[i]}\n`); process.exit(2); }
    o[argv[i].slice(2)] = argv[i + 1];
  }
  if (!o.feature || !ID_RE.test(o.feature)) { process.stderr.write('usage: pr-gate.js --feature <fid> [--root <home>] [--tracker-dir <dir>]\n'); process.exit(2); }
  const root = path.resolve(o.root || '.');
  const trackerDir = o['tracker-dir'] || [path.join(root, '.claude', 'trackers', 'active'), path.join(root, 'trackers', 'active')].find((d) => fs.existsSync(d)) || path.join(root, 'trackers', 'active');
  const { lines, bad } = gate(root, o.feature, trackerDir);
  process.stdout.write(lines.join('\n') + '\n');
  process.exit(bad ? 1 : 0);
}

if (require.main === module) main();

module.exports = { gate, shape, readGate, behindProblem, testProblems, GATE_LINE };
