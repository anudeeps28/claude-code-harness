// Doc-consistency probe for "Approve a plan with a script" (Feature #6j2VQFFxCXjCvvvR, story 3): the
// terminal works the same as the app. SKILL.md has the approval run `feature-state.js approve` (a
// Feature's, and a single story's with --story), never take a recommended answer unless the person
// said so, and the docs and the rule say the same. Nothing parses this prose, so drift does not
// throw; this probe pins it. Each content predicate is tested twice: against planted text that says
// the opposite (must be rejected, proving the check can fail) and against the real files.
// The coverage row of D16.5 is a tracked file under tasks/, which a test may not read; it is checked
// by the command in the story's plan instead.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const strip = (text) => text.replace(/\r/g, '');
const readOwn = (...p) => strip(fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8'));
const readRule = (name) => strip(fs.readFileSync(path.join(REPO_ROOT, 'rules', name), 'utf8'));
const readDocs = (...p) => strip(fs.readFileSync(path.join(REPO_ROOT, 'docs', ...p), 'utf8'));
const flat = (s) => s.replace(/\s+/g, ' ');

const SKILL = readOwn('SKILL.md');

function section(content, heading) {
  const rows = content.split('\n');
  const start = rows.findIndex((l) => l.startsWith(heading));
  if (start === -1) return null;
  const level = heading.match(/^#+/)[0].length;
  let inFence = false;
  let end = rows.length;
  for (let i = start + 1; i < rows.length; i++) {
    if (rows[i].startsWith('```')) inFence = !inFence;
    else if (!inFence) {
      const h = rows[i].match(/^(#+) /);
      if (h && h[1].length <= level) { end = i; break; }
    }
  }
  return rows.slice(start, end).join('\n');
}

const paragraphs = (text) => text.split(/\n\s*\n/).map(flat);
const sentences = (text) => flat(text).split(/(?<=[.!?])\s+/);

// ── --take-recommended is only ever used on the person's word ─────────────────────────────────────

// Every sentence that names --take-recommended says it is only for when the person said to take every
// recommended answer. → problems[]
function takeRecommendedProblems(text, where) {
  const problems = [];
  for (const s of sentences(text).filter((x) => x.includes('--take-recommended'))) {
    const ok = /\b(only when|only if|explicit)\b/i.test(s) && /take every recommended answer/i.test(s)
      && !/\b(always|every resume|every time|unconditionally|on every)\b/i.test(s);
    if (!ok) problems.push(`${where}: "--take-recommended" without "only when the person said to take every recommended answer": ${s}`);
  }
  return problems;
}

// ── AC3: the terminal works like the app ───────────────────────────────────────────────────────────

const APPROVE_FEATURE = /feature-state\.js"? approve --feature <fid>/;

// → problems[]; empty when the Feature text works like the app.
function terminalProblems(plan, resume) {
  const problems = [];
  if (plan === null) problems.push('no "### Plan the Feature" section');
  if (resume === null) problems.push('no "### Resume a Feature" section');
  if (problems.length) return problems;

  const answerFirst = paragraphs(resume).find((p) => p.includes('`answer-first:`'));
  if (!answerFirst) problems.push('Resume a Feature has no `answer-first:` branch');
  else {
    if (!/unanswered/i.test(answerFirst) || !/\bSTOP\b/.test(answerFirst)) problems.push('the `answer-first:` branch must list the unanswered questions and STOP');
    if (!/questions\.js"? answer/.test(answerFirst)) problems.push('the `answer-first:` branch must save each answer with `questions.js answer`');
  }

  const approveBranch = paragraphs(resume).find((p) => p.includes('`approve:`'));
  if (!approveBranch) problems.push('Resume a Feature has no `approve:` branch');
  else {
    if (!APPROVE_FEATURE.test(approveBranch)) problems.push('the `approve:` branch must run `feature-state.js approve --feature <fid>`');
    for (const s of sentences(approveBranch).filter((x) => APPROVE_FEATURE.test(x))) {
      if (s.includes('--take-recommended')) problems.push(`the \`approve:\` branch runs --take-recommended: ${s}`);
    }
  }

  // the show-gate branch approves nothing
  const showGate = sentences(resume).find((s) => s.includes('`show-gate:`') && /approve nothing/.test(s));
  if (!showGate) problems.push('the `show-gate:` branch must say it approves nothing');
  else if (APPROVE_FEATURE.test(showGate)) problems.push('the `show-gate:` branch runs approve');

  problems.push(...takeRecommendedProblems(plan, 'Plan the Feature'));
  problems.push(...takeRecommendedProblems(resume, 'Resume a Feature'));
  const taken = (plan.includes('--take-recommended') ? 1 : 0) + (resume.includes('--take-recommended') ? 1 : 0);
  if (taken === 0) problems.push('--take-recommended appears in neither Plan the Feature nor Resume a Feature');

  if (/answers as recommended unless you say otherwise/i.test(plan)) problems.push('Plan the Feature still says "answers as recommended unless you say otherwise"');
  if (!/take every recommended answer/i.test(plan)) problems.push('the Plan the Feature STOP does not offer "take every recommended answer"');
  if (!APPROVE_FEATURE.test(plan)) problems.push('Plan the Feature does not approve through `feature-state.js approve --feature <fid>`');
  return problems;
}

const GOOD_PLAN = [
  '1. Stop: answer each question here, or say "take every recommended answer"; then run `/implement --resume <fid>`.',
  '',
  'On approval: record each answer with `questions.js answer`, then run `node "<skill-dir>/bin/feature-state.js" approve --feature <fid>`; add `--take-recommended` only when the person said to take every recommended answer.',
].join('\n');
const GOOD_RESUME = [
  'When the command prints `answer-first:` show each unanswered question and its options in chat and **STOP**; save each answer with `node "<skill-dir>/bin/questions.js" answer`. Their explicit "take every recommended answer" runs `approve --take-recommended`.',
  '',
  'When it prints `approve:` that resume is the approval: run `node "<skill-dir>/bin/feature-state.js" approve --feature <fid>`, then carry on. When it prints `show-gate:` the person never saw the plan, so show the gate and approve nothing.',
].join('\n');

test('ApproveFlow_TerminalWorksLikeTheApp', () => {
  // AC3: the check can fail ...
  assert.deepEqual(terminalProblems(GOOD_PLAN, GOOD_RESUME), [], 'companion: the planted good text is accepted');
  const unconditional = GOOD_RESUME.replace(
    'run `node "<skill-dir>/bin/feature-state.js" approve --feature <fid>`, then',
    'run `node "<skill-dir>/bin/feature-state.js" approve --feature <fid> --take-recommended`, then');
  assert.notEqual(unconditional, GOOD_RESUME);
  assert.notEqual(terminalProblems(GOOD_PLAN, unconditional).length, 0, 'an approve: branch that takes the recommendations on every resume is rejected');
  const everyResume = GOOD_RESUME.replace('When it prints `approve:`', 'On every resume run `--take-recommended` always. When it prints `approve:`');
  assert.notEqual(terminalProblems(GOOD_PLAN, everyResume).length, 0, 'an unconditional --take-recommended sentence is rejected');
  const oldPlan = GOOD_PLAN.replace('answer each question here, or say "take every recommended answer"', 'answers as recommended unless you say otherwise');
  assert.notEqual(terminalProblems(oldPlan, GOOD_RESUME).length, 0, 'the old STOP wording is rejected');
  const noAnswerFirst = GOOD_RESUME.replace('`answer-first:`', '`first:`');
  assert.notEqual(terminalProblems(GOOD_PLAN, noAnswerFirst).length, 0, 'a resume with no answer-first branch is rejected');
  const showGateApproves = GOOD_RESUME.replace('and approve nothing', 'and run `feature-state.js approve --feature <fid>`');
  assert.notEqual(terminalProblems(GOOD_PLAN, showGateApproves).length, 0, 'a show-gate branch that approves is rejected');

  // ... and the enforcement, on the real file.
  const plan = section(SKILL, '### Plan the Feature');
  const resume = section(SKILL, '### Resume a Feature');
  assert.ok(plan && plan.length > 0 && resume && resume.length > 0, 'both sections are found');
  assert.deepEqual(terminalProblems(plan, resume), []);
});

// ── AC10: a single story's gate approves through the script ──────────────────────────────────────

function gateProblems(skill) {
  const problems = [];
  const gate = section(skill, '### The plan gate');
  if (!gate) return ['no "### The plan gate" section'];
  const flatGate = flat(gate);

  const shown = flatGate.indexOf('gate-shown: yes');
  const text = flatGate.indexOf('**The plan gate — approve this plan');
  if (shown === -1) problems.push('The plan gate never writes `gate-shown: yes`');
  else if (text !== -1 && shown > text) problems.push('`gate-shown: yes` is written after the gate text, not before it');

  if (!/feature-state\.js"? approve --story <id>/.test(flatGate)) problems.push('The plan gate does not run `feature-state.js approve --story <id>`');
  const auto = paragraphs(gate).find((p) => p.startsWith('*(In `--autonomous`'));
  if (!auto) problems.push('The plan gate has no --autonomous self-approval paragraph');
  else if (!/feature-state\.js"? approve --story <id>/.test(auto)) problems.push('the --autonomous self-approval does not run `feature-state.js approve --story <id>`');

  if (/taking the recommended answers unless you say otherwise/i.test(flatGate)) problems.push('The plan gate still says "taking the recommended answers unless you say otherwise"');
  if (!/saying to take every recommended answer/i.test(flatGate)) problems.push('The plan gate does not say "saying to take every recommended answer"');
  for (const s of sentences(gate).filter((x) => x.includes('/implement --resume'))) {
    if (!/\b(never|not)\b/i.test(s)) problems.push(`The plan gate tells the person to approve by a resume: ${s}`);
  }
  problems.push(...takeRecommendedProblems(gate, 'The plan gate'));

  const state = section(skill, '## State and progress');
  if (!state) problems.push('no "## State and progress" section');
  else {
    if (!/^gate-shown: yes \| no$/m.test(state)) problems.push('the executor-state.md template has no `gate-shown: yes | no` line');
    if (!/^plan-approved: yes \| no$/m.test(state)) problems.push('the executor-state.md template has no `plan-approved: yes | no` line');
  }
  return problems;
}

const GOOD_SKILL = [
  '## State and progress',
  '',
  '```',
  'run-mode: interactive | autonomous',
  'gate-shown: yes | no',
  'plan-approved: yes | no',
  '```',
  '',
  '### The plan gate',
  '',
  'As the gate prints, write `gate-shown: yes` into the header of `executor-state.md`. Then say **exactly:**',
  '',
  '---',
  '**The plan gate — approve this plan to build it through to the PR, by answering each question, or saying to take every recommended answer, or tell me what to change.**',
  '',
  '*(In `--autonomous`: when nothing is asked, the gate approves itself: run `node "<skill-dir>/bin/feature-state.js" approve --story <id>`.)*',
  '',
  '---',
  '',
  'On approval run `node "<skill-dir>/bin/feature-state.js" approve --story <id>`; add `--take-recommended` only when the person said to take every recommended answer. A resume never approves a single story\'s plan.',
  '',
  '## Phase 2',
].join('\n');

test('ApproveFlow_SingleStoryGateRunsApproveStory', () => {
  // AC10: the check can fail ...
  assert.deepEqual(gateProblems(GOOD_SKILL), [], 'companion: the planted good text is accepted');
  // approve --story somewhere else in the file but not in the gate must not count.
  const elsewhere = GOOD_SKILL
    .replace(/run `node "<skill-dir>\/bin\/feature-state\.js" approve --story <id>`/g, 'wait for a reply')
    .replace('## Phase 2', '## Phase 2\n\nrun `node "<skill-dir>/bin/feature-state.js" approve --story <id>`');
  assert.notEqual(gateProblems(elsewhere).length, 0, 'approve --story outside The plan gate is rejected');
  const noAuto = GOOD_SKILL.replace('the gate approves itself: run `node "<skill-dir>/bin/feature-state.js" approve --story <id>`.', 'the gate approves itself.');
  assert.notEqual(gateProblems(noAuto).length, 0, 'a self-approval that does not run approve is rejected');
  const oldLine = GOOD_SKILL.replace('by answering each question, or saying to take every recommended answer,', 'taking the recommended answers unless you say otherwise,');
  assert.notEqual(gateProblems(oldLine).length, 0, 'the old gate line is rejected');
  const byResume = GOOD_SKILL.replace('A resume never approves a single story\'s plan.', 'Approve by running `/implement --resume <id>`.');
  assert.notEqual(gateProblems(byResume).length, 0, 'approving by a resume is rejected');
  const late = GOOD_SKILL.replace('As the gate prints, write `gate-shown: yes` into the header of `executor-state.md`. Then say', 'Then say')
    .replace('On approval run', 'Afterwards write `gate-shown: yes`. On approval run');
  assert.notEqual(gateProblems(late).length, 0, 'gate-shown written after the gate text is rejected');
  const noTemplate = GOOD_SKILL.replace('plan-approved: yes | no\n', '');
  assert.notEqual(gateProblems(noTemplate).length, 0, 'a template without plan-approved is rejected');

  // ... and the enforcement, on the real file.
  assert.ok(section(SKILL, '### The plan gate'), 'the gate section is found');
  assert.deepEqual(gateProblems(SKILL), []);
});

// ── AC11: the docs and the rule say the terminal works like the app ──────────────────────────────

const D16_5_AFTER = 'Terminal runs follow the same rule as the app: a resume approves the plan only when every question is answered, or when the person says to take every recommended answer.';
const RULE_CLAIM = /only once every question is answered or the person said to take every recommended answer/;

function rowProblems(table) {
  const row = table.split('\n').find((l) => /^\| 16 \|/.test(l));
  if (!row) return ['no row 16'];
  const problems = [];
  if (!flat(row).includes(D16_5_AFTER)) problems.push('row 16 lacks the new D16.5 sentence');
  if (/Terminal runs keep today's behaviour/.test(row)) problems.push('row 16 still says "Terminal runs keep today\'s behaviour"');
  return problems;
}

function ruleProblems(rule) {
  const f = flat(rule);
  const problems = [];
  if (!RULE_CLAIM.test(f)) problems.push('the rule does not say a resume approves only once every question is answered or the person said to take every recommended answer');
  if (!/feature-state\.js approve/.test(f)) problems.push('the rule does not name `feature-state.js approve`');
  if (!/a single story's plan is never approved by a resume/.test(f)) problems.push('the rule lost "a single story\'s plan is never approved by a resume"');
  return problems;
}

test('Docs_D16_5_SaysTerminalWorksLikeTheApp', () => {
  // AC11: the check can fail ...
  const goodRow = `| 16 | Plan gate | text. ${D16_5_AFTER} | why | 2026-11-13 |`;
  assert.deepEqual(rowProblems(`| 15 | x |\n${goodRow}\n`), [], 'companion: a row with the new sentence is accepted');
  assert.notEqual(rowProblems(`${goodRow.replace(' | why', ' Terminal runs keep today\'s behaviour (a resume after the gate is the approval) | why')}\n`).length, 0, 'the new sentence beside the old one is rejected');
  assert.notEqual(rowProblems('| 16 | Plan gate | Terminal runs keep today\'s behaviour (a resume after the gate is the approval) | why | d |\n').length, 0, 'the old row is rejected');
  const goodRule = 'A resume approves only once every question is answered or the person said to take every recommended answer, made by `feature-state.js approve`; a single story\'s plan is never approved by a resume.';
  assert.deepEqual(ruleProblems(goodRule), [], 'companion: the planted good rule is accepted');
  assert.notEqual(ruleProblems('A resume approves the plan whether or not every question is answered; the person never said to take every recommended answer. `feature-state.js approve`. a single story\'s plan is never approved by a resume.').length, 0, 'a rule saying the opposite is rejected');

  // ... and the enforcement, on the real files.
  const decisions = readDocs('ui-design', 'DECISIONS.md');
  assert.ok(decisions.split('\n').some((l) => /^\| 16 \|/.test(l)), 'row 16 is found');
  assert.deepEqual(rowProblems(decisions), []);
  assert.deepEqual(ruleProblems(readRule('autonomous-mode.md')), []);
});

// ── An answer the plan already holds is not revised again ───────────────────────────────────

const PLACE = '`## Answers worked into the plan`';

// The rule of the section, stated once, under Resume a Feature.
const TYPED_RULE = [
  [/one line per question id/, 'the section is not one line per question id'],
  [/as `questions\.js list` prints it/, 'the answer is not written as `questions.js list` prints it'],
  [/writes or replaces that line for each answer it worked in, typed or an option/, 'a revision does not write the line for every answer it worked in'],
  // Ids are positional (`<sid>.<n>`), so an id can come to name another question.
  [/It also removes the line of any id whose question is gone or whose question text changed\./, 'a line outlives its question'],
  [/line shows another answer is a revision/,'a line showing another answer passes'],
  [/not `## Answers`/, 'the section can be taken for the approval\'s `## Answers`'],
];

// The paragraphs that send a custom answer to a revision either except one the plan already carries or say
// where a revision writes it. → problems[]
function typedAnswerProblems(skill) {
  const problems = [];
  const resume = flat(section(skill, '### Resume a Feature') ?? '');
  if (!/custom answer[^.]*unless the plan already carries it/i.test(resume)) problems.push('a Feature resume revises an answer the plan already carries');
  if (!resume.includes(PLACE)) problems.push('a Feature resume does not say how it is known that the plan carries an answer');
  const single = paragraphs(skill).filter((p) => p.startsWith('**d2. Read the questions.**') || p.startsWith('Do NOT build anything until'));
  if (single.length !== 2) problems.push('the single-story resume or approval paragraph is not found');
  if (!single.every((p) => p.includes(PLACE))) problems.push('the single-story flow does not name the place');
  for (const [part, problem] of TYPED_RULE) if (!part.test(resume)) problems.push(problem);
  if (!single.every((p) => p.includes('Resume a Feature'))) problems.push('the single-story flow does not point at the rule');
  return problems;
}

test('Skill_TypedAnswer_InThePlan_IsNotRevisedAgain', () => {
  const good = [
    '**d2. Read the questions.** See ' + PLACE + ' under Resume a Feature.',
    'Do NOT build anything until approved. A revision writes it under ' + PLACE + ', as Resume a Feature says.',
    '### Resume a Feature',
    'A custom answer is a plan revision unless the plan already carries it under ' + PLACE + '. It is not `## Answers` and keeps one line per question id, as `questions.js list` prints it. A revision writes or replaces that line for each answer it worked in, typed or an option. It also removes the line of any id whose question is gone or whose question text changed. An id whose line shows another answer is a revision.',
  ].join('\n\n');
  assert.deepEqual(typedAnswerProblems(good), [], 'companion: the planted good text is accepted');
  assert.notEqual(typedAnswerProblems(good.replace(' unless the plan already carries it', '')).length, 0, 'revising always is rejected');

  assert.notEqual(typedAnswerProblems(good.replace('one line per question id', 'a line per answer')).length, 0, 'a section that piles lines up is rejected');

  assert.notEqual(typedAnswerProblems(good.replace('typed or an option', 'if typed')).length, 0, 'a line for typed answers only is rejected');

  assert.notEqual(typedAnswerProblems(good.replace('It also removes the line', 'It also keeps the line')).length, 0, 'a line that outlives its question is rejected');

  assert.deepEqual(typedAnswerProblems(SKILL), []);
});
