// approve.js — the approval step of a plan gate, done by a script (D16.3, D16.5). Private to
// the implement skill's bin/: feature-state.js owns the `approve` command and its arguments, and run-report.js
// imports only PLAN_GATE_MARKER.
//
// cmdApprove(deps, root, opts): deps = { readState, writeState, clean, out, fail } are feature-state.js's own
// state reader and writer and its output helpers (passed in so the two files do not require each other).
// What the command does, and its exit codes, are written in the header of feature-state.js.
//
// opts['tracker-dir'] (--tracker-dir) is for tests only: it points the card move at a stub adapter. A real run
// never passes it, and the adapter is always <root>/.claude/trackers/active/set-status.sh.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const questions = require('./questions');
const { rawLines, bare, insertAfter } = require('./added-story');

// Where a scope keeps its files: { isFeature, id, dir, qscope }.
function scopeOf(root, opts) {
  const isFeature = opts.feature !== undefined;
  const id = isFeature ? opts.feature : opts.story;
  const dir = path.join(root, 'tasks', isFeature ? 'features' : 'stories', id);
  return { isFeature, id, dir, qscope: isFeature ? { feature: id } : { story: id } };
}

// The header of an executor-state.md: the text before its first "## " heading.
const headerOf = (text) => text.split(/^## /m)[0];
const headerHas = (text, key, value) => new RegExp(`^${key}: ${value}\\s*$`, 'm').test(headerOf(text));

// { gateShown, approved, state | text } of the scope, or null when it has no state.
function approvalFacts(deps, root, scope) {
  if (scope.isFeature) {
    const state = deps.readState(root, scope.id);
    if (!state) return null;
    return { gateShown: state.header['gate-shown'] === 'yes', approved: state.header['plan-approved'] === 'yes', state };
  }
  const file = path.join(scope.dir, 'executor-state.md');
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  return { gateShown: headerHas(text, 'gate-shown', 'yes'), approved: headerHas(text, 'plan-approved', 'yes'), text };
}

const unansweredLine = (clean, q) => `unanswered: ${q.id} "${clean(q.text)}"`;

// { refusals, list }: the reasons an approval cannot be made now (empty = it can), in the order the plan
// names them, and the questions read to find out (null when there was nothing to read yet).
function approvalRefusals(deps, root, scope, facts, takeRecommended) {
  if (!facts.gateShown) return { refusals: ['gate not shown: show the plan gate first'], list: null };
  const list = questions.readQuestions(root, scope.qscope);
  if (list === null) return { refusals: ['questions.json: not valid JSON'], list };
  const problems = questions.checkFile(list);
  if (problems.length > 0) return { refusals: problems, list };
  // Opening a PR with a suite that did not run is only ever the person's own answer, so a did-not-run
  // question is never taken as recommended.
  const open = questions.unanswered(list).filter((q) => !takeRecommended || q.kind === 'did-not-run');
  const why = takeRecommended ? ' (never taken as recommended: the person answers it)' : '';
  return { refusals: open.map((q) => `${unansweredLine(deps.clean, q)}${why}`), list };
}

function answerLabel(q) {
  const option = (q.options || []).find((o) => o.id === q.answer);
  return typeof q.answer === 'string' ? (option ? option.label : q.answer) : q.answer.custom;
}

// { list, takenIds }: the questions with every unanswered one answered by its recommended option (the others
// are untouched), and the ids of the ones taken that way.
function withRecommended(list) {
  const takenIds = new Set(questions.unanswered(list).map((q) => q.id));
  return { list: list.map((q) => (takenIds.has(q.id) ? { ...q, answer: questions.recommendedOption(q) } : q)), takenIds };
}

function appendText(file, text) {
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const gap = old === '' || old.endsWith('\n') ? '' : '\n';
  questions.writeFileAtomic(file, old + gap + text);
}

// "<question> → <answer>": the only " → " in the line, so run-report.js knows where the answer starts.
const answerText = (deps, q) => [q.text, answerLabel(q)].map((t) => deps.clean(t).replace(/→/g, '->')).join(' → ');

// The plan with the lines at the end of its "## Answers" part: a story may have been appended after it.
function underAnswers(plan, list, line) {
  const eol = plan.includes('\r\n') ? '\r\n' : '\n';
  const all = rawLines(plan);
  const start = all.findIndex((l) => bare(l).trimEnd() === '## Answers');
  const next = all.findIndex((l, i) => i > start && /^## /.test(l));
  let end = next === -1 ? all.length : next;
  const part = all.slice(start, end);
  const added = list.filter((q) => !part.some((l) => l.startsWith(`- ${q.id} `))).map(line);
  if (added.length === 0) return plan;
  while (end > start + 1 && bare(all[end - 1]) === '') end -= 1;
  return insertAfter(all, end - 1, added, eol).join('');
}

function writeAnswersToPlan(deps, scope, list) {
  if (list.length === 0) return;
  const file = path.join(scope.dir, 'plan.md');
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const line = (q) => `- ${q.id} ${answerText(deps, q)}`;
  if (/^## Answers\r?$/m.test(old)) {
    const next = underAnswers(old, list, line);
    if (next !== old) questions.writeFileAtomic(file, next);
    return;
  }
  const lines = list.map(line);
  // appendText adds the newline a file lacks at its end; a blank line sets the section apart from earlier text.
  appendText(file, `${old === '' ? '' : '\n'}## Answers\n\n${lines.join('\n')}\n`);
}

// Starts every answer line `approve` writes to a decisions log; run-report.js matches only lines that start with it.
const PLAN_GATE_MARKER = '[plan-gate] ';

function writeAnswersToDecisions(deps, scope, list, takenIds) {
  const file = path.join(scope.dir, 'decisions-log.md');
  const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  const lines = list.map((q) => `- ${PLAN_GATE_MARKER}${answerText(deps, q)} (${takenIds.has(q.id) ? 'recommended answer taken' : "the person's answer"} at the plan gate)`)
    .filter((l) => !have.includes(l));
  if (lines.length > 0) appendText(file, `${lines.join('\n')}\n`);
}

// A progress line through progress.js (its line format); returns its stdout line, or null when it could not write.
function progressLine(root, fid, event, detail) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'progress.js'), '--root', root, '--feature', fid, '-', event, 'planning', detail], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

// A run-started line is matched by its own event field, which progress.js writes straight after the ids and
// before the quoted detail, so no detail (a tracker error's text, say) can stand in for it.
const RUN_STARTED = /^\[harness\] ts=\S+ (?:feature|story)=\S+(?: story=\S+)? event=run-started phase=/m;
const hasRunStarted = (root, fid) => {
  const file = path.join(root, 'tasks', 'features', fid, 'progress.log');
  return fs.existsSync(file) && RUN_STARTED.test(fs.readFileSync(file, 'utf8'));
};

// Moves the Feature card to in-progress through the active adapter. The script runs as a child process
// with an argument list, never a shell string. A failure is logged and never stops the approval.
function moveFeatureCard(deps, root, fid, trackerDir) {
  const script = path.resolve(trackerDir, 'set-status.sh');
  if (!fs.existsSync(script)) { deps.out('tracker: no adapter, move skipped'); return; }
  const r = spawnSync('bash', [script, fid, 'in-progress'], { cwd: path.resolve(root), encoding: 'utf8' });
  if (r.status === 0) return;
  const first = String(r.stderr || '').split('\n').map((l) => l.trim()).find(Boolean);
  const logged = progressLine(root, fid, 'tracker-error', first || `set-status.sh exited ${r.status === null ? 'abnormally' : r.status}`);
  if (logged === null) deps.out('warn: the tracker move failed and event=tracker-error could not be written to progress.log');
}

function markApproved(deps, root, scope, facts) {
  if (scope.isFeature) {
    // An added story waits no longer (added-story.js).
    const { 'before-add': _before, 'asked-before': _asked, ...rest } = facts.state.header;
    const header = { ...rest, 'plan-approved': 'yes', phase: 'coding' };
    const stories = facts.state.stories.map(({ waiting: _waiting, ...story }) => story);
    deps.writeState(root, scope.id, { header, stories });
    return;
  }
  const file = path.join(scope.dir, 'executor-state.md');
  const text = fs.readFileSync(file, 'utf8');
  const head = headerOf(text);
  const next = /^plan-approved: .*$/m.test(head)
    ? head.replace(/^plan-approved: .*$/m, 'plan-approved: yes')
    : head.replace(/^(gate-shown: .*)$/m, '$1\nplan-approved: yes');
  questions.writeFileAtomic(file, next + text.slice(head.length));
}

// The questions of this gate: an added story's gate leaves out the ones answered before the first add
// ("asked-before", added-story.js), so no earlier answer is written again or called the person's own.
function ofThisGate(facts, list) {
  const earlier = new Set(((facts.state && facts.state.header['asked-before']) || '').split(' '));
  return list.filter((q) => !earlier.has(q.id));
}

// Writes the answers where an approval records them; returns why it cannot be approved, or nothing to say.
function recordAnswers(deps, root, scope, facts, takeRecommended) {
  const { refusals, list: stored } = approvalRefusals(deps, root, scope, facts, takeRecommended);
  if (refusals.length > 0) return refusals;
  const { list, takenIds } = takeRecommended ? withRecommended(stored) : { list: stored, takenIds: new Set() };
  // questions.json goes last: a crash before it leaves the nulls, so a re-run still knows which answers were taken.
  writeAnswersToPlan(deps, scope, ofThisGate(facts, list));
  writeAnswersToDecisions(deps, scope, ofThisGate(facts, list), takenIds);
  if (takenIds.size > 0) questions.writeQuestions(root, scope.qscope, list);
  return [];
}

function cmdApprove(deps, root, opts) {
  const scope = scopeOf(root, opts);
  const facts = approvalFacts(deps, root, scope);
  if (!facts) return deps.fail(1, `no state for ${scope.isFeature ? 'Feature' : 'story'} #${scope.id}; nothing to approve`);
  if (facts.approved) { deps.out(`already approved ${scope.id}`); return 0; }
  const takeRecommended = opts['take-recommended'] === 'true';
  // Under the lock of questions.json, so that no answer or question saved meanwhile is written over. The card
  // move below is left outside it: it talks to the network.
  const refusals = questions.withQuestionsLock(root, scope.qscope, () => recordAnswers(deps, root, scope, facts, takeRecommended));
  if (refusals.length > 0) {
    refusals.forEach(deps.out);
    return 1;
  }
  let started = null;
  // Every first approval moves the card: planning may have written a run-started line already.
  if (scope.isFeature) moveFeatureCard(deps, root, scope.id, opts['tracker-dir'] || path.join(root, '.claude', 'trackers', 'active'));
  if (scope.isFeature && !hasRunStarted(root, scope.id)) {
    started = progressLine(root, scope.id, 'run-started', `${facts.state.stories.length} stories`);
    if (started === null) return deps.fail(1, 'approve: the run-started line could not be written to progress.log; nothing is approved, fix it and run approve again');
  }
  markApproved(deps, root, scope, facts);
  deps.out(`approved ${scope.id}`);
  if (started) deps.out(started);
  return 0;
}

module.exports = { cmdApprove, unansweredLine, PLAN_GATE_MARKER };
