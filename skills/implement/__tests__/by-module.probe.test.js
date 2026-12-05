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

// ── story #6j2mgpW6QCh94fc2: the story loop writes the approved Interface first (rules/modules.md, "Interface first") ──

const LOOP = section(SKILL, '## The story loop');
const stepAt = (t, re) => t.search(re);
// An "Interface first" step that comes before "Tests first" and names the job, the step and the progress line.
const interfaceFirst = (t) => {
  const f = flat(t);
  const i = stepAt(t, /\*\*Interface first\.?\*\*/);
  const tf = stepAt(t, /\*\*Tests first\.?\*\*/);
  const body = i > -1 && tf > i ? flat(t.slice(i, tf)) : '';
  return i > -1 && tf > -1 && i < tf && f.length > 0
    && /job `interface`/.test(body) && /step: interface/.test(body) && /event=interface-written/.test(body);
};

test('the story loop writes the approved Interface before the tests step (AC1, AC4)', () => {
  const after = '1. **Start it.** x\n2. **Tests first.** write the tests, job `tests`.\n3. **Interface first.** job `interface`, `step: interface`, `event=interface-written`.\n';
  const absent = '1. **Start it.** x\n2. **Tests first.** write the tests.\n';
  assert.ok(!interfaceFirst(after), 'planted text with the interface step after Tests first must be rejected');
  assert.ok(!interfaceFirst(absent), 'planted text with no interface step must be rejected');
  assert.ok(LOOP.length > 3000, 'companion: the story loop was found');
  assert.ok(stepAt(LOOP, /\*\*Tests first\.\*\*/) > -1, 'companion: the Tests first step was found');
  assert.ok(interfaceFirst(LOOP), 'a step "Interface first." before "Tests first." names job `interface`, `step: interface` and `event=interface-written`');
  const i = flat(LOOP.slice(stepAt(LOOP, /\*\*Interface first\.?\*\*/), stepAt(LOOP, /\*\*Tests first\.?\*\*/)));
  assert.ok(/Interface changes:\*{0,2} is not "none"|not "none"/.test(i), 'the step runs when the story\'s Interface changes line is not "none", not on a flag');
  assert.ok(!/--interface/.test(i), 'no flag switches it on');
  assert.ok(/module-lines\.js" interface/.test(LOOP), 'the step runs module-lines.js interface');
});

test('the steps list has interface before tests (AC1)', () => {
  const stepsLine = (t) => (t.match(/\*\*The steps\*\*[\s\S]*?\n\n/) || [''])[0];
  const ok = (t) => { const s = flat(t); const a = s.indexOf('`interface`'); const b = s.indexOf('`tests`'); return a > -1 && b > -1 && a < b; };
  assert.ok(!ok('**The steps**, in order: `understand`, `goal`, `plan`, then `tests`, `red`, `interface`.\n\n'), 'planted order tests before interface must be rejected');
  assert.ok(!ok('**The steps**, in order: `understand`, `tests`.\n\n'), 'planted list without interface must be rejected');
  assert.ok(stepsLine(SKILL).length > 100, 'companion: The steps paragraph was found');
  assert.ok(ok(stepsLine(SKILL)), 'The steps list has `interface` before `tests`');
  assert.ok(/only with an approved\s+interface change/i.test(flat(stepsLine(SKILL))), 'the list says interface runs only with an approved interface change');
  const resume = flat(section(SKILL, '## Resume mode'));
  assert.ok(/`interface`[^.]{0,250}(again|no-op)/i.test(resume), 'Resume mode says a resume at interface runs the job again');
});

test('an unworkable approved interface is a scope change pause (AC2, AC3, AC5)', () => {
  const planted = 'A builder BLOCKED on the interface is relaunched on opus like any BLOCKED. Nothing else happens.';
  const says = (t) => { const s = flat(t); return /BLOCKED[^.]{0,200}approved interface[^.]{0,200}scope change/i.test(s) || /approved interface[^.]{0,200}BLOCKED[^.]{0,200}scope change/i.test(s); };
  assert.ok(!says(planted), 'planted ordinary-BLOCKED text must be rejected');
  const loop = flat(LOOP);
  assert.ok(says(LOOP), 'the story loop routes a builder BLOCKED on the approved interface to the scope change pause');
  assert.ok(/stays as approved|stays as it was approved/i.test(loop), 'the approved block stays as approved');
  assert.ok(/nothing re-plans it|never re-plan/i.test(loop), 'nothing re-plans it');
  const auto = flat(section(SKILL, '## Autonomous mode'));
  assert.ok(/scope change[^.]{0,300}(approved interface|interface cannot be built|cannot be built)/i.test(auto), 'the Autonomous mode scope change trigger names an unbuildable approved interface');
  const rerun = (t) => /after (the )?(step 4|code)[^.]{0,200}(every|each) fix/i.test(flat(t)) && /module-lines\.js" interface/.test(t);
  assert.ok(!rerun('Run module-lines.js interface once, after the interface job.'), 'planted once-only text must be rejected');
  assert.ok(rerun(LOOP), 'the interface check runs again after the code step and after every fix');
  assert.ok(/non-zero[^.]{0,200}(changed|contract)[^.]{0,100}stop/i.test(loop), 'a non-zero exit is a stop');
});

test('the approved Interface edit is staged before the tests (AC3, AC5)', () => {
  const staged = (t) => {
    const i = stepAt(t, /\*\*Interface first\.?\*\*/);
    const tf = stepAt(t, /\*\*Tests first\.?\*\*/);
    const b = i > -1 && tf > i ? flat(t.slice(i, tf)) : '';
    return /stage[^.]{0,120}by path/i.test(b) && /restore/i.test(b);
  };
  assert.ok(!staged('2. **Interface first.** write it. 3. **Tests first.** stage it later.'), 'planted text without the staging must be rejected');
  assert.ok(staged(LOOP), 'the Interface-first step stages the Interface files by path and says why (the restore)');
  const b = flat(LOOP.slice(stepAt(LOOP, /\*\*Interface first\.?\*\*/), stepAt(LOOP, /\*\*Tests first\.?\*\*/)));
  assert.ok(/interface-written/.test(b) && b.search(/stage/i) < b.search(/event=interface-written/), 'the staging comes before the interface-written line');
});

test('the Never breaks line of /implement says the approved Interface is written first (AC1, AC2)', () => {
  const iface = (SKILL.match(/^## Interface\n[\s\S]*?(?=\n## )/m) || [''])[0];
  const never = flat((iface.match(/\*\*Never breaks:\*\*[\s\S]*?(?=\n\n|$)/) || [''])[0]);
  const holds = (t) => /An approved Interface edit is written first in its story, before its tests, and no later job changes it\./.test(t);
  assert.ok(!holds('Every story is built test first.'), 'planted text without the promise must be rejected');
  assert.ok(never.length > 300, 'companion: the Never breaks line was found');
  assert.ok(holds(never), 'Never breaks says the approved Interface edit is written first and no later job changes it');
  assert.ok(never.indexOf('An approved Interface edit') < never.indexOf('Every story is built test first'), 'it sits before the test-first promise');
});

// ── story #6j2mgpW6QCh94fc2: review fixes (resume, --no-ship, re-check, readability) ──

const stepOf = (t, label) => (t.match(new RegExp('\\n' + label + '\\. \\*\\*[\\s\\S]*?(?=\\n\\d+b?\\. \\*\\*|\\n\\*\\*Per story|$)')) || [''])[0];
const RESUME = section(SKILL, '## Resume mode');
const RESUME_D = (RESUME.match(/\*\*d\. Restore[\s\S]*?(?=\n\*\*e\. )/) || [''])[0];
const RESUME_E = (RESUME.match(/\*\*e\. Re-enter[\s\S]*?(?=\n\*\*f\. )/) || [''])[0];
const RESUME_FEATURE = section(SKILL, '### Resume a Feature');
const CHECK_CLAUSE = (t) => {
  const s = flat(t);
  return /module-lines\.js interface[^.]{0,60}step 1b/.test(s) && /BLOCKED[^.]{0,160}scope-change pause[^.]{0,60}not a relaunch on opus/.test(s);
};

test('step 1 starts a story at step=interface when it has an approved interface change, else tests (fix 1)', () => {
  const planted = '1. **Start it.** In a Feature: `feature-state.js set --feature <fid> --story <sid> status=running step=tests base=x`. In a standalone run: write `step: tests`.\n1b. **Interface first.** x';
  const ok = (t) => {
    const s = flat(stepOf(t, '1'));
    return /step=interface/.test(s) && /step: interface/.test(s) && /step=tests/.test(s) && /step: tests/.test(s)
      && /not "none"/.test(s) && !/status=running step=tests/.test(s) && !/starts at `step=interface`/.test(s);
  };
  assert.ok(!ok(planted), 'planted unconditional step=tests must be rejected');
  assert.ok(stepOf(LOOP, '1').length > 300, 'companion: step 1 was found');
  assert.ok(ok(LOOP), 'step 1 records step=interface / step: interface when Interface changes is not "none", else step=tests');
  const rec = flat((PHASE_1C.match(/write the \*\*step record\*\*[\s\S]*?(?=\n\n)/) || [''])[0]);
  const conditional = (t) => /`step: interface`[^.]{0,200}not "none"|not "none"[^.]{0,200}`step: interface`/.test(t) && /`step: tests`/.test(t);
  assert.ok(!conditional('write the **step record**: `step: tests`, and `run-mode: autonomous`'), 'planted unconditional record must be rejected');
  assert.ok(conditional(rec),
    'the Phase 1c plan-approval step record is step: interface when Interface changes is not "none", else step: tests');
});

test('Resume a Feature lists the interface step (fix 2)', () => {
  const has = (t) => /- `interface` →[^\n]*step 1b/.test(flat(t).replace(/ - `/g, '\n- `'));
  assert.ok(!has('- `tests` → the tests are not finished (step 2).'), 'planted list without interface must be rejected');
  assert.ok(RESUME_FEATURE.length > 1000, 'companion: Resume a Feature was found');
  assert.ok(has(RESUME_FEATURE), 'the per-step list names `interface` → run the interface job again (step 1b)');
  assert.ok(/module-lines\.js interface[^.]{0,40}judges/.test(flat(RESUME_FEATURE)), 'and says module-lines.js interface judges the result');
  assert.ok(RESUME_FEATURE.indexOf('- `interface` →') < RESUME_FEATURE.indexOf('- `tests` →'), 'interface comes before tests');
});

test('Resume mode d restores nothing for interface and names the Interface files list (fix 3, 5)', () => {
  const planted = 'The other steps change no story file before they finish.';
  const ok = (t) => { const s = flat(t); return /`interface`[^.]{0,120}nothing is restored/.test(s) && /verbatim After/.test(s) && /module-lines\.js interface[^.]{0,60}judges/.test(s)
    && !/The other steps change no story file before they finish/.test(s); };
  assert.ok(!ok(planted), 'planted unconditional sentence must be rejected');
  assert.ok(RESUME_D.length > 500, 'companion: Resume mode d was found');
  assert.ok(ok(RESUME_D), 'for `interface` nothing is restored; the job runs again from its verbatim After text; module-lines.js interface judges it');
  const s = flat(RESUME_D);
  assert.ok(/## Interface files/.test(s) && /never restore[^.]{0,120}(listed|in that list|## Interface files)|never restores[^.]{0,120}(listed|## Interface files)/.test(s), 'it never restores a path listed under ## Interface files');
  assert.ok(/interface-file:/.test(flat(RESUME)), 'Resume mode names the interface-file: lines resume-point.js prints');
});

test('Resume mode e counts interface as step 1b, not 2-7 (fix 4)', () => {
  const bad = '`interface` (the job runs again), `tests`, `red` are the loop\'s steps 2–7';
  const ok = (t) => { const s = flat(t); return /steps 1b–7/.test(s) && !/steps 2–7/.test(s); };
  assert.ok(!ok(bad), 'planted 2–7 text must be rejected');
  assert.ok(RESUME_E.length > 300, 'companion: Resume mode e was found');
  assert.ok(ok(RESUME_E), 'the loop steps are named 1b–7');
});

test('--no-ship: the Interface files are not staged, and are recorded in every mode (fix 5)', () => {
  const b = flat(stepOf(LOOP, '1b'));
  const planted = 'Stage the Interface files by path, then print event=interface-written.';
  const ok = (t) => /unless the run is `--no-ship`/.test(t) && /## Interface files/.test(t) && /every mode|also under `--no-ship`|even under `--no-ship`/.test(t);
  assert.ok(!ok(planted), 'planted unconditional staging must be rejected');
  assert.ok(b.length > 300, 'companion: step 1b was found');
  assert.ok(ok(b), 'step 1b stages unless --no-ship and records the paths under ## Interface files in every mode');
  const layout = SKILL.slice(SKILL.indexOf('\n## Red files'), SKILL.indexOf('\n## Red files') + 600);
  assert.ok(/## Interface files/.test(layout), 'the layout block holds ## Interface files next to ## Red files');
});

test('steps 2, 4, 5 and 6 re-check the approved Interface and route BLOCKED to the scope-change pause (fix 6)', () => {
  assert.ok(!CHECK_CLAUSE('Run the code job. Set `step=green`.'), 'planted step without the clause must be rejected');
  for (const n of ['2', '4', '5', '6']) {
    const t = stepOf(LOOP, n);
    assert.ok(t.length > 100, `companion: step ${n} was found`);
    assert.ok(CHECK_CLAUSE(t), `step ${n} runs module-lines.js interface (exit 0) and sends a BLOCKED on the approved interface to the scope-change pause`);
  }
  assert.ok(/fix[^.]{0,200}module-lines\.js interface|module-lines\.js interface[^.]{0,200}fix/.test(flat(stepOf(LOOP, '5'))), 'step 5 ties the check to the fix job');
});

test('step 7 runs the interface check before the cached-path check (fix 7)', () => {
  const ok = (t) => { const a = t.search(/module-lines\.js"? interface/); const b = t.search(/diff --cached --name-only/); return a > -1 && b > -1 && a < b; };
  assert.ok(!ok('Stage the paths. diff --cached --name-only must hold only that story\'s paths.'), 'planted step without the check must be rejected');
  const t = stepOf(LOOP, '7');
  assert.ok(t.length > 500, 'companion: step 7 was found');
  assert.ok(ok(t), 'step 7 runs module-lines.js interface before diff --cached --name-only');
});

test('step 1b is a short list, not one paragraph (fix 8)', () => {
  const short = (t) => { const lines = t.split('\n'); return lines.filter((l) => /^ {3}- /.test(l)).length >= 5 && lines.every((l) => l.length <= 170); };
  const old = '1b. **Interface first.** ' + 'word '.repeat(150) + '\n2. **Tests first.**';
  assert.ok(!short(old), 'planted one-paragraph step must be rejected');
  const t = stepOf(LOOP, '1b');
  assert.ok(t.length > 300, 'companion: step 1b was found');
  assert.ok(short(t), 'step 1b has at least five list items and no line over 170 characters');
});
