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
  assert.ok(/six plan checks/i.test(flat(PHASE_1C)), 'Phase 1c says "six plan checks"');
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
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'module-lines.js'), 'check', plan, '--root', dir], { encoding: 'utf8', cwd: dir });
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
// Step 1b holds the rule once; each later step carries the pointer.
const CHECK_RULE = (t) => {
  const s = flat(t);
  return /module-lines\.js" interface[^.]{0,200}must exit 0/.test(s) && /BLOCKED[^.]{0,160}scope-change pause[^.]{0,60}not a relaunch on opus/.test(s);
};
const CHECK_POINTER = (t) => /Interface check: step 1b/.test(flat(t));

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
  assert.ok(!CHECK_POINTER('Run the code job. Set `step=green`.') && !CHECK_RULE('Run the code job. Set `step=green`.'), 'planted step without the clause must be rejected');
  assert.ok(CHECK_RULE(stepOf(LOOP, '1b')), 'step 1b runs module-lines.js interface (exit 0) and sends a BLOCKED on the approved interface to the scope-change pause');
  for (const n of ['2', '4', '5', '6']) {
    const t = stepOf(LOOP, n);
    assert.ok(t.length > 100, `companion: step ${n} was found`);
    assert.ok(CHECK_POINTER(t), `step ${n} points to the interface check in step 1b`);
  }
  assert.ok(/fix[^.]{0,200}Interface check: step 1b|Interface check: step 1b[^.]{0,200}fix/.test(flat(stepOf(LOOP, '5'))), 'step 5 ties the check to the fix job');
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

// ── story #6j2mgpcgg2P3hMMR: every story-builder spawn carries the map and the front doors ──
// rules/modules.md, "What a builder is given". The six places /implement starts a builder (Q11) are found by
// section and anchor, so a spawn worded differently (the Rework fix) is still asserted.

const slice = (t, startRe, endRe) => {
  const m = startRe.exec(t);
  if (!m) return '';
  const rest = t.slice(m.index + m[0].length);
  const e = endRe ? rest.search(endRe) : -1;
  return m[0] + (e === -1 ? rest : rest.slice(0, e));
};
// A text that says the builder's brief carries the front doors (said positively, not "needs no front doors").
const carriesDoors = (t) => {
  const f = flat(t);
  return /front doors/i.test(f) && /\bmap\b/i.test(f)
    && !/\b(?:no|not|never|without|needs no)\b[^.]{0,30}front doors/i.test(f);
};

const PHRASE = "the map and the front doors (**The builder's front doors**)";
const PLACES = [
  ['story loop, step 1b (job interface)', LOOP, /1b\. \*\*Interface first\.?\*\*/, /\n2\. \*\*Tests first/],
  ['story loop, step 2 (job tests)', LOOP, /\n2\. \*\*Tests first\.?\*\*/, /\n3\. \*\*See them red/],
  ['story loop, step 4 (job code)', LOOP, /\n4\. \*\*Code\.?\*\*/, /\n5\. \*\*See them green/],
  ['story loop, step 6 (review fixes)', LOOP, /Judge every finding; the right ones go to `story-builder`/, /\n\s*\n/],
  ['Rework, fix step e', section(SKILL, '## Rework mode'), /\*\*e\. Apply the fixes\.\*\*/, /\n\*\*f\./],
  ['Feature panel, the fix loop', section(SKILL, '### The Feature panel'), /\n6\. \*\*The fix loop\.\*\*/, /\n7\. /],
  ['Prove it, fixes after a failure', section(SKILL, '### Prove it'), /\n7\. \*\*On a failure, diagnose from evidence\.\*\*/, /\n8\. /],
  ['story loop, step 6 (rounds 4-5)', LOOP, /Rounds 4–5:/, /\n\s*\n/],
  ['Phase 3, fix what the findings land on', section(SKILL, '## Phase 3'), /\*\*Fix what the findings land on\.\*\*/, /\n\s*\n/],
  ['Phase 3, e2e gate fixes', section(SKILL, '## Phase 3'), /\*\*e2e goal gate/, /\n\s*\n/],
];

test('every story-builder spawn carries the front doors (AC2, AC3)', () => {
  const planted = 'go, word for word, to `story-builder` (job `fix`, model: `sonnet`), test first. The builder needs no front doors and is given no map.';
  assert.ok(!carriesDoors(planted), 'planted spawn that denies the front doors is rejected');
  assert.ok(!carriesDoors('go to `story-builder` (job `fix`) with the failing lines.'), 'planted spawn that never mentions them is rejected');
  assert.ok(carriesDoors('the brief carries the map and the front doors'), 'the check accepts the positive claim');
  for (const [name, scope, startRe, endRe] of PLACES) {
    const p = slice(scope, startRe, endRe);
    assert.ok(p.length > 80 && /story-builder/.test(p), `companion: the spawn paragraph was found, and it spawns story-builder: ${name}`);
    assert.ok(carriesDoors(p), `the spawn paragraph names the map and the front doors: ${name}`);
    assert.ok(flat(p).includes(PHRASE), `the spawn uses the one shared phrase and points at the section: ${name}`);
  }
  assert.ok(!flat('with the map and the front doors of the modules.').includes(PHRASE), 'planted free wording without the pointer is rejected');
});

test('the three fix sites with no plan story compute the doors with front-doors --files (AC2)', () => {
  const sites = PLACES.filter(([n]) => /^(Rework|Feature panel|Prove it)/.test(n));
  assert.strictEqual(sites.length, 3, 'companion: the three sites were found');
  assert.ok(!/front-doors --(?:files|paths-file)/.test('the map and the front doors (the modules the changed files belong to)'), 'planted hand-assembly names no command');
  for (const [name, scope, startRe, endRe] of sites) {
    assert.ok(/front-doors --(?:files|paths-file)/.test(slice(scope, startRe, endRe)), `names the command: ${name}`);
  }
  const sec = slice(LOOP, /\*\*The builder's front doors\.?\*\*/, /\n\d+\. \*\*|\n#{2,3} /);
  assert.ok(/front-doors --(?:files|paths-file)/.test(sec) && /no plan story|no single plan story|without a plan story/i.test(flat(sec)), 'the section says what to run for a site without a plan story');
  assert.ok(/Every `story-builder` brief carries them, and each call site points back here/.test(flat(sec)), 'the long enumeration is replaced by one sentence');
  assert.ok(!/steps 1b, 2, 4, 5 and 6 below/.test(flat(sec)), 'the enumeration of sites is gone');
  assert.ok(/neighbours' blocks|large brief/i.test(flat(sec)), 'the section says a story touching /implement gives a large brief');
});

test('rounds 4-5 relaunch the reviewer with the map path (AC2)', () => {
  const r = flat(slice(LOOP, /Rounds 4–5:/, /\n\s*\n/));
  assert.ok(!/map path/.test(flat('Rounds 4–5: relaunch `story-builder` and a `story-reviewer` Re-review (model: `opus`).')), 'planted text without the map path is rejected');
  assert.ok(/story-reviewer/.test(r) && /map path/.test(r), 'the Re-review in rounds 4-5 carries the map path');
});

test('the executor-state sections that stay and the template name ## Interface gaps (AC3)', () => {
  const stays = flat(slice(SKILL, /\*\*1\. Saved state/, /\n```\n/));
  assert.ok(!/## Interface gaps/.test('the `## Red evidence` and `## Red files` lines and any `sign-off:` lines below them stay'), 'planted list without it is rejected');
  assert.ok(/## Interface gaps/.test(stays), 'the list of sections that stay names ## Interface gaps');
  const tpl = slice(SKILL, /# Executor state — story <id>/, /\n```\n/);
  assert.ok(/## Interface gaps\n\n- <module>: /.test(tpl), 'the template holds an ## Interface gaps section with its line shape');
});

test('Rework keeps an Interface gap inline and hands it to the push step (AC3)', () => {
  const e = flat(slice(section(SKILL, '## Rework mode'), /\*\*e\. Apply the fixes\.\*\*/, /\n\*\*f\./));
  assert.ok(!/Interface gap/.test('keep the decisions log inline in the conversation'), 'planted text without the gap is rejected');
  assert.ok(/Interface gap/.test(e) && /inline/.test(e.slice(e.indexOf('Interface gap'))), 'an Interface gap is kept inline');
  assert.ok(/Interface gap[^.]*\(g\)|\(g\)[^.]*Interface gap/.test(e) || /Interface gap[\s\S]{0,200}push\/PR-update step/.test(e), 'and handed to the push/PR-update step');
});

test('the story loop computes the front doors with module-lines.js front-doors (AC2)', () => {
  const sec = slice(LOOP, /\*\*The builder's front doors\.?\*\*/, /\n\d+\. \*\*|\n#{2,3} /);
  assert.ok(!/front-doors/.test('The session assembles the Interface blocks from memory.'), 'planted hand-assembly has no command');
  assert.ok(sec.length > 150, 'companion: the section "The builder\'s front doors" was found in the story loop');
  const cmd = fences(sec).find((b) => /bin\/module-lines\.js" front-doors/.test(b)) || '';
  assert.ok(cmd, 'a bash fence runs module-lines.js front-doors');
  assert.ok(/--story/.test(cmd) && /--context/.test(cmd) && /CONTEXT\.md/.test(cmd), 'with --story and --context <work folder>/CONTEXT.md');
  assert.ok(/`Map:`/.test(sec) && /`Front doors:`/.test(sec), 'its output goes into the brief as Map: and Front doors:');
  assert.ok(/no architecture map|no CONTEXT\.md/.test(sec), 'no map is a notice in the brief, not a stop (Q13)');
});

test('every story-reviewer brief carries the map path (AC2)', () => {
  const mapped = (t) => /story-reviewer/.test(t) && /\bmap path\b|path of `?CONTEXT\.md`?/i.test(flat(t))
    && !/\b(?:no|not|never|without)\b[^.]{0,30}map path/i.test(flat(t));
  assert.ok(!mapped('two `story-reviewer` calls in one message, without the map path.'), 'planted denial is rejected');
  const sec = slice(LOOP, /\*\*The builder's front doors\.?\*\*/, /\n\d+\. \*\*|\n#{2,3} /);
  assert.ok(sec.length > 150, 'companion: the front doors section was found');
  assert.ok(mapped(sec), 'the front doors section says every story-reviewer brief carries the map path');
  const review = slice(LOOP, /\n6\. \*\*Review\.?\*\*/, /\n7\. \*\*/);
  assert.ok(/story-reviewer/.test(review), 'companion: the Review step was found');
  assert.ok(/\bmap\b/i.test(flat(review)), 'the Review step names the map for its reviewers');
});

test('the session keeps Interface gaps in executor-state.md (AC3)', () => {
  const keeps = (t) => /executor-state\.md/.test(t) && /## Interface gaps/.test(t);
  assert.ok(!keeps('A builder concern goes to the decisions log.'), 'planted text without the section is rejected');
  const handling = chunks(SKILL).filter((c) => /Interface gap/.test(c) && /DONE_WITH_CONCERNS/.test(c));
  assert.ok(handling.length > 0, 'companion: SKILL.md has a chunk that handles a builder\'s Interface gap report');
  assert.ok(handling.some(keeps), 'a chunk appends the gap to executor-state.md under ## Interface gaps');
  assert.ok(handling.some((c) => /- <module>: <what/.test(c)), 'as `- <module>: <what its Interface lacked>`');
  const outputs = (interfaceOf(REPO_ROOT, 'skills/implement').match(/\*\*Outputs:\*\*[^\n]*/) || [''])[0];
  assert.ok(outputs.length > 100, 'companion: the Outputs line of the Interface block was found');
  assert.ok(/## Interface gaps/.test(outputs), 'the Interface block\'s Outputs names ## Interface gaps');
});

// Every front-doors command names the work folder (--root) and its CONTEXT.md (--context); a Feature
// session runs from the home folder, so an omitted --root reads the Interface blocks from main.
const FRONT_DOORS = /front-doors (?:--files|--paths-file|<plan>) [^`\n]+/g;
const namesRoot = (c) => /--root\s+(?:<[^>]*>|\S)+/.test(c) && /--context\s+(?:<[^>]*>|[^\s<])*CONTEXT\.md/.test(c);

test('every front-doors command in SKILL.md passes --root and --context (Feature worktree in a Feature)', () => {
  const cmds = SKILL.match(FRONT_DOORS) || [];
  // 4, not 5: d09000d turned the Rework spawn's own inline command into a pointer ("run as defined there"), so the
  // full commands are the story loop's (--files-less plan form and --paths-file), and the two Feature fix sites.
  assert.ok(cmds.length >= 4, 'companion: the front-doors commands were found, got ' + cmds.length);
  for (const c of cmds) assert.ok(namesRoot(c), 'front-doors command lacks --root/--context: ' + c);
  const feature = cmds.filter((c) => /<feature-worktree>/.test(c));
  assert.ok(feature.length >= 2, 'the Feature panel fix loop and Prove it name "<feature-worktree>" as --root');
  assert.ok(!namesRoot('front-doors --files <the changed paths>'), 'companion: planted text without them is rejected');
});

// ── story #6j2mgppXMMv3Rqv2: a build that touches an unlisted module stops the story (rules/modules.md [L137]) ──

const runsTouched = (t) => /module-lines\.js" touched/.test(t);
// The chunks of a text that run the touched check.
const touchedChunks = (t) => chunks(t).filter((c) => /module-lines\.js" touched/.test(c));
const stopsAsScopeChange = (t) => /scope change/i.test(t) && /\bstop/i.test(flat(t))
  && !/never stops|does not stop|not a stop|only logged|logs? it and (?:goes|carries) on/i.test(flat(t));

test('the story loop stops on an unlisted module before review (AC1, AC2)', () => {
  const planted = 'Run module-lines.js touched and log what it prints, then go on to the review. It is not a stop.';
  assert.ok(!(runsTouched(planted) && stopsAsScopeChange(planted)), 'planted text that logs and goes on is rejected');
  assert.ok(LOOP.length > 1000, 'companion: the story loop was found');
  const hits = touchedChunks(LOOP);
  assert.ok(hits.length >= 1, 'the story loop runs module-lines.js touched');
  const all = flat(hits.join(' '));
  assert.ok(/--story/.test(all) && /--context/.test(all) && /CONTEXT\.md/.test(all), 'with --story and --context <work folder>/CONTEXT.md');
  assert.ok(/tree-baseline/.test(all), 'on the paths changed since .tree-baseline, not on the plan\'s Files list');
  assert.ok(!/(?:on|for) the plan'?s? `?\*?\*?Files/i.test(all), 'never run on the plan\'s Files list');
  assert.ok(/unlisted/.test(all), 'each unlisted line is reported');
  assert.ok(stopsAsScopeChange(all), 'a hit is the scope change pause: it stops the story');
  assert.ok(/before (?:its |the )?review/i.test(all), 'and stops it before the review');
});

const afterTests = (t) => /tests step|step 2|after the tests/i.test(t);

test('the unlisted-module check runs after the tests step, the code step and every fix (AC1, AC2, Q15)', () => {
  const all = flat(touchedChunks(LOOP).join(' '));
  assert.ok(all.length > 100, 'companion: the touched chunks were found');
  assert.ok(afterTests(all), 'after the tests step');
  assert.ok(/code step|step 4|after the code/i.test(all), 'after the code step');
  assert.ok(/every fix|each fix|after a fix/i.test(all), 'after every fix');
  assert.ok(!afterTests('Run it only after the code step and every fix.'), 'companion: planted wording that skips the tests step is rejected');
});

test('an unlisted module is never self-answered, in any mode (AC2, Q15)', () => {
  const planted = 'An unlisted module is a reversible call: take the recommended option and log it.';
  const never = (t) => /scope change/i.test(t) && /never self-answer|not self-answer|never answered by the run/i.test(flat(t));
  assert.ok(!never(planted), 'planted self-answer text is rejected');
  const all = flat(touchedChunks(LOOP).join(' '));
  assert.ok(never(all), 'the touched check says it is never self-answered');
  assert.ok(/keep|undo/i.test(all), 'the person is asked to keep or undo the change');
});

test('the unlisted-module pause says what keep and undo do (AC2)', () => {
  const undoes = (t) => /\bundo\b/i.test(t) && /worktree\.js/.test(t) && /restore before retrying/i.test(t) && /only the flagged paths/i.test(t) && /(?:run|runs) the step again/i.test(t);
  const keeps = (t) => /\bkeep\b/i.test(t) && /add the module to the story's \*\*Modules touched\*\* line/i.test(t) && /decisions-log/.test(t);
  const planted = 'The person is asked to keep or undo the change. The story goes on only on their word.';
  assert.ok(!undoes(planted) && !keeps(planted), 'planted text with no outcome is rejected');
  const all = flat(touchedChunks(LOOP).join(' '));
  assert.ok(undoes(all), 'undo restores only the flagged paths through worktree.js and runs the step again');
  assert.ok(keeps(all), 'keep adds the module to Modules touched and logs a decisions-log line');
});

test('the stray-files check names the unlisted-module check next to it (AC1)', () => {
  const sec = slice(SKILL, /\*\*Stray files\.\*\*/, /\n---\n/);
  const names = (t) => /module-lines\.js|unlisted-module check/i.test(t);
  assert.ok(!names('Stray files: compare git status with the baseline. Any unlisted module in the tree is noted.'), 'planted text without the check is rejected');
  assert.ok(sec.length > 200, 'companion: the Stray files paragraph was found');
  assert.ok(names(sec), 'it names the touched check next to the stray-file check');
});

test('the Interface Never breaks names the unlisted-module stop (AC1, AC2)', () => {
  const never = (t) => (t.match(/\*\*Never breaks:\*\*[^\n]*/) || [''])[0];
  const stops = (t) => /Modules touched/.test(t) && /scope change/i.test(t) && /\bstops?\b/i.test(t);
  assert.ok(!stops(never('**Never breaks:** it never pushes to main. A build may touch any module.')), 'planted line without it is rejected');
  const line = never(interfaceOf(REPO_ROOT, 'skills/implement'));
  assert.ok(line.length > 300, 'companion: the Never breaks line was found');
  assert.ok(stops(line), 'Never breaks says a build touching a module Modules touched does not list stops the story as a scope change');
});

// ── story #6j2mgpx7844x8HgR: the pre-PR step keeps the map and the front doors current ──

const FEATURE_PR = section(SKILL, '### The Feature\'s PR');
const PHASE_3 = section(SKILL, '## Phase 3');
const freshStep = (t) => (t.match(/\n\d+b?\. \*\*Docs fresh\.\*\*[\s\S]*?(?=\n\d+b?\. \*\*|\n\*\*Per story|$)/) || [''])[0];

test('the story loop runs the docs freshness job before the commit (AC1)', () => {
  const before = (t) => { const a = t.indexOf('**Docs fresh.**'); const b = t.indexOf('**Commit.**'); return a > -1 && b > -1 && a < b; };
  const planted = '7. **Commit.** Stage the paths.\n8. **Docs fresh.** Run mode: freshness after the commit.\n';
  assert.ok(!before(planted), 'planted freshness step after the commit is rejected');
  assert.ok(LOOP.length > 2000, 'companion: the story loop was found');
  assert.ok(before(LOOP), '"**Docs fresh.**" comes before "**Commit.**" in the story loop');
  const s = flat(freshStep(LOOP));
  assert.ok(/story-pr-agent/.test(s) && /mode: freshness/.test(s), 'the step spawns story-pr-agent with mode: freshness');
  assert.ok(/Interface gaps/.test(s), 'the step passes the story\'s ## Interface gaps');
  assert.ok(/the story's own commit|same commit/i.test(s), 'its edits land in the story\'s own commit');
});

test('the Feature PR runs the docs freshness job (AC2)', () => {
  const runs = (t) => { const f = flat(t); const i = f.search(/story-pr-agent[^.]{0,200}mode: freshness|mode: freshness[^.]{0,200}story-pr-agent/); const b = f.indexOf('Build the PR body'); return i > -1 && b > -1 && i < b; };
  const planted = '### The Feature\'s PR\n\n1. Build the PR body. There is no story-pr-agent step in a Feature.\n';
  assert.ok(!runs(planted), 'planted text with no freshness job is rejected');
  assert.ok(FEATURE_PR.length > 1000, 'companion: The Feature\'s PR was found');
  assert.ok(runs(FEATURE_PR), 'the Feature PR names story-pr-agent with mode: freshness before the PR body is built');
  assert.ok(/docs:/.test(FEATURE_PR) && /late fix/i.test(FEATURE_PR), 'a late find is one docs: commit named in the PR body as a late fix');
});

test('an Interface gap is registered as a tracker item with its id in the PR body (AC2, AC6)', () => {
  const registers = (t) => { const f = flat(t); return /TRACKER_ITEM_TYPE=Task/.test(f) && /"deferred"/.test(f) && /tracker-helper/.test(f) && /\bid\b/.test(f) && /PR body/.test(f); };
  assert.ok(!registers('Each Interface gap is mentioned as a sentence in the PR body.'), 'planted prose-only gap is rejected');
  const s = freshStep(LOOP);
  assert.ok(s.length > 200, 'companion: the Docs fresh step was found');
  assert.ok(registers(s), 'each Interface gap is registered with TRACKER_ITEM_TYPE=Task and "deferred" through tracker-helper and named by id in the PR body');
});

test('Phase 3\'s story-pr-agent brief passes the Interface gaps (AC4)', () => {
  const passes = (t) => /story-pr-agent[\s\S]{0,1500}Interface gaps/.test(t);
  assert.ok(!passes('Spawn story-pr-agent with the story id and the criteria.'), 'planted brief without the gaps is rejected');
  assert.ok(/story-pr-agent/.test(PHASE_3), 'companion: Phase 3 spawns story-pr-agent');
  assert.ok(passes(PHASE_3), 'the brief passes ## Interface gaps');
});

// ── story #6j2mgpx7844x8HgR: review fixes to the docs freshness job ──

const commitStep = (t) => (t.match(/\n7\. \*\*Commit\.\*\*[\s\S]*?(?=\n\*\*The unlisted-module check)/) || [''])[0];
const RESUME_COMMIT = (SKILL.match(/\n- `commit` →[^\n]*\n[^\n]*/) || [''])[0];

test('fix 1: step 7 stages the paths the freshness job changed (6b)', () => {
  const stages = (t) => /Docs fresh|\b6b\b/.test(flat(commitStep(t))) && /path set|union/.test(flat(commitStep(t)));
  assert.ok(!stages('\n7. **Commit.** Stage the union of the paths the builders reported.\n**The unlisted-module check'), 'planted step 7 without 6b paths is rejected');
  assert.ok(commitStep(LOOP).length > 500, 'companion: step 7 was found');
  assert.ok(stages(LOOP), 'step 7 stages the paths 6b produced');
  const f = flat(freshStep(LOOP));
  assert.ok(/tree-baseline/.test(f) && /(?:the )story's path set/.test(f), '6b adds the paths changed since .tree-baseline to the story\'s path set');
});

test('fix 2: the freshness job edits only CONTEXT.md and Modules touched, then the unlisted check runs (6b)', () => {
  const f = flat(freshStep(LOOP));
  const limits = (t) => /only `CONTEXT\.md` and the `## Interface` blocks of the modules in the story's \*\*Modules touched\*\*/.test(flat(t));
  assert.ok(!limits('It edits CONTEXT.md and any Interface block.'), 'planted text is rejected');
  assert.ok(limits(f), '6b limits edits to CONTEXT.md and the Modules touched blocks');
  assert.ok(/`Interface gap:`[^.]*never written/.test(f), '6b reports a change to any other module as an Interface gap, never written');
  assert.ok(/module-lines\.js" touched|unlisted-module check/.test(f), '6b runs the unlisted-module check after the job');
  assert.ok(/scope.change/i.test(f), 'a hit is the scope-change pause');
});

test('fix 3: approved Interface files are read-only to the freshness job (6b)', () => {
  const f = flat(freshStep(LOOP));
  const readOnly = (t) => /## Interface files/.test(t) && /read-only/.test(t);
  assert.ok(!readOnly('The job may edit any block.'), 'planted text is rejected');
  assert.ok(readOnly(f), '6b says the blocks listed in ## Interface files are read-only');
  assert.ok(/module-lines\.js" interface/.test(f) && /non-zero/.test(f), '6b runs module-lines.js interface after the job; non-zero is a stop');
});

test('fix 4: every Interface block edit by the freshness job gets a decisions-log line (6b)', () => {
  const f = flat(freshStep(LOOP));
  const logs = (t) => /#<sid>: freshness edited <module> Interface: <part>/.test(flat(t));
  assert.ok(!logs('The session logs nothing.'), 'planted text is rejected');
  assert.ok(logs(f), '6b appends one decisions-log line per block edit');
  assert.ok(/git diff/.test(f), '6b reads git diff of each block the job touched');
});

test('fix 5: the freshness job is safe to run twice and step 7 runs it first on resume (6b, resume)', () => {
  const f = flat(freshStep(LOOP));
  const twice = (t) => /safe to run twice/.test(flat(t));
  assert.ok(!twice('Run it once.'), 'planted text is rejected');
  assert.ok(twice(f), '6b says it is safe to run twice');
  assert.ok(/runs 6b first/.test(flat(commitStep(LOOP))), 'step 7 runs 6b first when its report is not yet recorded');
  assert.ok(/6b/.test(flat(RESUME_COMMIT)) && RESUME_COMMIT.length > 50, 'the resume list line for commit names 6b');
});

test('fix 6: BLOCKED from the freshness job is routed per rules/agent-handoff.md with a restore (6b, Feature PR)', () => {
  const f = flat(freshStep(LOOP));
  assert.ok(!/is a pause, not a deferral/.test('x') && /is a pause, not a deferral/.test('A BLOCKED is a pause, not a deferral.'), 'check can fail: the old wording is detectable');
  assert.ok(!/is a pause, not a deferral/.test(f), '6b no longer says BLOCKED is a pause, not a deferral');
  assert.ok(/rules\/agent-handoff\.md/.test(f), '6b routes BLOCKED per rules/agent-handoff.md');
  assert.ok(/restore before retrying/.test(f) && /worktree\.js/.test(f), '6b puts back CONTEXT.md and Interface edits through worktree.js before relaunching');
  assert.ok(/contradiction/.test(f), 'a second BLOCKED or a ship-test Yes is the contradiction pause');
  assert.ok(/rules\/agent-handoff\.md/.test(flat(FEATURE_PR)), 'the Feature PR freshness step routes BLOCKED the same way');
});

test('fix 7: Phase 3 passes the done freshness check and the session commits a late find as one docs: commit (Phase 3, Feature PR)', () => {
  const p = flat(PHASE_3);
  const docsCommit = (t) => /`docs:` commit/.test(flat(t)) && /diff --cached/.test(flat(t));
  assert.ok(!docsCommit('Anything it finds is left uncommitted.'), 'planted text is rejected');
  assert.ok(/freshness check is done/.test(p), 'the Phase 3 brief says the freshness check is done');
  assert.ok(docsCommit(p), 'Phase 3: a late find is one docs: commit, staged by path, diff --cached holding only those paths');
  assert.ok(/diff --cached/.test(flat(FEATURE_PR)), 'the Feature PR late fix states the same staging rule');
});

test('fix 8: registered gap ids are saved as `- <module>: <gap> | #<id>` and passed on (6b, Feature PR, Phase 3)', () => {
  const f = flat(freshStep(LOOP));
  const line = '- <module>: <gap> | #<id>';
  assert.ok(!f.includes('x' + line), 'check can fail');
  assert.ok(f.includes(line) && /## Interface gaps/.test(f), '6b writes the id under ## Interface gaps');
  assert.ok(/never registers a line that carries an id/.test(f), '6b never registers a line that already has an id');
  assert.ok(/\| #<id>/.test(flat(FEATURE_PR)), 'the Feature PR brief passes the lines with their ids');
  assert.ok(/\| #<id>/.test(flat(PHASE_3)), 'the Phase 3 brief passes the lines with their ids');
});

test('fix 9: --no-ship stages nothing and registers nothing in 6b', () => {
  const f = flat(freshStep(LOOP));
  const stagesUnless = (t) => /unless `--no-ship`/.test(flat(t));
  const registersNone = (t) => /no tracker item is registered/.test(flat(t));
  assert.ok(!stagesUnless('Stage the edits.') && !registersNone('Register each gap.'), 'planted text is rejected');
  assert.ok(stagesUnless(f), '6b stages unless --no-ship');
  assert.ok(registersNone(f), 'under --no-ship no tracker item is registered; gaps are listed in the report');
});

test('fix 10: 6b registers through .claude/trackers with temp files, "$(cat <file>)" and no inline heredoc', () => {
  const f = flat(freshStep(LOOP));
  assert.ok(!/\.claude\/trackers\/active\/create-issue\.sh/.test('bash trackers/active/create-issue.sh'), 'planted bare path is rejected');
  assert.ok(/\.claude\/trackers\/active\/create-issue\.sh/.test(f), '6b uses .claude/trackers/active/create-issue.sh');
  assert.ok(/temp files/.test(f) && /"\$\(cat <file>\)"/.test(f) && /never[^.]{0,80}inline heredoc/i.test(f), '6b writes title and body to temp files, passed as "$(cat <file>)", never inline and never in an inline heredoc');
  assert.ok(/tracker-helper/.test(f) && /haiku/.test(f), 'through tracker-helper, model haiku');
});

test('fix 11: the Feature PR and Phase 3 freshness briefs pass the Modules touched and the Interface files (6b, Feature PR, Phase 3)', () => {
  const passes = (t) => { const f = flat(t); return /Modules touched/.test(f) && /## Interface files/.test(f) && /read-only/.test(f); };
  assert.ok(!passes('Spawn story-pr-agent with mode: freshness, the diff and the Interface gaps.'), 'planted brief without them is rejected');
  assert.ok(passes(flat(FEATURE_PR).slice(flat(FEATURE_PR).indexOf('mode: freshness'), flat(FEATURE_PR).indexOf('Build the PR body'))), 'the Feature PR freshness brief passes every story\'s Modules touched and the Interface files, read-only');
  assert.ok(/every story's \*\*Modules touched\*\*/.test(flat(FEATURE_PR)), 'the Feature PR passes every story\'s Modules touched line');
  const brief = flat(PHASE_3).slice(flat(PHASE_3).indexOf('Spawn a **`story-pr-agent`**'));
  assert.ok(passes(brief), 'the Phase 3 brief passes the story\'s Modules touched and the Interface files, read-only');
});

// ── Feature panel fixes, part 1: baselines, heredocs, paths, authorization, accuracy ──

const strayCommands = (t) => [...t.matchAll(/[^\n`]*status --porcelain\s*\|\s*grep -Fxv[^\n`]*/g)].map((m) => m[0]);
const inWorkFolder = (c) => /git -C "<work folder>" status --porcelain/.test(c);

// Superseded by 'the startup command no longer writes the baseline; step 1 does, in both modes' (below): the old test
// pinned a Feature-only baseline at step 1 and "a standalone run keeps its startup baseline", which d09000d got wrong.
test('every stray-file, touched and 6b path command reads the work folder and stops on a missing baseline (architecture, BLOCK)', () => {
  const planted = 'git status --porcelain | grep -Fxv -f "tasks/stories/<id>/.tree-baseline"';
  assert.ok(strayCommands(planted).length === 1 && !inWorkFolder(strayCommands(planted)[0]), 'planted command with no -C is found and rejected');
  const cmds = strayCommands(SKILL);
  assert.ok(cmds.length >= 1, 'companion: the stray-file command was found');
  for (const c of cmds) assert.ok(inWorkFolder(c), 'the command names the work folder with git -C: ' + c.trim());
  const stop = (t) => /missing[^.]{0,80}baseline[^.]{0,120}\bstop\b[^.]{0,80}never an empty list/i.test(flat(t)) || /baseline[^.]{0,80}missing[^.]{0,120}\bstop\b[^.]{0,80}never an empty list/i.test(flat(t));
  assert.ok(!stop('Compare against the baseline.'), 'planted text without the stop is rejected');
  const strayPara = slice(SKILL, /\*\*Stray files\.\*\*/, /\n---\n/);
  const unlisted = slice(SKILL, /\*\*The unlisted-module check\.\*\*/, /\n\n/);
  for (const [name, t] of [['Stray files', strayPara], ['the unlisted-module check', unlisted], ['6b', freshStep(LOOP)]]) {
    assert.ok(t.length > 200, 'companion: found ' + name);
    assert.ok(inWorkFolder(t) || /stray-file command/.test(t), name + ' takes its paths from the work folder');
    assert.ok(stop(t), name + ' says a missing baseline is a stop, never an empty list');
  }
  assert.ok(inWorkFolder(unlisted) && inWorkFolder(freshStep(LOOP)), 'the unlisted check and 6b name the git -C "<work folder>" command themselves');
});

test('no SKILL.md tracker call puts a title or body through an inline heredoc (A03)', () => {
  const bad = (t) => chunks(t).filter((c) => /create-issue\.sh/.test(c) && /heredoc/i.test(c) && !/never[^.]{0,80}inline heredoc/i.test(flat(c)));
  assert.strictEqual(bad('`create-issue.sh <title> <body>`, the title and body passed through single-quoted heredocs').length, 1, 'planted heredoc advice is found');
  assert.deepStrictEqual(bad(SKILL), [], 'no create-issue.sh call mentions a heredoc except to forbid it');
  const calls = chunks(SKILL).filter((c) => /create-issue\.sh <title/.test(c) && /tracker-helper|temp file/i.test(c));
  assert.ok(calls.length >= 4, 'companion: the tracker calls were found, got ' + calls.length);
  for (const c of calls) {
    const f = flat(c);
    assert.ok(/temp files?/.test(f) && /"\$\(cat <file>\)"/.test(f) && /never[^.]{0,80}inline heredoc/i.test(f), 'temp files, "$(cat <file>)", never an inline heredoc: ' + f.slice(0, 120));
  }
});

test('SKILL.md passes changed paths to module-lines.js through --paths-file, never on the command line (A03)', () => {
  const cmdLine = (t) => /module-lines\.js" touched[^\n`]*-- <paths>|front-doors --files <[^>]*path/.test(t);
  assert.ok(cmdLine('module-lines.js" touched <plan> --story <sid> -- <paths>'), 'planted command-line paths are found');
  assert.ok(!cmdLine(SKILL), 'no touched or front-doors command lists the changed paths on the command line');
  const unlisted = flat(slice(SKILL, /\*\*The unlisted-module check\.\*\*/, /\n\n/));
  assert.ok(/touched <plan> --story <sid> --context <work folder>\/CONTEXT\.md --paths-file <file>/.test(unlisted), 'the touched command reads --paths-file');
  assert.ok(/temp file[^.]{0,80}one (?:path )?per line/i.test(unlisted), 'the paths are written one per line to a temp file');
  const doors = flat(slice(LOOP, /\*\*The builder's front doors\.?\*\*/, /\n\d+\. \*\*|\n#{2,3} /));
  assert.ok(/front-doors --paths-file <file>/.test(doors) && /one per line/.test(doors), 'the front doors section computes the changed-file doors with --paths-file');
});

test('6b checks that every hunk of a touched SKILL.md or agent file lies inside its ## Interface block (security)', () => {
  const guards = (t) => { const s = flat(t); return /every hunk[^.]{0,160}(?:SKILL\.md|agent)[^.]{0,200}`## Interface` block/.test(s) && /\bstop/i.test(s.slice(s.search(/every hunk/))) && /CONTEXT\.md[^.]{0,40}(free|any)/.test(s); };
  assert.ok(!guards('6b edits only CONTEXT.md and the Interface blocks.'), 'planted 6b without the hunk check is rejected');
  assert.ok(guards(freshStep(LOOP)), '6b stops on any hunk outside the ## Interface block of a touched SKILL.md or agent file; CONTEXT.md is free');
});

test('the Interface Outputs line names ## Interface files and the optional docs: commit (Q16)', () => {
  const outputs = (interfaceOf(REPO_ROOT, 'skills/implement').match(/\*\*Outputs:\*\*[^\n]*/) || [''])[0];
  const ok = (t) => /## Interface files/.test(t) && /## Interface gaps/.test(t) && /one commit per story/i.test(t) && /`docs:`/.test(t) && !/One commit per story, then the PR\./.test(t);
  assert.ok(!ok('**Outputs:** one `## Interface gaps` section. One commit per story, then the PR.'), 'planted old Outputs is rejected');
  assert.ok(outputs.length > 300, 'companion: the Outputs line was found');
  assert.ok(ok(outputs), 'Outputs names ## Interface files, one commit per story and the optional docs: late-fix commit');
});

test('the interface-check rule is written once, in step 1b; steps 2, 4, 5 and 6 point to it (complexity)', () => {
  const rule = (t) => { const s = flat(t); return /module-lines\.js" interface[^.]{0,200}must exit 0/.test(s) && /BLOCKED[^.]{0,200}scope-change pause[^.]{0,80}not a relaunch on opus/.test(s) && /after the tests step[^.]{0,200}code step[^.]{0,120}every fix/i.test(s); };
  assert.ok(!rule('Run the check.'), 'planted step 1b without the rule is rejected');
  assert.ok(rule(stepOf(LOOP, '1b')), 'step 1b holds the whole rule: the check, exit 0, when it runs, BLOCKED is the scope-change pause not a relaunch on opus');
  assert.strictEqual((flat(LOOP).match(/not a relaunch on opus/g) || []).length, 1, 'the sentence appears once in the story loop');
  for (const n of ['2', '4', '5', '6']) assert.ok(/Interface check: step 1b/.test(stepOf(LOOP, n)), `step ${n} is a pointer: "Interface check: step 1b."`);
  assert.ok(!/BLOCKED on the approved interface/.test(['2', '4', '5', '6'].map((n) => stepOf(LOOP, n)).join('\n')), 'and does not repeat the rule');
});

// ── Second panel review of d09000d ──

// 1. The story's baseline is written by story-loop step 1 in both modes, never at startup, only when absent,
// and before the saved step is set (a crash then leaves a baseline, a resume never overwrites it).
test('the startup command no longer writes the baseline; step 1 does, in both modes (second panel, BLOCK)', () => {
  const startup = section(SKILL, '## Before you start');
  assert.ok(startup.length > 1000, 'companion: the startup section was found');
  const writes = (t) => /status --porcelain\s*>\s*"?[^\s"]*\.tree-baseline/.test(t);
  assert.ok(writes('git status --porcelain > "tasks/stories/<id>/.tree-baseline" 2>/dev/null'), 'companion: a baseline write is detected');
  assert.ok(!writes(startup), 'the startup command does not write .tree-baseline (the story folder does not exist yet)');
  const one = flat(stepOf(LOOP, '1'));
  const base = one.slice(one.indexOf("The story's baseline"));
  assert.ok(base.length > 100, 'companion: step 1 has "The story\'s baseline"');
  assert.ok(/mkdir -p tasks\/stories\/<s?id>/.test(base) && /git -C "<work folder>" status --porcelain > "?tasks\/stories\/<s?id>\/\.tree-baseline/.test(base), 'step 1 writes it with mkdir -p of the story folder and git -C "<work folder>" status --porcelain > .../.tree-baseline, in both modes');
  assert.ok(!/standalone run keeps/i.test(one), 'a standalone run no longer "keeps its startup baseline"');
  assert.ok(/only (?:when|if)[^.]{0,80}(?:absent|missing|does not (?:yet )?exist)/i.test(base), 'it is written only when the file is absent, so a resume never overwrites it');
  const at = (re) => one.search(re);
  assert.ok(at(/\.tree-baseline/) > -1 && at(/\.tree-baseline/) < at(/status=running|step: <first>/), 'the baseline is written BEFORE the saved step is set');
});

// 2. The 6b brief carries everything story-pr-agent's Interface Inputs lists.
test('the 6b brief names the story id, criteria, tracker mode, Modules touched, Interface files and Interface gaps (second panel)', () => {
  const brief = flat(slice(freshStep(LOOP), /Its brief holds:/, /It edits only/));
  assert.ok(brief.length > 100, 'companion: the 6b brief was found');
  const need = { 'story id': /(?:<sid>|story's id|the story id)/i, criteria: /criteria/i, 'tracker mode': /tracker mode/i,
    'Modules touched': /Modules touched/, '## Interface files': /## Interface files/, '## Interface gaps': /## Interface gaps/ };
  for (const [name, re] of Object.entries(need)) assert.ok(re.test(brief), `the 6b brief names ${name}`);
});

// 3. Every progress event progress.js accepts is in SKILL.md's list.
test('the list of progress events names every event progress.js accepts (second panel)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'bin', 'progress.js'), 'utf8');
  const events = [...src.slice(src.indexOf('const EVENTS'), src.indexOf(']);', src.indexOf('const EVENTS'))).matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  assert.ok(events.length >= 10 && events.includes('interface-written'), 'companion: the events were read from progress.js');
  const list = flat((SKILL.match(/Events: `run-started`[\s\S]*?Phases:/) || [''])[0]);
  assert.ok(list.length > 100, 'companion: the Events list was found');
  // tracker-error is documented where the tracker calls are (not in this list), so only the story-flow events are required here.
  for (const e of events.filter((x) => x !== 'tracker-error')) assert.ok(list.includes('`' + e + '`'), `the Events list names \`${e}\``);
});

// 5. The restore wording in "On failure".
test('the restore in the 3-attempt rule says "since the story started" and never puts back the Interface files (second panel)', () => {
  const p = flat(slice(SKILL, /\*\*On failure — the 3-attempt rule\.\*\*/, /\*\*Stray files\.\*\*/));
  assert.ok(p.length > 300, 'companion: the paragraph was found');
  assert.ok(/since the story started/.test(p), 'the paths are the ones changed "since the story started" (its baseline)');
  assert.ok(!/since the\s+run started/.test(p), 'not "since the run started"');
  assert.ok(/never[^.]{0,200}## Interface files|## Interface files[^.]{0,200}never/.test(p), 'a restore never puts back the files listed in ## Interface files');
});

// 6. Tracker and feature-state titles and bodies never go through an inline heredoc.
test('EVERY create-issue.sh call in SKILL.md passes its free text as temp files and "$(cat <file>)" (second panel)', () => {
  const calls = chunks(SKILL).filter((c) => /bash [^\s`]*trackers\/active\/create-issue\.sh/.test(c));
  assert.ok(calls.length >= 5, 'companion: the create-issue.sh calls were found, got ' + calls.length);
  for (const c of calls) {
    const f = flat(c);
    assert.ok(/temp files?/.test(f) && /"\$\(cat <file>\)"/.test(f) && /never[^.]{0,80}inline heredoc/i.test(f), 'temp files, "$(cat <file>)", never an inline heredoc: ' + f.slice(0, 160));
  }
});

test('a title heredoc stays only on the deferred gh pr create commands; feature-state init takes its title from a temp file (second panel)', () => {
  const blocks = [...SKILL.matchAll(/```[a-z]*\n[\s\S]*?```/g)].map((m) => ({ at: m.index, end: m.index + m[0].length, text: m[0] }));
  const heredocs = blocks.filter((b) => /<<'TITLE_END'/.test(b.text));
  assert.ok(heredocs.length >= 2, 'companion: the title heredoc blocks were found, got ' + heredocs.length);
  for (const b of heredocs) assert.ok(/gh pr create/.test(b.text), 'only a gh pr create block (deferred to #6j7JcvR6r7W3WG7R) may use <<\'TITLE_END\': ' + b.text.slice(0, 80));
  const init = blocks.find((b) => /feature-state\.js" init --feature <fid> --title/.test(b.text));
  assert.ok(init, 'companion: the feature-state init command was found');
  assert.ok(/--title "\$\(cat <[^>]*file[^>]*>\)"/.test(init.text), 'the Feature title is passed as "$(cat <file>)" from a temp file');
  const claims = [...SKILL.matchAll(/single-quoted heredoc/g)].filter((m) => {
    const prev = blocks.filter((b) => b.end <= m.index).pop();
    return prev && !/gh pr create/.test(prev.text);
  });
  assert.strictEqual(claims.length, 0, 'no sentence after a non-gh-pr-create command says the title goes in through a single-quoted heredoc');
});

// 8. The reversed rule: a builder may read another module's insides (never edit), finishes, and reports the gap.
const STRICT = /never reads? (?:another|any other|other) module'?s? insides|finish(?:es)? what (?:it|you) can|Interface only\b|you never read another module|stops short/i;

test('SKILL.md: a builder may read another module\'s insides (never edit), finishes the whole job and reports the Interface gap (person\'s ruling)', () => {
  const doors = flat(slice(LOOP, /\*\*The builder's front doors\.?\*\*/, /\n\d+\. \*\*|\n#{2,3} /));
  const rule = (t) => /may read[^.]{0,120}never edit/i.test(t) && /finish(?:es)? the (?:whole )?job/i.test(t) && /DONE_WITH_CONCERNS/.test(t) && /`Interface gap:/.test(t);
  assert.ok(!rule('A builder never reads another module\'s insides: it uses that module\'s Interface only, and finishes what it can.'), 'planted strict text is rejected');
  assert.ok(rule(doors), 'the front doors section: a builder may read (never edit) another module\'s insides, finishes the whole job and reports STATUS: DONE_WITH_CONCERNS with an Interface gap: line');
  assert.ok(STRICT.test('finishes what it can') && !STRICT.test('it finishes the whole job'), 'companion: the strict wording is detected');
  assert.ok(!STRICT.test(flat(SKILL)), 'no SKILL.md sentence says a builder never reads another module\'s insides, uses the Interface only or finishes what it can');
});

test('step 6b lets story-pr-agent add the missing line for a named Interface gap and list it under "Front doors repaired" (person\'s ruling)', () => {
  const s = flat(freshStep(LOOP));
  assert.ok(/(?:may )?add[^.]{0,250}(?:module )?named in an `?Interface gap:`? line[^.]{0,250}(?:missing line|line describing)/i.test(s), '6b: besides Modules touched it may add to the block of a module named in an Interface gap: line the missing line describing what it already does');
  assert.ok(/Front doors repaired/.test(s), '6b: the PR description lists each such edit under "Front doors repaired"');
  assert.ok(/## Interface files/.test(s) && /\| #<id>/.test(s), 'companion: the read-only Interface files and the tracker ids are still there for a gap it cannot repair');
});

test('the files d09000d wrote the strict rule into say the new rule: rules/, root docs, templates, SKILL.md (person\'s ruling)', () => {
  // Each read names its file as a literal, so the boundary check can see it (check 5): rules/, root docs, templates.
  const lf = (t) => t.replace(/\r\n/g, '\n');
  const files = {
    'rules/modules.md': lf(fs.readFileSync(path.join(REPO_ROOT, 'rules', 'modules.md'), 'utf8')),
    'rules/agent-handoff.md': lf(fs.readFileSync(path.join(REPO_ROOT, 'rules', 'agent-handoff.md'), 'utf8')),
    'rules/wave-execution.md': lf(fs.readFileSync(path.join(REPO_ROOT, 'rules', 'wave-execution.md'), 'utf8')),
    'rules/autonomous-mode.md': lf(fs.readFileSync(path.join(REPO_ROOT, 'rules', 'autonomous-mode.md'), 'utf8')),
    'README.md': lf(fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8')),
    'CONTRIBUTING.md': lf(fs.readFileSync(path.join(REPO_ROOT, 'CONTRIBUTING.md'), 'utf8')),
    'ARCHITECTURE.md': lf(fs.readFileSync(path.join(REPO_ROOT, 'ARCHITECTURE.md'), 'utf8')),
    'CONTEXT.md': lf(fs.readFileSync(path.join(REPO_ROOT, 'CONTEXT.md'), 'utf8')),
    'templates/tasks/stories/executor-state.template.md': lf(fs.readFileSync(path.join(REPO_ROOT, 'templates', 'tasks', 'stories', 'executor-state.template.md'), 'utf8')),
    'templates/tasks/stories/plan.template.md': lf(fs.readFileSync(path.join(REPO_ROOT, 'templates', 'tasks', 'stories', 'plan.template.md'), 'utf8')),
    'skills/implement/SKILL.md': SKILL,
  };
  assert.ok(Object.values(files).every((t) => t.length > 200), 'companion: every file was read');
  const hits = Object.keys(files).filter((f) => STRICT.test(flat(files[f])));
  assert.deepStrictEqual(hits, [], 'no file words the builder as never reading another module\'s insides or finishing what it can');
  const builderGiven = flat(slice(files['rules/modules.md'], /## What a builder is given/, /\n## /));
  assert.ok(builderGiven.length > 300, 'companion: "What a builder is given" was found');
  assert.ok(/may read[^.]{0,120}never edit/i.test(builderGiven) && /finish(?:es)?/i.test(builderGiven) && /report/i.test(builderGiven),
    'rules/modules.md "What a builder is given": it may read (never edit) another module\'s insides when the Interface is not enough, finishes, and says so in its report');
  assert.ok(!/reads and edits the insides of the touched modules only/.test(flat(builderGiven)), 'and no longer says it reads the touched modules only');
});

// ── round-3 review: the gap repair, the 6b allow-list, "Front doors repaired" in both PRs, stale sentences ──

const WAVE = fs.readFileSync(path.join(REPO_ROOT, 'rules', 'wave-execution.md'), 'utf8').replace(/\r\n/g, '\n');
const DEFERRALS = fs.readFileSync(path.join(REPO_ROOT, 'rules', 'deferrals.md'), 'utf8').replace(/\r\n/g, '\n');

test('round 3, item 1: 6b passes the gap modules to touched and applies the hunk rule to SKILL.md, agent file and README', () => {
  const f = flat(freshStep(LOOP));
  const u = flat(slice(SKILL, /\*\*The unlisted-module check\.\*\*/, /\n\n/));
  const passesGaps = (t) => /touched[^.]{0,300}--gaps/.test(t);
  assert.ok(!passesGaps('Run touched on the paths.'), 'planted text without --gaps is rejected');
  assert.ok(passesGaps(f), '6b passes the gap modules to `touched` with --gaps');
  // Round 4, item 1 (changed): the general check no longer passes --gaps; see the round-4 tests below.
  assert.ok(/README\.md/.test(f) && /SKILL\.md/.test(f) && /agent file/.test(f), 'the hunk rule names SKILL.md, the agent file and a code module\'s README.md');
  assert.ok(/gap module/i.test(f) && /hunk[^.]{0,300}(?:gap module|Interface gap)/i.test(f), 'the hunk rule covers the gap modules\' files too');
  assert.ok(/not unlisted|is not reported|never unlisted/i.test(u + f), 'a gap module\'s Interface-block change is not unlisted');
  assert.ok(/(?:its code|any other path)[^.]{0,200}unlisted|still (?:prints|reports|flags)[^.]{0,80}unlisted/i.test(u + f), 'anything else of it still prints unlisted');
});

test('round 3, item 1: rules/wave-execution.md allows the Interface block of a gap module', () => {
  const allowed = flat(slice(WAVE, /Every \*newly\* changed path/, /\n\n/));
  assert.ok(allowed.length > 200, 'companion: the allowed-paths paragraph was found');
  assert.ok(/## Interface gaps/.test(allowed) && /## Interface/.test(allowed), 'the allowed paths include the ## Interface block of a module in the story\'s ## Interface gaps');
});

test('round 3, item 2: 6b may change only CONTEXT.md and two kinds of Interface file; any other path is a stop', () => {
  const f = flat(freshStep(LOOP));
  const only = (t) => /may change only[^.]{0,500}CONTEXT\.md[^.]{0,500}Modules touched[^.]{0,300}gap/i.test(t);
  assert.ok(!only('It edits CONTEXT.md and the blocks.'), 'planted text is rejected');
  assert.ok(only(f), '6b: the job may change only CONTEXT.md, the Interface file of a module in Modules touched, the Interface file of a gap module');
  assert.ok(/any other path[^.]{0,300}(?:stop|scope.change)[^.]{0,200}never staged/i.test(f), '6b: any other path the job changed is a stop (scope-change pause), never staged');
});

test('round 3, item 3: the Feature PR body has a "Front doors repaired" section from the decisions-log lines', () => {
  const body = flat(slice(FEATURE_PR, /\*\*Build the PR body\*\*/, /\n3\. \*\*Push/));
  assert.ok(body.length > 300, 'companion: the Feature PR body step was found');
  assert.ok(/Front doors repaired/.test(body), 'the Feature PR body has a "Front doors repaired" section');
  assert.ok(/freshness edited <module> Interface/.test(body) && /decisions-log/.test(body), 'drawn from the decisions-log `freshness edited <module> Interface` lines');
});

test('round 3, item 3: the standalone full-PR brief passes the repaired blocks and no longer limits edits to Modules touched', () => {
  const brief = flat(slice(PHASE_3, /Spawn a \*\*`story-pr-agent`\*\*/, /Output the PR preparation report/));
  assert.ok(brief.length > 500, 'companion: the standalone brief was found');
  assert.ok(/Front doors repaired/.test(brief) && /freshness edited/.test(brief), 'the brief passes the repaired blocks (the freshness edited lines)');
  const mt = (brief.match(/- Modules touched:[^]*?(?= - Docs:)/) || [''])[0];
  assert.ok(mt.length > 50, 'companion: the Modules touched item was found');
  assert.ok(!/which blocks it may edit/.test(mt), 'the Modules touched item no longer says those are the only blocks it may edit');
});

test('round 3, item 4: "Stray files" counts changes since the story started, not the run', () => {
  const p = flat(slice(SKILL, /\*\*Stray files\.\*\*/, /\n\n/));
  assert.ok(p.length > 100, 'companion: the Stray files paragraph was found');
  assert.ok(!/since this run started/.test(p), 'no "since this run started"');
  assert.ok(/since the story started/.test(p), 'says "since the story started"');
});

test('round 3, item 4: the events list prints story-started and interface-written in both modes', () => {
  const ev = flat(slice(SKILL, /Events: `run-started`/, /Phases:/));
  assert.ok(ev.length > 100, 'companion: the events list was found');
  assert.ok(!/in a Feature, `story-started`[^.]*`interface-written`/.test(ev), 'story-started and interface-written are not listed under "in a Feature" only');
  assert.ok(/`story-started`/.test(ev) && /`interface-written`/.test(ev), 'companion: both events are still named');
});

test('round 3, item 4: rules/wave-execution.md frames the baseline as the story\'s, keeping its heading', () => {
  assert.ok(/^## The run's starting tree$/m.test(WAVE), 'the heading "The run\'s starting tree" stays');
  const head = flat(WAVE.split('\n').slice(0, 12).join('\n'));
  assert.ok(!/what the run's starting tree is/.test(head) && !/the run's starting tree/.test(head), 'the opening paragraph no longer calls the baseline the run\'s');
  assert.ok(!/already dirty at startup/.test(WAVE), 'no "already dirty at startup"');
  assert.ok(!/is not evidence about this run either way/.test(WAVE), 'no "about this run"');
  assert.ok(/already dirty when the story started/.test(flat(WAVE)), 'says "already dirty when the story started"');
});

test('round 3, item 4: rules/deferrals.md registers with temp files and "$(cat <file>)", not inline text', () => {
  const reg = slice(DEFERRALS, /## Registration/, /\n## What a deferral record/);
  assert.ok(reg.length > 300, 'companion: the Registration section was found');
  assert.ok(!/create-issue\.sh "<title>" "<body>" "deferred"/.test(reg), 'no inline "<title>" "<body>"');
  assert.ok(/create-issue\.sh[^\n]*"\$\(cat <[^>]*file[^>]*>\)"/.test(reg) && /temp file/i.test(reg), 'the call passes "$(cat <file>)" from temp files');
});

// ── round 4 ──

test('round 4, item 1: only step 6b\'s touched call passes --gaps; the general check does not and says why', () => {
  const u = flat(slice(SKILL, /\*\*The unlisted-module check\.\*\*/, /\n\n/));
  assert.ok(u.length > 300, 'companion: the unlisted-module check was found');
  const passes = (t) => /--gaps <[^>]*>/.test(t);
  assert.ok(passes('Run touched with --gaps <the gap modules>.'), 'companion: a planted call that passes --gaps is detected');
  assert.ok(!passes(u), 'the general unlisted-module check does not pass --gaps');
  assert.ok(/never passes? `?--gaps`?|does not pass `?--gaps`?|without `?--gaps`?/i.test(u), 'the general check says it does not pass --gaps');
  assert.ok(/builder never edits a gap module|never edits a gap module/i.test(u) && /6b/.test(u) && /hunk/i.test(u), 'it says a builder never edits a gap module; only the 6b job repairs its block, under the hunk rule');
  assert.ok(!/a change only inside its `## Interface` block/.test(u), 'it no longer claims the script judges "inside its ## Interface block"');
  assert.ok(/--gaps/.test(flat(freshStep(LOOP))), 'companion: step 6b still passes --gaps');
});

test('round 4, item 3: story-started and interface-written print in both modes; story-committed and story-stuck are Feature-only', () => {
  const ev = flat(slice(SKILL, /Events: `run-started`/, /Phases:/));
  assert.ok(ev.length > 100, 'companion: the events list was found');
  assert.ok(/`story-started`[^.]{0,200}`interface-written`[^.]{0,120}(?:both modes|standalone run and a Feature|Feature and a standalone run)/.test(ev), 'story-started and interface-written are said to print in both modes');
  assert.ok(/`story-committed`[^.]{0,80}`story-stuck`[^.]{0,120}(?:Feature only|only in a Feature|Feature-only|in a Feature only)/i.test(ev), 'story-committed and story-stuck are said to be Feature-only');
  assert.ok(!/`story-started`, `story-committed`, `story-stuck` and `interface-written`[^.]*(?:alike)/.test(ev), 'the four are no longer lumped together as "alike"');
});

test('round 4, item 4: "Front doors repaired" draws only the freshness lines of modules in a story\'s ## Interface gaps (Feature PR and standalone brief)', () => {
  const feat = flat(slice(FEATURE_PR, /\*\*Build the PR body\*\*/, /\n3\. \*\*Push/));
  const brief = flat(slice(PHASE_3, /Spawn a \*\*`story-pr-agent`\*\*/, /Output the PR preparation report/));
  const limited = (t) => /Front doors repaired[^.]{0,400}## Interface gaps/.test(t) || /## Interface gaps[^.]{0,400}Front doors repaired/.test(t);
  assert.ok(!limited('a "Front doors repaired" section, drawn from the decisions-log `freshness edited <module> Interface` lines'), 'planted unlimited text is rejected');
  assert.ok(limited(feat), 'Feature PR body: only lines whose module is in a story\'s ## Interface gaps');
  assert.ok(/ordinary|not (?:a )?repairs?|other freshness edits/i.test(feat), 'Feature PR body: ordinary freshness edits to Modules-touched blocks are not repairs');
  const fd = (brief.match(/- Front doors repaired:[^]*?(?= - Docs:)/) || [''])[0];
  assert.ok(fd.length > 50, 'companion: the Front doors repaired item was found');
  assert.ok(/## Interface gaps/.test(fd), 'standalone brief: only the lines whose module is in the story\'s ## Interface gaps');
  assert.ok(/ordinary|not (?:a )?repairs?|other freshness edits/i.test(fd), 'standalone brief: ordinary freshness edits are not repairs');
});

test('round 4, item 5: the Feature-branch docs check names the may-change-only list, the hunk rule, touched --gaps and the freshness edited line', () => {
  const d = flat(slice(FEATURE_PR, /Then the docs check over the whole Feature branch/, /\n2\. \*\*Build the PR body/));
  assert.ok(d.length > 300, 'companion: the Feature docs check was found');
  assert.ok(/may change only/i.test(d) && /CONTEXT\.md/.test(d), 'it names the may-change-only list');
  assert.ok(/hunk rule/i.test(d), 'it names the hunk rule');
  assert.ok(/touched[^.]{0,200}--gaps/.test(d), 'it names `touched --gaps` (the unlisted check of the late commit)');
  assert.ok(/freshness edited <module> Interface/.test(d) && /decisions.log/.test(d), 'it names the `freshness edited` decisions-log line, so its repairs reach "Front doors repaired"');
});

test('the builder\'s front doors cover an app: its four-column map and the README beside each way in (rules/app-modules.md)', () => {
  const start = SKILL.indexOf("**The builder's front doors.**");
  const para = SKILL.slice(start, start + 2500);
  assert.ok(start > 0, 'companion: the front doors paragraph was found');
  assert.ok(para.includes('rules/app-modules.md'), 'it points at rules/app-modules.md');
  assert.ok(/README\.md/.test(para) && /way in/i.test(para), 'an app module\'s Interface is the README.md beside its way in');
});
