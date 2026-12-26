// Doc-consistency probe for story #6j2VQq7VwVQjMhVR (D11.1, D11.2): /implement writes every question it asks
// a person (the plan gate and every pause) to the questions file through bin/questions.js, never through
// Claude Code's built-in ask tool, and its planner writes each open question with options and their detail.
// Nothing parses this prose, so a drifting file does not throw: this probe pins it. It reads /implement's own
// SKILL.md only; the agents' text is checked in agents/__tests__/agent-text-questions.test.js.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SKILL_DIR = path.join(__dirname, '..');
const norm = (s) => s.replace(/\r\n/g, '\n');
const SKILL = norm(fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8'));

// From the line starting with `heading` to the next heading of the same or a higher level (fences skipped).
function section(content, heading) {
  const lines = content.split('\n');
  const start = lines.findIndex((l) => l.startsWith(heading));
  assert.ok(start !== -1, `SKILL.md has no heading "${heading}"`);
  const level = heading.match(/^#+/)[0].length;
  let inFence = false;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('```')) inFence = !inFence;
    else if (!inFence) {
      const h = lines[i].match(/^(#+) /);
      if (h && h[1].length <= level) { end = i; break; }
    }
  }
  return lines.slice(start, end).join('\n');
}

// The text from the line holding `phrase` to the next heading, capped at `max` lines (a pause is told in a paragraph or a short list).
function around(content, phrase, max = 18) {
  const lines = content.split('\n');
  const start = lines.findIndex((l) => l.includes(phrase));
  assert.ok(start !== -1, `SKILL.md says nothing like "${phrase}"`);
  let end = Math.min(lines.length, start + max);
  for (let i = start + 1; i < end; i++) if (/^#{1,6} /.test(lines[i])) { end = i; break; }
  return lines.slice(start, end).join('\n');
}

const ADD = /questions\.js"?\s+add\b/;
const FROM_PLAN = /questions\.js"?\s+from-plan\b/;
const VALIDATE = /questions\.js"?\s+validate\b/;
const GATE_MARK = /gate-shown=yes|Before I finalize this plan I need/;

// Returns the problems with how a gate text orders its commands; empty when from-plan, then validate,
// both come before the first place the gate is shown.
function gateOrderProblems(text) {
  const problems = [];
  const fp = text.search(FROM_PLAN);
  const va = text.search(VALIDATE);
  const gate = text.search(GATE_MARK);
  if (fp === -1) problems.push('no `questions.js from-plan`');
  if (va === -1) problems.push('no `questions.js validate`');
  if (gate === -1) problems.push('no gate marker');
  if (problems.length) return problems;
  if (!(fp < gate)) problems.push('from-plan comes after the gate is shown');
  if (!(va < gate)) problems.push('validate comes after the gate is shown');
  if (!(fp < va)) problems.push('validate comes before from-plan');
  return problems;
}

test('Gate_WritesQuestionsBeforeGateShown (AC3)', () => {
  const feature = section(SKILL, '### Plan the Feature');
  const single = section(SKILL, '### The plan gate');
  assert.deepEqual(gateOrderProblems(feature), [], 'Plan the Feature');
  assert.deepEqual(gateOrderProblems(single), [], 'The plan gate');
  assert.match(feature, /from-plan[\s\S]{0,300}--feature/, 'a Feature run writes tasks/features/<fid>/questions.json');
  assert.match(single, /from-plan[\s\S]{0,300}--story/, 'a single story run writes tasks/stories/<id>/questions.json');
  assert.match(feature, ADD, 'the other gate items are added with questions.js add');
  assert.match(single, ADD, 'the other gate items are added with questions.js add');

  // companion: the same helper rejects commands that come after the gate
  const late = [
    'Show the plan under "Before I finalize this plan I need".',
    'node "<skill-dir>/bin/feature-state.js" set --feature <fid> gate-shown=yes',
    'node "<skill-dir>/bin/questions.js" from-plan plan.md --feature <fid>',
    'node "<skill-dir>/bin/questions.js" validate --feature <fid>',
  ].join('\n');
  assert.ok(gateOrderProblems(late).length >= 2, 'a text with the commands after the gate was accepted');
  const early = late.split('\n').reverse().join('\n');
  assert.notDeepEqual(gateOrderProblems(early), [], 'validate before from-plan must be rejected');
});

test('EveryPause_WritesThroughQuestionsJs (AC4)', () => {
  const pauses = {
    'Autonomous mode pause-anyway triggers': around(section(SKILL, '## Autonomous mode'), '**Pause-anyway triggers**', 30),
    'A scope question met while building a story': around(SKILL, 'A scope question met while building a story is a pause'),
    'the unlisted-module check (keep or undo)': around(SKILL, '**The unlisted-module check.**', 14),
    'Stuck stories': section(SKILL, '### Stuck stories'),
    'the ask <sid> hang question': around(SKILL, '`ask <sid>` means'),
    'the Feature panel "not yours to fix"': around(SKILL, 'When a finding is not yours to fix'),
    'the plan revision stall': around(SKILL, 'Plan revision stall detection'),
    'the missing Worktree setup section': around(SKILL, 'If that section is missing', 4),
    'the 3-attempt rule of Phase 2': around(SKILL, '**On failure — the 3-attempt rule.**', 4),
    'the 3-attempt rule of the Feature panel third round': around(SKILL, 'A third round that still finds new ones', 4),
    'the startup missing dependency': around(SKILL, 'Under `--autonomous` it still stops', 4),
    'the round-5 stop': around(SKILL, 'Still open after round 5', 4),
  };
  for (const [name, text] of Object.entries(pauses)) {
    assert.match(text, ADD, `${name}: does not write its question with questions.js add`);
    assert.match(text, /pause-\d|pause-<n>/, `${name}: does not name the question id (pause-<n>)`);
  }
});

test('Resume_ReadsAnswersFromFile (AC5)', () => {
  // "\banswered question" so the sentence "An unanswered question is never taken as its recommended option ..." alone cannot match.
  const OVERRIDE = /\banswered question[^.]{0,120}(in place of|instead of|overrides?|replaces)[^.]{0,80}recommended/i;
  const onlyUnanswered = 'An unanswered question is never answered instead of the person, whatever the recommended option.';
  assert.doesNotMatch(onlyUnanswered, OVERRIDE, 'the unanswered sentence alone satisfied the override check');
  assert.match('An answered question is taken as the person\'s answer, in place of the recommended option.', OVERRIDE);
  for (const [name, text] of [
    ['Resume mode', section(SKILL, '## Resume mode')],
    ['Resume a Feature', section(SKILL, '### Resume a Feature')],
  ]) {
    assert.match(text, /questions\.js"?\s+list\b/, `${name}: does not run questions.js list`);
    assert.match(text, OVERRIDE, `${name}: does not say an answered question overrides the recommended option`);
  }
});

test('NoBuiltInAskTool (AC2)', () => {
  const sentence = /Never use Claude Code['’]s built-in ask-the-user tool[\s\S]*?\.(?=\s|$)/;
  const m = SKILL.match(sentence);
  assert.ok(m, 'SKILL.md has no "Never use Claude Code\'s built-in ask-the-user tool" sentence');
  assert.ok(m[0].includes('AskUserQuestion'), 'the "Never use" sentence does not name AskUserQuestion');
  assert.ok(!SKILL.replace(sentence, '').includes('AskUserQuestion'), 'SKILL.md names AskUserQuestion outside the "Never use" sentence');
  // The agents half (no owner:implement agent names it) and the planner's Plan format (AC6) are checked in
  // agents/__tests__/agent-text-questions.test.js: an agent's text is read there (rules/modules.md).
});

test('StepAndDiscussStops_WriteThroughQuestionsJs (AC4)', () => {
  const stops = {
    'Phase 1a --discuss questions': around(SKILL, 'Ask YOUR_NAME these 3 fixed questions', 14),
    'STOP 1 (--step)': around(SKILL, '**STOP 1 (`--step` only).**', 5),
    'STOP 1.5 (--step)': around(SKILL, '**STOP 1.5 (`--step` only).**', 5),
    'STOP 2 (--step)': around(SKILL, '**STOP 2 (`--step` only, and not with `--auto`).**', 4),
    'STOP 3 (--step)': around(SKILL, '**STOP 3 (`--step` only).**', 6),
  };
  assert.throws(() => assert.match('Say "Continue?" and wait.', ADD));
  for (const [name, text] of Object.entries(stops)) {
    assert.match(text, ADD, `${name}: does not write its question with questions.js add`);
    assert.match(text, /discuss-<n>|step-<n>/, `${name}: does not name the question id (discuss-<n> or step-<n>)`);
  }
});
