'use strict';
// Doc-consistency probe for "the planner writes the four module lines" (story #6j2mgpMp6mV4vcRR): what
// /implement's SKILL.md says about running module-lines.js with the plan checks and showing its lines at
// the plan gate. What the planner's own file says is asserted in agents/__tests__/agent-text-by-module.test.js.
// Each check is tested twice: against planted text saying the opposite (rejected), then against the real file.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SKILL = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const flat = (s) => s.replace(/\s+/g, ' ');

function section(content, heading) {
  const lines = content.split('\n');
  const start = lines.findIndex((l) => l.startsWith(heading));
  if (start === -1) return '';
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

// The fenced bash blocks of a text.
const fences = (t) => [...t.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
const runsCheck = (t) => fences(t).some((b) => /bin\/module-lines\.js" check/.test(b));

const PHASE_1C = section(SKILL, '### Phase 1c');
const FEATURE_PLAN = section(SKILL, '### Plan the Feature');
const GATE = section(SKILL, '### The plan gate');
const FEATURE_STEP_5 = (FEATURE_PLAN.match(/\n5\. \*\*Check the plan[\s\S]*?(?=\n6\. )/) || [''])[0];
const FEATURE_STEP_6 = (FEATURE_PLAN.match(/\n6\. \*\*The one stop[\s\S]*?(?=\n7\. |$)/) || [''])[0];

const gateShows = (t) => /module lines/i.test(t) && /\bask:/.test(t) && /\bsplit:/.test(t)
  && /own item|each[^.]{0,80}item/i.test(flat(t));

test('the plan checks run module-lines.js before the gate, standalone and Feature (AC1, AC13)', () => {
  const planted = '```bash\nnode "<skill-dir>/bin/proof-check.js" plan.md\n```\nThe module lines are never checked by a script.';
  assert.ok(!runsCheck(planted), 'planted text without the command must be rejected');
  assert.ok(PHASE_1C.length > 500, 'companion: Phase 1c was found');
  assert.ok(FEATURE_STEP_5.length > 200, 'companion: Feature step 5 was found');
  assert.ok(runsCheck(PHASE_1C), 'Phase 1c check block runs module-lines.js check');
  assert.ok(runsCheck(FEATURE_STEP_5), 'Feature step 5 check block runs module-lines.js check');
  assert.ok(/five plan checks/i.test(flat(PHASE_1C)), 'Phase 1c says "five plan checks"');
  assert.ok(!/\bfour (plan )?checks\b/i.test(flat(PHASE_1C)), 'Phase 1c no longer says four checks');
  assert.ok(/module-lines\.js[^.]{0,200}stories\.json/.test(flat(FEATURE_STEP_5)),
    'Feature step 5 says module-lines.js runs once per story in stories.json');
});

test('the plan gate shows each ask: and split: line as its own item (AC7, AC8)', () => {
  const planted = 'Show the plan. The module lines are computed by the check and not shown.';
  assert.ok(!gateShows(planted), 'planted text that drops the lines must be rejected');
  assert.ok(GATE.length > 300, 'companion: the plan gate was found');
  assert.ok(FEATURE_STEP_6.length > 200, 'companion: Feature step 6 was found');
  assert.ok(gateShows(GATE), 'The plan gate names the module lines category with ask: and split: as items');
  assert.ok(gateShows(FEATURE_STEP_6), 'Feature step 6 names the module lines category with ask: and split: as items');
  assert.ok(/Before I finalize this plan I need/.test(GATE), 'the items sit under the "Before I finalize" heading');
});

test('/implement Interface lists bin/module-lines.js (AC13)', () => {
  const block = (SKILL.match(/## Interface\n[\s\S]*?(?=\n## )/) || [''])[0];
  assert.ok(block.includes('**Callable parts:**'), 'companion: the Interface block was read');
  assert.ok(block.includes('`bin/proof-check.js`'), 'companion: the other Callable parts are there');
  assert.ok(block.includes('`bin/module-lines.js`'), 'Callable parts lists `bin/module-lines.js`');
});

test('/implement Hard rules name module-lines.js check (AC13)', () => {
  const rules = section(SKILL, '## Hard rules');
  assert.ok(rules.length > 300, 'companion: Hard rules were found');
  assert.ok(/module-lines\.js` ?check|module-lines\.js check/.test(rules), 'Hard rules name module-lines.js check');
});

// ── story #6j2mgpPg5jc5MmF2: the plan gate shows interface changes and never self-approves over them ──
// rules/modules.md "Interface first". README.md and rules/ belong to no module or to rules/, so this probe may
// read them; another module's Interface is read only through interfaceOf.

const { spawnSync } = require('node:child_process');
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const { interfaceOf } = require('../../../scripts/lib/boundaries.js');
const crlf = (t) => t.replace(/\r\n/g, '\n');

// The chunks of a text: split at a blank line and at the start of a list item, so one bullet is one chunk.
const chunks = (t) => t.split(/\n\s*\n|\n(?=\s*(?:[-*] |\d+\. ))/);
const SELF_APPROVAL = /approves? itself|self-approved/i;
// The chunks that promise a self-approval without naming an interface change.
const silent = (t) => chunks(t).filter((c) => SELF_APPROVAL.test(c) && !/interface change/i.test(c));

test('the plan gate shows the before → after and stops under --autonomous (AC1, AC4, AC5, AC6)', () => {
  const planted = 'The gate approves itself when it has nothing to ask (no open question, no unmapped source line).\n\n'
    + 'In --autonomous: when "Before I finalize this plan I need" is empty the gate self-approved.';
  assert.strictEqual(silent(planted).length, 2, 'planted self-approval text without an interface change must be rejected');
  assert.strictEqual(silent('The gate approves itself, but never over an interface change, `--autonomous` included.').length, 0,
    'companion: text that names the interface change is accepted');
  assert.ok(GATE.length > 300, 'companion: the plan gate was found');
  const gate = flat(GATE);
  assert.ok(/Interface before → after/.test(gate), 'the plan gate names "Interface before → after"');
  assert.ok(/Interface before → after[^.]{0,200}verbatim|verbatim[^.]{0,200}Interface before → after/.test(gate),
    'the plan item shows the before → after verbatim');
  assert.ok(/Interface change — /.test(gate) && /\bBefore\b/.test(gate) && /\bAfter\b/.test(gate),
    'the module lines category shows each interface change as "Interface change — <module>" with its Before and After');
  const auto = (GATE.match(/\*\(In `--autonomous`[\s\S]*?\)\*/) || [''])[0];
  assert.ok(auto.length > 50, 'companion: the --autonomous sentence of the gate was found');
  assert.ok(/ask:/.test(auto) && /split:/.test(auto) && /interface change/i.test(auto),
    'the gate\'s --autonomous sentence names the ask: and split: lines and the interface change');
  const quiet = silent(SKILL);
  assert.deepStrictEqual(quiet.map((c) => flat(c).slice(0, 80)), [], 'every paragraph that says the gate approves itself also says "interface change"');
  assert.ok(chunks(SKILL).filter((c) => SELF_APPROVAL.test(c)).length >= 5, 'companion: the five self-approval statements were found');
  const ALWAYS = /always something to ask/;
  assert.ok(!ALWAYS.test(flat('The gate approves itself when it has nothing to ask.')), 'planted text without the phrase is rejected');
  const sayers = { 'The plan gate': GATE, 'Feature step 6': FEATURE_STEP_6, 'Autonomous mode': section(SKILL, '## Autonomous mode'), 'Hard rules': section(SKILL, '## Hard rules') };
  for (const [name, text] of Object.entries(sayers)) {
    assert.ok(text.length > 100, `companion: ${name} was found`);
    assert.ok(ALWAYS.test(flat(text)), `${name} says an interface change is always something to ask`);
  }
});

test('Feature step 6 shows each interface change with its Before and After, as the single-story gate does (AC1, AC4)', () => {
  const shows = (t) => /Interface change — /.test(t) && /\bBefore\b/.test(t) && /\bAfter\b/.test(t) && /approves that interface text/.test(flat(t));
  assert.ok(!shows('- **module lines** — each `ask:` line and each `split:` line is its own item.'), 'planted bullet without the interface text is rejected');
  assert.ok(shows(GATE), 'companion: the single-story gate shows it');
  assert.ok(FEATURE_STEP_6.length > 200, 'companion: Feature step 6 was found');
  assert.ok(shows(FEATURE_STEP_6), 'Feature step 6 shows "Interface change — <module>" with Before and After in full, and says approving approves that text');
});

// One phrase says when a gate approves itself, in SKILL.md, rules/autonomous-mode.md and README.md.
const SHARED = /no `ask:` or `split:` line \(an interface change, a new dependency, a promise at risk or a story touching more than three modules is always one\)/;

test('SKILL.md, the rule and the README share the self-approval phrase, naming the split case (Q2)', () => {
  const rule = crlf(fs.readFileSync(path.join(REPO_ROOT, 'rules', 'autonomous-mode.md'), 'utf8'));
  const readme = crlf(fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8'));
  assert.ok(!SHARED.test(flat('the plan gate approves itself when it has nothing to ask (no open question)')), 'planted text without the phrase is rejected');
  assert.ok(SHARED.test(flat(section(SKILL, '## Autonomous mode'))), 'SKILL.md Autonomous mode has the phrase');
  assert.ok(SHARED.test(flat(GATE)), 'the plan gate has the phrase');
  assert.ok(SHARED.test(flat(FEATURE_STEP_6)), 'Feature step 6 has the phrase');
  assert.ok(SHARED.test(flat(rule)), 'rules/autonomous-mode.md has the phrase');
  assert.ok(SHARED.test(flat(readme)), 'README.md has the phrase');
});

test('every "nothing to ask" in the README and CONFIGURE.md names the interface change (Q2)', () => {
  const planted = 'a plan with nothing to ask approves itself. ' + 'and so on, '.repeat(30);
  const bad = (t) => [...flat(t).matchAll(/nothing to ask/g)].filter((m) => !/interface change/i.test(flat(t).slice(m.index, m.index + 200)));
  assert.strictEqual(bad(planted).length, 1, 'planted text is rejected');
  const docs = { 'README.md': crlf(fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8')), 'CONFIGURE.md': crlf(fs.readFileSync(path.join(REPO_ROOT, 'CONFIGURE.md'), 'utf8')) };
  for (const [f, text] of Object.entries(docs)) {
    assert.ok(/nothing to ask/.test(text), `companion: ${f} says "nothing to ask"`);
    assert.deepStrictEqual(bad(text).map((m) => flat(text).slice(m.index - 40, m.index + 60)), [], `${f}: each "nothing to ask" is followed by the interface change`);
  }
});

test('an all-"none" plan still self-approves: the log lines stay (AC2, AC7)', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'allnone-'));
  try {
    const plan = path.join(dir, 'plan.md');
    fs.writeFileSync(plan, '## Story #1 — t\n\n**Modules touched:** /a\n**Interface changes:** none\n**New dependencies:** none\n**Never-breaks at risk:** none\n\n**Files:**\n- x\n');
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'module-lines.js'), 'check', plan, '--root', dir], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, 'an all-"none" plan passes the check: ' + r.stdout + r.stderr);
    assert.strictEqual(r.stdout, '', 'and has nothing to ask: ' + r.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const logsIt = (t) => /plan self-approved: \[N\] criteria/.test(t);
  assert.ok(!logsIt('The gate approves itself.'), 'planted text without the log line is rejected');
  assert.ok(logsIt(SKILL), 'SKILL.md still logs "plan self-approved: [N] criteria"');
  assert.ok(/Feature plan self-approved: \[N\] stories/.test(SKILL), 'SKILL.md still logs "Feature plan self-approved: [N] stories"');
});

test('/implement never breaks: no self-approval over an interface change (AC4)', () => {
  const planted = '**Never breaks:** it asks its questions once, at the one plan gate.';
  assert.ok(!/never approves itself over an interface change/.test(flat(planted)), 'planted Never breaks without the promise is rejected');
  const block = interfaceOf(REPO_ROOT, 'skills/implement');
  const never = flat((block.match(/\*\*Never breaks:\*\*[\s\S]*$/) || [''])[0]);
  assert.ok(never.length > 200, 'companion: the Never breaks part was read');
  assert.ok(/never approves itself over an interface change/.test(never), 'Never breaks says the gate never approves itself over an interface change');
  assert.ok(/--autonomous` included/.test(never), 'and says `--autonomous` (in backticks, as approved) is included');
  assert.ok(!/never approves itself over an interface change/.test(flat('**Never breaks:** it asks its questions once, at the one plan gate. --autonomous included.')),
    'companion: a Never breaks line without the interface-change clause is rejected');
});

test('rules/autonomous-mode.md names an interface change as something to ask (AC8)', () => {
  const rule = crlf(fs.readFileSync(path.join(REPO_ROOT, 'rules', 'autonomous-mode.md'), 'utf8'));
  const para = (t) => (t.match(/\*\*What `--autonomous` adds:\*\*[\s\S]*?\n\n/) || [''])[0];
  const planted = '**What `--autonomous` adds:** the plan gate approves itself when it has nothing to ask (no open question).\n\n'
    + 'Pause-anyway triggers: an interface change is always something to ask.\n\n';
  assert.ok(!/interface change/.test(para(planted)), 'planted text with the words in another paragraph is rejected');
  assert.ok(para(rule).length > 100, 'companion: the "What --autonomous adds" paragraph was found');
  assert.ok(/interface change/i.test(para(rule)), 'the "What --autonomous adds" paragraph contains "interface change"');
  assert.ok(/always something to ask/.test(flat(para(rule))), 'and says it is always something to ask');
});

test('README names an interface change in the self-approval rule (Q22, AC4)', () => {
  const readme = crlf(fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8'));
  const bullet = (readme.match(/^- `--autonomous` — fully unattended[^\n]*/m) || [''])[0];
  const para = (readme.match(/\*\*`--autonomous`\*\* is for fully unattended runs[\s\S]*?\n\n/) || [''])[0];
  assert.ok(!/interface change/.test('- `--autonomous` — fully unattended: the plan gate approves itself when it has nothing to ask.'),
    'planted bullet without the words is rejected');
  assert.ok(bullet.length > 50, 'companion: the --autonomous bullet was found');
  assert.ok(para.length > 50, 'companion: the --autonomous section was found');
  assert.ok(/interface change/i.test(bullet), 'the --autonomous bullet names an interface change');
  assert.ok(/interface change/i.test(para), 'the --autonomous section names an interface change');
});
