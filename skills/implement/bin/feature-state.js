#!/usr/bin/env node
// feature-state.js — a Feature's story graph and its state file (F4 #43, #45, #46).
//
// The state lives in <root>/tasks/features/<fid>/feature-state.md (ARCHITECTURE.md §4): plain
// "key: value" header lines, then one line per story, "story <sid>: key=value key=value ...".
// Only the orchestrator writes it. It is the source of truth for --resume.
//
// Usage (every command takes --root <home folder>, default the current directory):
//   init   --feature <fid> --title <t> --stories <stories.json> [--repo-name <n>] [--base <branch>]
//          stories.json: [{"id","title","state","blockers":[ids of stories in this Feature]}]
//          Orders the stories by dependency, rejects a cycle or a blocker outside the Feature, and
//          writes the state. Closed stories are "skipped". Prints the order. Refuses to overwrite.
//   set    --feature <fid> [--story <sid>] key=value ...     update a story, or the header (refuses plan-approved=yes: use approve)
//          A story whose saved step= changes gets one `step` line in progress.log, naming the step that finished,
//          unless it had no step before, or `done`.
//   next   --feature <fid>   the stories are built one after another (F72 #78): prints
//          "running <sid>" while one runs; otherwise "story <sid>" for the first pending story whose
//          blockers are all committed or skipped; or "done" (every story committed or skipped), or
//          "held: ..." (stuck, nothing left to start).
//          The header key ci-owed ("<suite> = <check name>") has one line per suite: setting one keeps the others.
//          A story's keys: status (pending running committed stuck held skipped), step, base (the
//          commit it started from), commit, tests (<passed>/<total>, total at least 1), models (sonnet:<n>,opus:<n>,...), agents, tokens.
//   sequence --feature <fid>   reads the Feature's progress.log: prints "ok", or "overlap:
//          story-started #<b> while #<a> in flight" (exit 1) when a story started before the one
//          in flight was committed or stuck
//   hung   --feature <fid> [--now <iso>]   the one running story, when its phase.md is 30+ minutes old:
//          "relaunch <sid>: ..." the first time, then "ask <sid>: ..." (never stuck by itself: on
//          --resume nothing is running, so an old phase.md only says the session stopped).
//          Run on --resume only; setting a story's step to a new value clears its hang count.
//   resume --feature <fid> [--feature-worktree <p>]   prints what --resume does with each story. A
//          commit on the Feature branch with the line "Story: #<sid>" means "skip <sid>: committed <sha>"
//          (and the state is brought up to date); a running one with no commit is "restart <sid>: from
//          step <step>"; a committed one whose commit is gone is "redo <sid>: ..."; a committed one with no
//          `story-committed` line gets it now (at its finished= time) and "logged <sid>: ..."; then next or
//          done. When plan-approved is still no in phase planning and gate-shown is yes, a first line:
//          "answer-first: <n> unanswered; ..." and one "unanswered: <qid> "<text>"" line per open question
//          (nothing is approved); a questions.json that is not valid prints "answer-first: questions.json is not
//          valid; fix it first" and its problems instead; with every question answered or no questions file,
//          "approve: ..." naming `feature-state.js approve --feature <fid> --root <root>` (the resume is the plan approval);
//          "show-gate: ..." instead when gate-shown is absent or no. A "ci-owed: <suite> = <check>" line for each
//          suite CI still owes (ci-checks.js)
//   resume --story <id>   the ci-owed lines of a standalone run's executor-state.md, the same way
//   approve (--feature <fid> | --story <id>) [--take-recommended] [--tracker-dir <dir>]   (--tracker-dir is for tests only: it points the card move at a stub adapter)
//          the approval step of a plan gate (D16.3, D16.5). Refuses (exit 1, nothing written) with no state,
//          a gate not shown, an invalid questions.json, or an unanswered question; --take-recommended (only when
//          the person said to take every recommended answer) first fills each unanswered question with its
//          recommended option, except a `did-not-run` question, which it refuses while unanswered.
//          Then, each step skipped when already done: the answers into plan.md ("## Answers",
//          none when there are no questions) and decisions-log.md, then questions.json (taken answers only; last, so
//          a crash leaves the nulls). A Feature only, on every first approval: the card to in-progress
//          (<tracker-dir>/set-status.sh run in <root>, default <root>/.claude/trackers/active; a failure is logged as
//          event=tracker-error, "warn:" when that cannot be written, and never stops the approval) and, unless one
//          exists already, the run-started line (cannot be written: exit 1, nothing approved, approve can run again).
//          Last: plan-approved=yes phase=coding (a Feature) or the header line
//          "plan-approved: yes" of the story's executor-state.md. Prints "approved <id>"; "already approved <id>"
//          (exit 0, nothing written) the second time. questions.json is never deleted.
//   stuck  --feature <fid> --story <sid> --reason <text>
//          marks the story stuck and every story that depends on it, directly or not, held; prints
//          "needs-person: <sid>" (the card to move) and, on its own line, "held: <ids>" when any
//
//   add-story --feature <fid> --story <sid> --plan-file <added-n.md> --repairs <test> [--answered <question id>]
//          adds one story to a running Feature, to repair a test this run did not break: appends the section
//          of --plan-file to plan.md (no other byte changes), adds it to stories.json and puts its row
//          (added=<test> points=<n>) before the first story not yet started. Refused (exit 1, nothing
//          written) when the plan is not approved, the id is already there, the section has another id or is
//          not one story section, red-tests.json has no broken-on-main record of the test, or it would be a
//          second added story or one over 3 points and --answered names no question that names the test in
//          backticks and was answered one-story or stories-here.
//          When panel-head is saved, phase=reviewing is written with the row. A half-done add is finished by
//          running it again.
//
//   claim  --feature <fid> --session <id> [--take-over] [--now <iso>]   one session builds a Feature at a
//          time (ADR-0006). Reads and writes tasks/features/<fid>/claim.md ("session:", "claimed:").
//          Prints "free" (and writes the claim) when there is no claim, it is this session's, or the
//          Feature's last activity is 30+ minutes old (the newest of the last progress.log line, the
//          Feature's phase.md, the running story's phase.md and the mtime of tasks/features/<fid>/heartbeat,
//          which test-lock.js --heartbeat keeps fresh while a session waits for the test lock or runs a
//          long command, and ci-checks.js wait while it follows CI); otherwise "busy <fid>: session <s>, last activity <n>m ago (<event>)", exit 1,
//          nothing written. A claim taken from another session that was idle prints first
//          "took over <fid> from session <s>, idle <n>m". --take-over writes the claim regardless.
//          A new claim is created exclusively (flag wx); a changed one is written to a temp file and
//          renamed, then read back: two sessions racing give one "free" and one "busy".
//          An empty --session, or one still reading ${CLAUDE_SESSION_ID}, is refused (exit 2).
//   live   --feature <fid> [--now <iso>]   is another session working on it now? Same activity reading as
//          claim (including the claim's own time): "live <fid>: idle <n>m" (exit 0) when under 30 minutes,
//          else "idle <fid>: <n>m" (exit 1). Nothing is written.
//   together --feature <a> --with <b>   reads both progress.log files: "ok" when a story-started of one
//          Feature falls between the other's first story-started and its last story-committed (a story
//          still in flight runs to the latest event of either log), else "apart: ..." (exit 1)
//
// Exit codes: 0 ok, 1 refused (cycle, bad value, no state, an approval that cannot be made), 2 usage error.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const questions = require('./questions');
const approve = require('./approve');
const progress = require('./progress');
const addedStory = require('./added-story');
const { readRecords } = require('./red-tests');
const { parseOwed, stillOwed } = require('./ci-checks');
const { validCheck } = require('./suite-runs');

const HANG_MINUTES = 30;      // rules/phase-markers.md freshness

const STATUSES = ['pending', 'running', 'committed', 'stuck', 'held', 'skipped'];
// The base reaches git as an argument (`<base>..HEAD`), so it must look like a branch or a sha, never an option.
const BASE_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const CLOSED = /^(closed|done|removed|resolved|completed)$/i;
const SOFT_LIMIT = 8;

function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'work';
}

// One line per value, always: a value can never start a new line of the file. On a story line a value
// also cannot hold "=", so it cannot add a field of its own ("title=Orders status=committed").
function clean(value, onStoryLine = false) {
  // eslint-disable-next-line no-control-regex
  const v = String(value).replace(/[\r\n]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '').trim();
  return onStoryLine ? v.replace(/=/g, '-') : v;
}

function stateFile(root, fid) { return path.join(root, 'tasks', 'features', fid, 'feature-state.md'); }

/** @returns {{header: Record<string,string>, stories: Record<string,string>[]} | null} */
function readState(root, fid) {
  const file = stateFile(root, fid);
  return fs.existsSync(file) ? parseState(fs.readFileSync(file, 'utf8')) : null;
}

function parseState(text) {
  const header = {};
  const stories = [];
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const s = line.match(/^story ([^:\s]+): (.*)$/);
    if (s) {
      if (!questions.validId(s[1])) {   // a story id reaches paths and git: drop a bad row, and say so
        process.stderr.write(`warn: dropped story row "${clean(s[1])}": bad id\n`);
        continue;
      }
      const story = { id: s[1] };
      // Values may contain spaces (a title, a reason): a value runs until the next " key=".
      for (const m of s[2].matchAll(/([a-z-]+)=(.*?)(?= [a-z-]+=|$)/g)) if (!(m[1] in story)) story[m[1]] = m[2];
      stories.push(story);
      continue;
    }
    const h = line.match(/^([a-z-]+): (.*)$/);
    // ci-owed is the one key with a line per value.
    if (h && h[1] === 'ci-owed') header[h[1]] = [...(header[h[1]] || []), h[2]];
    else if (h && !(h[1] in header)) header[h[1]] = h[2];
  }
  return { header, stories };
}

const STORY_KEYS = ['status', 'step', 'title', 'blockers', 'base', 'commit', 'attempts',
  'started', 'finished', 'findings', 'tests', 'agents', 'tokens', 'models', 'reason'];

function writeState(root, fid, state) {
  const file = stateFile(root, fid);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const header = { ...state.header, updated: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') };
  const lines = [`# Feature state — ${fid}`, ''];
  for (const [k, v] of Object.entries(header)) for (const one of [v].flat()) lines.push(`${k}: ${clean(one)}`);
  lines.push('', '## Stories', '');
  for (const s of state.stories) {
    const keys = [...STORY_KEYS.filter((k) => k in s), ...Object.keys(s).filter((k) => k !== 'id' && !STORY_KEYS.includes(k))];
    lines.push(`story ${s.id}: ${keys.map((k) => `${k}=${clean(s[k], true)}`).join(' ')}`);
  }
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

const blockersOf = (s) => (s.blockers ? s.blockers.split(',').filter(Boolean) : []);

/** Dependency order; ties keep the given (creation) order. Returns {order} or {cycle}. */
function order(stories) {
  const byId = new Map(stories.map((s) => [s.id, s]));
  const done = new Set();
  const visiting = [];
  const out = [];
  function visit(s) {
    if (done.has(s.id)) return null;
    const at = visiting.indexOf(s.id);
    if (at !== -1) return [...visiting.slice(at), s.id];
    visiting.push(s.id);
    for (const b of s.blockers) {
      const cycle = visit(byId.get(b));
      if (cycle) return cycle;
    }
    visiting.pop();
    done.add(s.id);
    out.push(s);
    return null;
  }
  for (const s of stories) {
    const cycle = visit(s);
    if (cycle) return { cycle };
  }
  return { order: out };
}

function cmdInit(root, opts) {
  const fid = opts.feature;
  if (fs.existsSync(stateFile(root, fid))) {
    return fail(1, `feature-state.md for #${fid} already exists; carry on with /implement --resume ${fid}`);
  }
  let input;
  try { input = JSON.parse(fs.readFileSync(opts.stories, 'utf8')); } catch (e) { return fail(2, `cannot read ${opts.stories}: ${e.message}`); }
  const stories = input.map((s) => ({ id: String(s.id), title: clean(s.title || ''), state: String(s.state || ''), blockers: (s.blockers || []).map(String) }));
  for (const s of stories) if (!questions.validId(s.id)) return fail(1, `bad story id: ${JSON.stringify(s.id)}`);
  const ids = new Set(stories.map((s) => s.id));
  for (const s of stories) {
    for (const b of s.blockers) {
      if (!ids.has(b)) return fail(1, `#${s.id} is blocked by #${b}, which is not a story of this Feature: check that blocker is closed, then leave it out of the story graph`);
    }
  }
  const result = order(stories);
  if (result.cycle) return fail(1, `dependency cycle: ${result.cycle.map((id) => `#${id}`).join(' → ')}. Nothing was written. Break the cycle in the tracker and run again.`);

  if (opts.base && !BASE_RE.test(opts.base)) return fail(2, `bad branch name for --base: ${opts.base}`);

  const repoName = opts['repo-name'] || path.basename(path.resolve(root));
  const parent = path.dirname(path.resolve(root));
  const header = {
    feature: fid,
    title: opts.title || '',
    'run-mode': opts['run-mode'] || 'interactive',
    'plan-approved': 'no',
    base: opts.base || 'main',
    'feature-branch': `feature/${fid}-${slug(opts.title || fid)}`,
    'feature-worktree': path.join(parent, `${repoName}-f${fid}`),
    phase: 'planning',
  };
  const rows = result.order.map((s) => ({
    id: s.id,
    status: CLOSED.test(s.state) ? 'skipped' : 'pending',
    title: s.title,
    blockers: s.blockers.join(','),
    attempts: '0',
  }));
  writeState(root, fid, { header, stories: rows });

  rows.forEach((s, i) => {
    const after = blockersOf(s).length ? ` (after ${blockersOf(s).map((b) => `#${b}`).join(', ')})` : '';
    const skipped = s.status === 'skipped' ? ' (already closed, skipped)' : '';
    out(`${i + 1}. #${s.id} ${s.title}${after}${skipped}`);
  });
  if (rows.length > SOFT_LIMIT) out(`warning: ${rows.length} stories; above ${SOFT_LIMIT}, consider splitting into two Features, each with its own Demo`);
  return 0;
}

function load(root, fid) {
  const state = readState(root, fid);
  if (!state) fail(1, `no saved state for Feature #${fid} (tasks/features/${fid}/feature-state.md); nothing to resume, and a fresh run is never started from here`);
  // A hand-edited or forged state file must never put an option in front of git.
  if (state.header.base !== undefined && !BASE_RE.test(state.header.base)) fail(1, `bad branch name for base: ${state.header.base} (in feature-state.md); fix the file`);
  return state;
}

// The phase each step runs in; a step not named here (done, or one an older run saved) reads as coding.
const STEP_PHASES = { red: 'testing', green: 'testing', review: 'reviewing', commit: 'shipping' };

// One progress line of a story, written by this process (progress.js owns the format), so that whoever ends the run
// cannot come between the state and its line. The state is saved by then: a log that cannot be written is said and
// does not fail the command. Returns whether it was written.
function logLine(root, fid, sid, line) {
  try {
    out(progress.writeLine({ root, feature: fid, id: sid, ...line }));
    return true;
  } catch (error) {
    process.stderr.write(`warn: the ${line.event} line of #${sid} was not logged: ${clean(error.message)}\n`);
    return false;
  }
}

const logStep = (root, fid, sid, step) =>
  logLine(root, fid, sid, { event: 'step', phase: STEP_PHASES[step] || 'coding', detail: `step ${step} finished` });

const LOG_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?Z$/;

// A run that was ended between saving a story's commit and logging it left no `story-committed` line, and `sequence`
// would call the next story an overlap. Writes the line for each committed story that has none since it started.
function logMissingCommits(root, fid, stories) {
  const file = path.join(root, 'tasks', 'features', fid, 'progress.log');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r/g, '').split('\n') : [];
  const last = new Map(); // story id -> the later of its started and committed events
  for (const line of lines) {
    const found = line.match(/ story=(\S+) event=(story-started|story-committed) /);
    if (found) last.set(found[1], found[2]);
  }
  for (const s of stories.filter((x) => x.status === 'committed' && last.get(x.id) !== 'story-committed')) {
    const finished = (s.finished || '').match(LOG_TIME);
    const line = { event: 'story-committed', phase: 'shipping', detail: `committed ${(s.commit || '').slice(0, 7)}`, ...(finished ? { ts: `${finished[1]}Z` } : {}) };
    if (logLine(root, fid, s.id, line)) out(`logged ${s.id}: story-committed was missing; move its card to done`);
  }
}

function cmdSet(root, opts, pairs) {
  const state = load(root, opts.feature);
  let target = state.header;
  if (opts.story) {
    target = state.stories.find((s) => s.id === opts.story);
    if (!target) return fail(1, `no story #${opts.story} in Feature #${opts.feature}`);
  }
  const before = opts.story ? target.step : undefined;
  for (const pair of pairs) {
    const m = pair.match(/^([a-z-]+)=([\s\S]*)$/);
    if (!m) return fail(2, `expected key=value, got ${JSON.stringify(pair)}`);
    // The plan is approved only through `approve` (it checks the questions and moves the card); `set` cannot do it.
    if (!opts.story && m[1] === 'plan-approved' && clean(m[2]) === 'yes') return fail(1, 'set cannot write plan-approved=yes: approve the plan with `feature-state.js approve --feature ' + opts.feature + ' --root ' + root + '`');
    if (opts.story && m[1] === 'status' && !STATUSES.includes(m[2])) return fail(1, `unknown status "${m[2]}" (one of ${STATUSES.join(', ')})`);
    const tv = m[1] === 'tests' && m[2].match(/^(\d+)\/(\d+)$/);
    if (m[1] === 'tests' && (!tv || +tv[1] > +tv[2] || +tv[2] < 1)) return fail(1, `bad tests value "${m[2]}": write <passed>/<total>`);
    if (m[1] === 'ci-owed') {
      const owed = parseOwed(m[2]);
      if (opts.story || !owed || !validCheck(owed.check)) return fail(1, `bad ci-owed value "${clean(m[2])}": write "<suite> = <check name>" on the Feature`);
      const others = (target[m[1]] || []).filter((line) => !line.toLowerCase().startsWith(`${owed.suite.toLowerCase()} = `));
      target[m[1]] = [...others, m[2]];
      continue;
    }
    if (m[1] === 'base' && !BASE_RE.test(clean(m[2]))) return fail(1, `bad branch name for base: ${m[2]}`);
    // The hang counter counts relaunches of the same step only: a new step starts it again.
    if (opts.story && m[1] === 'step' && target.step !== clean(m[2])) delete target.hangs;
    target[m[1]] = clean(m[2]);
  }
  writeState(root, opts.feature, state);
  // A story that is done again starts from `done`: no step of it has finished.
  if (before && before !== 'done' && target.step !== before) logStep(root, opts.feature, opts.story, before);
  return 0;
}

// One story at a time (F72 #78): the main session builds each story on the Feature branch, so next
// hands out exactly one, the first pending story in plan order whose blockers are all finished.
function cmdNext(root, opts) {
  const { stories } = load(root, opts.feature);
  const status = new Map(stories.map((s) => [s.id, s.status]));
  const running = stories.find((s) => s.status === 'running');
  if (running) return out(`running ${running.id}`), 0;
  const ready = stories.find((s) => s.status === 'pending' && blockersOf(s).every((b) => ['committed', 'skipped'].includes(status.get(b))));
  if (ready) return out(`story ${ready.id}`), 0;
  if (stories.every((s) => s.status === 'committed' || s.status === 'skipped')) return out('done'), 0;
  const stuck = stories.filter((s) => s.status === 'stuck').map((s) => `#${s.id}`);
  const held = stories.filter((s) => s.status === 'held' || s.status === 'pending').map((s) => `#${s.id}`);
  out(`held: stuck ${stuck.join(' ') || 'none'}; waiting on it ${held.join(' ') || 'none'}`);
  return 0;
}

// The sha of the commit on the Feature branch whose message has the line "Story: #<sid>" (the line
// only, never a longer id or prose), or '' when there is none or the worktree is not usable.
function storyCommit(wt, sid, base) {
  if (!wt || !fs.existsSync(wt)) return '';
  if (!BASE_RE.test(base || 'main') || !questions.validId(sid)) return '';
  // The id is matched as text: a "." in story 1.2 must not match "Story: #1x2".
  const text = String(sid).replace(/[.[\]\\*^$]/g, '\\$&');
  const r = spawnSync('git', ['-C', wt, 'log', '--format=%H', '--grep', `^Story: #${text}$`, '--end-of-options', `${base || 'main'}..HEAD`], { encoding: 'utf8' });
  if (r.status !== 0) return '';
  return (r.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean)[0] || '';
}

// Where a running story stopped: the saved step, else the "step:" line of its executor-state.md
// (a state written before F73 #83 has a "next:" line instead).
function savedStep(root, s) {
  if (s.step) return s.step;
  const file = path.join(root, 'tasks', 'stories', s.id, 'executor-state.md');
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    const m = text.match(/^step:\s*(.+)$/m) || text.match(/^next:\s*(.+)$/m);
    if (m) return m[1].trim();
  }
  return 'tests';
}

// What a resume of a Feature at its gate prints about its questions: the file's problems, or the open questions.
function questionLines(root, fid) {
  const list = questions.readQuestions(root, { feature: fid });
  const problems = list === null ? ['questions.json: not valid JSON'] : questions.checkFile(list);
  if (problems.length > 0) return ['answer-first: questions.json is not valid; fix it first', ...problems];
  const open = questions.unanswered(list);
  if (open.length === 0) return [];
  return [`answer-first: ${open.length} unanswered; answer each one, or say to take every recommended answer, then approve`, ...open.map((q) => approve.unansweredLine(clean, q))];
}

const owedLines = (root, scope) => stillOwed(root, scope).map((o) => `ci-owed: ${o.suite} = ${o.check}`);

// A standalone run's resume-point.js says where it re-enters; this adds what CI still owes it.
function cmdResumeStory(root, id) {
  if (!fs.existsSync(path.join(root, 'tasks', 'stories', id, 'executor-state.md'))) return fail(1, `no saved state for story ${id}`);
  owedLines(root, { story: id }).forEach(out);
  return 0;
}

function cmdResume(root, opts) {
  if (opts.story !== undefined && opts.feature === undefined) return cmdResumeStory(root, opts.story);
  const state = load(root, opts.feature);
  const { header, stories } = state;
  const wt = opts['feature-worktree'] || header['feature-worktree'];
  const git = !!wt && fs.existsSync(wt);
  let changed = false;
  // Without the Feature worktree the branch cannot be read, so a committed story is taken on trust.
  if (!git && stories.some((s) => s.status === 'committed')) {
    out(`warn: no Feature worktree at ${wt || '(none recorded)'}; committed stories are taken from the state file`);
  }
  // A plan gate that stops the run tells the person to answer each question (or say to take every
  // recommended answer) and then approve by running --resume (a skill's `model:` lasts one turn), so a
  // resume of a Feature whose gate was SHOWN and not yet approved IS the approval, once every question is
  // answered. A crash between init and printing the gate leaves nothing the person saw: show it.
  if (header['plan-approved'] === 'no' && header.phase === 'planning') {
    if (header['gate-shown'] === 'yes') {
      const open = questionLines(root, opts.feature);
      if (open.length > 0) open.forEach(out);
      else out('approve: the plan was not approved yet; this resume is the approval. Run feature-state.js approve --feature ' + opts.feature + ' --root ' + root + ' first (it writes plan-approved=yes phase=coding, moves the Feature card to in-progress and logs event=run-started)');
    } else out('show-gate: the plan gate was never shown, so there is nothing to approve. Show the plan gate again (gate-shown=yes once it is printed)');
  }
  for (const s of stories) {
    // The Feature branch's own commits are the truth about a finished story; the state may lag.
    const sha = ['pending', 'running', 'committed'].includes(s.status) ? storyCommit(wt, s.id, header.base) : '';
    if (sha) {
      if (s.status !== 'committed') { s.status = 'committed'; s.commit = sha; changed = true; }
      out(`skip ${s.id}: committed ${sha.slice(0, 7)}`);
      continue;
    }
    switch (s.status) {
      case 'committed':
        if (git) {
          out(`redo ${s.id}: commit ${s.commit ? s.commit.slice(0, 7) : '(none recorded)'} not on ${header['feature-branch'] || 'the Feature branch'}`);
          s.status = 'pending';
          changed = true;
        } else out(`skip ${s.id}: committed`);
        break;
      case 'skipped':
        out(`skip ${s.id}: skipped`);
        break;
      case 'running':
        out(`restart ${s.id}: from step ${savedStep(root, s)}`);
        break;
      case 'stuck':
        out(`stuck ${s.id}: ${s.reason || 'no reason recorded'} (its diff is in tasks/stories/${s.id}/stuck.diff)`);
        break;
      default:
        out(`${s.status} ${s.id}`);
    }
  }
  if (changed) writeState(root, opts.feature, state);
  logMissingCommits(root, opts.feature, stories);
  owedLines(root, { feature: opts.feature }).forEach(out);
  return cmdNext(root, opts);
}

function cmdHung(root, opts) {
  const state = load(root, opts.feature);
  const now = opts.now ? Date.parse(opts.now) : Date.now();
  if (!Number.isFinite(now)) return fail(2, `bad --now: ${opts.now}`);
  for (const s of state.stories.filter((x) => x.status === 'running')) {
    const phaseFile = path.join(root, 'tasks', 'stories', s.id, 'phase.md');
    let updated = s.started;
    if (fs.existsSync(phaseFile)) {
      const m = fs.readFileSync(phaseFile, 'utf8').match(/^updated: (\S+)/m);
      if (m) updated = m[1];
    }
    const minutes = Math.floor((now - Date.parse(updated)) / 60000);
    if (!Number.isFinite(minutes) || minutes < HANG_MINUTES) continue;
    if ((Number(s.hangs) || 0) === 0) {
      s.hangs = '1';
      writeState(root, opts.feature, state);
      out(`relaunch ${s.id}: no progress ${minutes}m (phase.md updated ${updated}); start its builder again once, from its saved step`);
    } else {
      // Run on --resume, with nothing running: a stale phase.md means the session stopped, not
      // that a job hung, so a second stop is a question for the person, never "stuck" by itself.
      out(`ask ${s.id}: step stopped twice with no progress (${minutes}m); ask the person: retry the step, or mark the story stuck`);
    }
  }
  return 0;
}

// Reads the Feature's progress.log: no story may start while another is in flight (started, and
// neither committed nor stuck yet). A restart of the same story after a crash is not an overlap.
function cmdSequence(root, opts) {
  const file = path.join(root, 'tasks', 'features', opts.feature, 'progress.log');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r/g, '') : '';
  let inFlight = null;
  for (const line of text.split('\n')) {
    const event = line.match(/ event=(\S+)/);
    const story = line.match(/ story=(\S+)/);
    if (!event || !story) continue;
    if (event[1] === 'story-started') {
      if (inFlight !== null && inFlight !== story[1]) {
        out(`overlap: story-started #${story[1]} while #${inFlight} in flight`);
        return 1;
      }
      inFlight = story[1];
    } else if ((event[1] === 'story-committed' || event[1] === 'story-stuck') && inFlight === story[1]) {
      inFlight = null;
    }
  }
  out('ok');
  return 0;
}

// The newest sign of life of a Feature: its last progress.log line, its phase.md, the phase.md of the
// story running now, the heartbeat this Feature's session keeps while it waits for the test lock, runs a
// long command or follows CI, and the claim itself. Returns {at (ms), what} or null.
function lastActivity(root, fid, claimedAt) {
  const dir = path.join(root, 'tasks', 'features', fid);
  const found = [];
  const log = path.join(dir, 'progress.log');
  if (fs.existsSync(log)) {
    const lines = fs.readFileSync(log, 'utf8').replace(/\r/g, '').split('\n').filter((l) => / ts=\S+/.test(l));
    const last = lines[lines.length - 1];
    if (last) {
      const ts = Date.parse(last.match(/ ts=(\S+)/)[1]);
      const ev = last.match(/ event=(\S+)/);
      if (Number.isFinite(ts)) found.push({ at: ts, what: ev ? ev[1] : 'progress' });
    }
  }
  const phaseOf = (file, label) => {
    if (!fs.existsSync(file)) return;
    const text = fs.readFileSync(file, 'utf8');
    const u = text.match(/^updated: (\S+)/m);
    const d = text.match(/^detail: (.*)$/m);
    const at = u ? Date.parse(u[1]) : NaN;
    if (Number.isFinite(at)) found.push({ at, what: (d && d[1].trim()) || label });
  };
  phaseOf(path.join(dir, 'phase.md'), 'phase.md');
  const state = readState(root, fid);
  for (const s of state ? state.stories.filter((x) => x.status === 'running') : []) {
    phaseOf(path.join(root, 'tasks', 'stories', s.id, 'phase.md'), `story ${s.id} phase.md`);
  }
  try {
    found.push({ at: fs.statSync(path.join(dir, 'heartbeat')).mtimeMs, what: 'test lock or CI wait' });
  } catch { /* no heartbeat: this session never waited on the test lock or on CI */ }
  const c = Date.parse(claimedAt);
  if (Number.isFinite(c)) found.push({ at: c, what: 'claimed' });
  return found.sort((a, b) => b.at - a.at)[0] || null;
}

// One session builds a Feature at a time (ADR-0006): the claim names the session that does.
// `hooks.afterRead` (tests only) runs once, right after the first read of the claim file.
function cmdClaim(root, opts, hooks = {}) {
  const session = opts.session === undefined ? '' : clean(opts.session);
  if (!session || session.includes('${')) return fail(2, 'no session id: --session is empty or still reads ${CLAUDE_SESSION_ID} (not substituted); the claim is refused, nothing was written');
  const now = opts.now ? Date.parse(opts.now) : Date.now();
  if (!Number.isFinite(now)) return fail(2, `bad --now: ${opts.now}`);
  const file = path.join(root, 'tasks', 'features', opts.feature, 'claim.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = `session: ${session}\nclaimed: ${new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z')}\n`;
  // null when there is no claim file at all.
  const read = () => {
    try { return fs.readFileSync(file, 'utf8').replace(/\r/g, ''); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  const holderOf = (text) => ((text || '').match(/^session: (.*)$/m) || [])[1];
  // Replace an existing claim in one step: write a temp file, rename it over the claim.
  // The temp file is removed on failure; a rename that Windows refuses for a moment (EPERM/EBUSY) is retried.
  const replace = () => {
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, body);
      for (let i = 1; ; i++) {
        try { fs.renameSync(tmp, file); return; } catch (e) {
          if ((e.code !== 'EPERM' && e.code !== 'EBUSY') || i >= 5) throw e;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * i);
        }
      }
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw new Error(`cannot replace the claim ${file}: ${e.message}`);
    }
  };
  let afterRead = hooks.afterRead;
  let text = null;
  let busy = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    text = read();
    if (afterRead) { const f = afterRead; afterRead = null; f(); }
    if (text === null) {
      // A new claim is created exclusively: of two sessions only one create succeeds.
      try { fs.writeFileSync(file, body, { flag: 'wx' }); out('free'); return 0; } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    }
    const holder = holderOf(text);
    let tookOver = null;
    if (holder && holder.trim() !== session) {
      if (opts['take-over'] !== 'true') {
        const act = lastActivity(root, opts.feature, (text.match(/^claimed: (\S+)/m) || [])[1]);
        const minutes = act ? Math.floor((now - act.at) / 60000) : Infinity;
        if (minutes < HANG_MINUTES) { busy = `busy ${opts.feature}: session ${clean(holder)}, last activity ${minutes}m ago (${clean(act.what)})`; break; }
        tookOver = `took over ${opts.feature} from session ${clean(holder)}, idle ${Number.isFinite(minutes) ? `${minutes}m` : 'for an unknown time'}`;
      }
      // Taking over another session's claim is atomic: of two sessions renaming the same claim aside only
      // one succeeds; the loser (ENOENT) re-reads and reports busy. The moved file must be the claim that
      // was judged: if it is another one, it is put back and this session reports busy.
      const taken = `${file}.taken-${process.pid}`;
      try { fs.renameSync(file, taken); } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        text = read();
        if (text === null) continue;
        break;
      }
      if (fs.readFileSync(taken, 'utf8').replace(/\r/g, '') !== text) {
        if (fs.existsSync(file)) fs.rmSync(taken, { force: true }); else fs.renameSync(taken, file);
        text = read();
        break;
      }
      try { fs.writeFileSync(file, body, { flag: 'wx' }); } catch (e) {
        fs.rmSync(taken, { force: true });
        if (e.code !== 'EEXIST') throw e;
        text = read();
        break;
      }
      fs.rmSync(taken, { force: true });
      if (tookOver) out(tookOver);
      out('free');
      return 0;
    }
    replace();
    // Two sessions may have replaced at once: the one the file names now holds the claim.
    const after = holderOf(read());
    if (after !== undefined && after.trim() === session) {
      if (tookOver) out(tookOver);
      out('free');
      return 0;
    }
    text = read();
  }
  const holder = holderOf(text) || 'unknown';
  const act = lastActivity(root, opts.feature, ((text || '').match(/^claimed: (\S+)/m) || [])[1]);
  out(busy || `busy ${opts.feature}: session ${clean(holder)}, last activity ${act ? Math.floor((now - act.at) / 60000) : '?'}m ago (${act ? clean(act.what) : 'unknown'})`);
  return 1;
}

// Is another session working on this Feature right now? "live <fid>: idle <n>m" (exit 0) when its last
// activity (the same reading `claim` uses, the claim's own time included) is under 30 minutes old; else
// "idle <fid>: <n>m" (exit 1). A Feature with no record at all is idle.
function cmdLive(root, opts) {
  const now = opts.now ? Date.parse(opts.now) : Date.now();
  if (!Number.isFinite(now)) return fail(2, `bad --now: ${opts.now}`);
  const file = path.join(root, 'tasks', 'features', opts.feature, 'claim.md');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* no claim */ }
  const act = lastActivity(root, opts.feature, (text.match(/^claimed: (\S+)/m) || [])[1]);
  if (!act) { out(`idle ${opts.feature}: no activity recorded`); return 1; }
  const idle = Math.max(0, Math.floor((now - act.at) / 60000));
  if (now - act.at < HANG_MINUTES * 60000) { out(`live ${opts.feature}: idle ${idle}m`); return 0; }
  out(`idle ${opts.feature}: ${idle}m`);
  return 1;
}

// Did two Features' stories run side by side? Reads both progress.log files.
// A Feature's window runs from its first story-started to its latest story-committed. A story still in
// flight (started, not committed or stuck yet) has no end, so its window runs to the latest event of
// either log: `latest` here, and the other Feature's in cmdTogether.
function storyWindow(root, fid) {
  const file = path.join(root, 'tasks', 'features', fid, 'progress.log');
  const starts = [];
  const last = new Map(); // story id -> its latest event
  let lastCommit = null;
  let latest = null;
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').replace(/\r/g, '').split('\n')) {
      const ts = Date.parse((line.match(/ ts=(\S+)/) || [])[1]);
      const ev = (line.match(/ event=(\S+)/) || [])[1];
      const sid = (line.match(/ story=(\S+)/) || [])[1];
      if (!Number.isFinite(ts)) continue;
      if (latest === null || ts > latest) latest = ts;
      if (ev === 'story-started') starts.push(ts);
      if (sid && (ev === 'story-started' || ev === 'story-committed' || ev === 'story-stuck')) last.set(sid, ev);
      if (ev === 'story-committed' && (lastCommit === null || ts > lastCommit)) lastCommit = ts;
    }
  }
  const open = [...last.values()].some((ev) => ev === 'story-started');
  return { starts, first: starts.length ? Math.min(...starts) : null, lastCommit, latest, open };
}

function cmdTogether(root, opts) {
  if (!questions.validId(opts.with)) return fail(2, '--with <fid> is required, letters, digits, . _ - only');
  const a = storyWindow(root, opts.feature);
  const b = storyWindow(root, opts.with);
  const latestOfBoth = Math.max(a.latest === null ? -Infinity : a.latest, b.latest === null ? -Infinity : b.latest);
  const endOf = (w) => (w.open ? Math.max(w.lastCommit === null ? -Infinity : w.lastCommit, latestOfBoth) : w.lastCommit);
  const inside = (x, y) => y.first !== null && endOf(y) !== null && x.starts.some((t) => t >= y.first && t <= endOf(y));
  if (inside(a, b) || inside(b, a)) { out('ok'); return 0; }
  out(`apart: no story of #${opts.feature} started between #${opts.with}'s first story-started and its last story-committed, or the other way round; they were built one after the other`);
  return 1;
}

function cmdStuck(root, opts) {
  const state = load(root, opts.feature);
  if (!state.stories.some((s) => s.id === opts.story)) return fail(1, `no story #${opts.story} in Feature #${opts.feature}`);
  markStuck(root, opts.feature, state, opts.story, opts.reason || 'no reason given');
  return 0;
}

function markStuck(root, fid, state, sid, reason) {
  const story = state.stories.find((s) => s.id === sid);
  story.status = 'stuck';
  story.reason = clean(reason);
  const held = new Set([story.id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of state.stories) {
      if (held.has(s.id) || s.status === 'committed' || s.status === 'skipped') continue;
      if (blockersOf(s).some((b) => held.has(b))) { held.add(s.id); s.status = 'held'; grew = true; }
    }
  }
  writeState(root, fid, state);
  out(`needs-person: ${story.id}`);
  const dependents = state.stories.filter((s) => held.has(s.id) && s.id !== story.id).map((s) => s.id);
  if (dependents.length) out(`held: ${dependents.join(' ')}`);
}

const addStory = (state, plan, stories, added) => addedStory.addStory({ parseState, clean }, state, plan, stories, added);

function cmdAddStory(root, opts) {
  const missing = ['story', 'plan-file', 'repairs'].filter((k) => !opts[k]);
  if (missing.length) return fail(2, `add-story needs --${missing.join(', --')}`);
  load(root, opts.feature);
  const dir = path.join(root, 'tasks', 'features', opts.feature);
  const read = (file) => fs.readFileSync(file, 'utf8');
  const refused = (why) => { out(`refused: ${why}`); return 1; };
  let got;
  try {
    const asked = questions.readQuestions(root, { feature: opts.feature });
    if (!Array.isArray(asked)) return refused('questions.json cannot be read');
    got = addStory(read(stateFile(root, opts.feature)), read(path.join(dir, 'plan.md')), read(path.join(dir, 'stories.json')), {
      id: opts.story, section: read(opts['plan-file']), repairs: opts.repairs.trim(), answered: opts.answered,
      records: readRecords(root, { feature: opts.feature }), questions: asked,
    });
  } catch (e) {
    return refused(e.message);
  }
  if (got.refused) return refused(got.refused);
  // The row is written last: it is what makes the story part of the run, so a run again finishes a half-done add.
  try {
    questions.writeFileAtomic(path.join(dir, 'plan.md'), got.plan);
    questions.writeFileAtomic(path.join(dir, 'stories.json'), got.stories);
    questions.writeFileAtomic(stateFile(root, opts.feature), got.state);
  } catch (e) {
    return fail(1, `add-story could not write: ${e.message}; run it again to finish`);
  }
  out(`added ${opts.story}: repairs ${clean(opts.repairs)}`);
  return 0;
}

// The approval step of a plan gate lives in approve.js (private to the implement skill's bin/; this file owns the approve command); it is given this file's state
// reader and writer and its output helpers.
const cmdApprove = (root, opts) => approve.cmdApprove({ readState, writeState, clean, out, fail }, root, opts);

function out(line) { process.stdout.write(line + '\n'); }
function fail(code, message) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function parse(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  const pairs = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--take-over') opts['take-over'] = 'true';
    else if (rest[i] === '--take-recommended') opts['take-recommended'] = 'true';
    else if (rest[i].startsWith('--')) {
      if (rest[i + 1] === undefined) fail(2, `${rest[i]} needs a value`);
      opts[rest[i].slice(2)] = rest[++i];
    } else pairs.push(rest[i]);
  }
  return { command, opts, pairs };
}

function main() {
  const { command, opts, pairs } = parse(process.argv.slice(2));
  const root = opts.root || process.cwd();
  if (command === 'approve') {
    if ((opts.feature === undefined) === (opts.story === undefined)) fail(2, 'approve needs exactly one of --feature <fid> or --story <id>');
  } else if (!opts.feature && !(command === 'resume' && opts.story !== undefined)) fail(2, `--feature <fid> is required, letters, digits, . _ - only`);
  const badId = (id) => id !== undefined && !questions.validId(id);
  if (badId(opts.feature)) fail(2, `--feature <fid> is required, letters, digits, . _ - only`);
  if (badId(opts.story)) fail(2, `bad --story id`);
  const commands = {
    init: () => cmdInit(root, opts), set: () => cmdSet(root, opts, pairs), next: () => cmdNext(root, opts),
    resume: () => cmdResume(root, opts), stuck: () => cmdStuck(root, opts), hung: () => cmdHung(root, opts),
    sequence: () => cmdSequence(root, opts), 'add-story': () => cmdAddStory(root, opts), approve: () => cmdApprove(root, opts), claim: () => cmdClaim(root, opts), live: () => cmdLive(root, opts), together: () => cmdTogether(root, opts),
  };
  if (!commands[command]) fail(2, 'usage: feature-state.js init|set|next|resume|stuck|hung|add-story|sequence|claim|live|together|approve --feature <fid> [...] (see the header of this file)');
  process.exit(commands[command]());
}

if (require.main === module) main();

module.exports = { readState, cmdClaim, addStory };
