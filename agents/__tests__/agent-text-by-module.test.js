'use strict';
// The planner's own text for story #6j2mgpMp6mV4vcRR: it reads the architecture map and the Interface blocks
// before it writes the plan, and its plan format carries the four module lines (rules/modules.md, "The plan
// names the modules"). Reads agents/implement-planner-agent.md, never the dogfood copy under .claude/.

const test = require('node:test');
const assert = require('node:assert');
const { readAgent, flatPlain } = require('./helpers.js');

const PLANNER = readAgent('implement-planner-agent.md');
const LABELS = ['**Modules touched:**', '**Interface changes:**', '**New dependencies:**', '**Never-breaks at risk:**'];

// The text of the level-2 section whose heading starts with `start`; a "## " line inside a code fence
// does not end it.
const sectionOf = (text, start) => {
  const lines = text.split('\n');
  const from = lines.findIndex((l) => l.startsWith(`## ${start}`));
  if (from === -1) return '';
  let fence = false;
  let to = lines.length;
  for (let i = from + 1; i < lines.length; i++) {
    if (lines[i].startsWith('```')) fence = !fence;
    else if (!fence && lines[i].startsWith('## ')) { to = i; break; }
  }
  return lines.slice(from, to).join('\n');
};
const stepIndex = (text, re) => text.search(re);

// The first fenced block of the Plan format section that holds a story section.
const planBlock = (text) => {
  const fmt = sectionOf(text, 'Plan format');
  const blocks = [...fmt.matchAll(/```markdown\n([\s\S]*?)```/g)].map((m) => m[1]);
  return blocks.find((b) => b.includes('## Story #<sid>')) || '';
};
const fourBeforeFiles = (block) => {
  const files = block.indexOf('**Files:**');
  return files > -1 && LABELS.every((l) => { const i = block.indexOf(l); return i > -1 && i < files; });
};

test('planner reads CONTEXT.md and the Interface blocks before writing the plan (AC2, AC12)', () => {
  const planted = '## Step 2b — Read\n\nRead the code.\n\n## Step 4 — Produce\n\n## Step 5 — Save\n\nAfterwards read CONTEXT.md and the ## Interface blocks.\n';
  const check = (t) => {
    const m = t.match(/^## Step 2b[^\n]*\n[\s\S]*?(?=^## )/m);
    const s = m ? flatPlain(m[0]) : '';
    return !!m && t.indexOf(m[0]) < stepIndex(t, /^## Step 4/m)
      && /CONTEXT\.md/.test(s) && /## Interface/.test(s) && /ADRs?/.test(s) && /cite/.test(s);
  };
  assert.ok(!check(planted), 'planted text with the reading after the plan must be rejected');
  assert.ok(PLANNER.length > 2000, 'companion: the planner file was read');
  assert.ok(stepIndex(PLANNER, /^## Step 4/m) > -1, 'companion: Step 4 exists');
  assert.ok(/^## Step 2b — Read the map and the front doors/m.test(PLANNER), 'a "Step 2b — Read the map and the front doors" heading exists');
  assert.ok(check(PLANNER), 'Step 2b sits before Step 4 and names CONTEXT.md, ## Interface and the ADRs they cite');
  const s = flatPlain(sectionOf(PLANNER, 'Step 2b'));
  assert.ok(/Depends on/.test(s), 'the step reads the neighbours through the map\'s Depends on column');
  assert.ok(/no `?CONTEXT\.md`?|without a `?CONTEXT\.md`?|has no `?CONTEXT\.md`?|CONTEXT\.md (is|does) (missing|not exist)/i.test(s), 'the step says what to do with no CONTEXT.md');
});

test('planner plan format has the four module lines before Files (AC1, AC3, AC12)', () => {
  const planted = '```markdown\n## Story #<sid> — t\n\n**Files:**\n- x\n\n**Modules touched:** a\n**Interface changes:** b\n**New dependencies:** c\n**Never-breaks at risk:** d\n```';
  assert.ok(!fourBeforeFiles(planted.replace(/^```markdown\n|```$/g, '')), 'planted lines after Files must be rejected');
  const block = planBlock(PLANNER);
  assert.ok(block.length > 200, 'companion: the Plan format code block was found');
  assert.ok(block.includes('**Files:**'), 'companion: the block holds the Files line');
  assert.ok(fourBeforeFiles(block), 'the four labels all appear inside the code block, before **Files:**');
  assert.ok(/none/.test(block.slice(0, block.indexOf('**Files:**'))), 'the block shows "none" as the way to say no change');
  const fmt = flatPlain(sectionOf(PLANNER, 'Plan format'));
  assert.ok(/"none" is written out/i.test(fmt) && /blank (line )?is rejected/i.test(fmt), 'the bullets say "none" is written out and a blank line is rejected');
  const hard = flatPlain(sectionOf(PLANNER, 'Hard rules'));
  assert.ok(/four module lines/i.test(hard) && /never blank/i.test(hard), 'Hard rules: every story section carries the four module lines, never blank');
});

test('planner Interface names the map and the four lines (AC3, AC12)', () => {
  const block = (PLANNER.match(/^## Interface\n[\s\S]*?(?=^## )/m) || [''])[0];
  assert.ok(block.includes('**Inputs:**') && block.includes('**Outputs:**'), 'companion: the Interface block was read');
  const inputs = (block.match(/\*\*Inputs:\*\*[^\n]*/) || [''])[0];
  const outputs = (block.match(/\*\*Outputs:\*\*[^\n]*/) || [''])[0];
  assert.ok(inputs.includes('CONTEXT.md'), 'Inputs names CONTEXT.md');
  assert.ok(/`## Interface` block/.test(inputs), 'Inputs names the Interface blocks it reads');
  for (const l of LABELS) assert.ok(outputs.includes(l), `Outputs names ${l}`);
});

// ── story #6j2mgpPg5jc5MmF2: the plan format carries the exact before → after of each interface change ──

test('planner plan format has the before → after part (AC1, AC2)', () => {
  const check = (block) => block.includes('**Interface before → after:**') && /^\s*-?\s*Before:/m.test(block) && /^\s*-?\s*After:/m.test(block);
  assert.ok(!check('**Files:**\n- x\n\n**Modules touched:** a\n'), 'planted block without the part is rejected');
  const block = planBlock(PLANNER);
  assert.ok(block.length > 200, 'companion: the Plan format code block was found');
  assert.ok(check(block), 'the Plan format block has **Interface before → after:**, Before: and After:');
  const files = block.indexOf('**Files:**');
  assert.ok(block.indexOf('**Interface before → after:**') < files, 'the part sits before **Files:**, after the four lines');
  const fmt = flatPlain(sectionOf(PLANNER, 'Plan format'));
  assert.ok(/contract text itself|never a summary/i.test(fmt), 'the bullet says it is the contract text itself, never a summary');
  assert.ok(/earlier story'?s After/i.test(fmt), 'the bullet says a later story\'s Before is an earlier story\'s After');
  const outputs = (((PLANNER.match(/^## Interface\n[\s\S]*?(?=^## )/m) || [''])[0]).match(/\*\*Outputs:\*\*[^\n]*/) || [''])[0];
  assert.ok(outputs.includes('**Interface before → after:**'), 'the Interface Outputs names the part');
});

// ── story #6j2mgpW6QCh94fc2: the builder and the approved Interface (rules/modules.md, "Interface first") ──
const BUILDER = readAgent('story-builder.md');
const builderBlock = (t) => (t.match(/^## Interface\n[\s\S]*?(?=^## |^---$)/m) || [''])[0];

test('the builder never changes an approved Interface and reports BLOCKED (AC2, AC3)', () => {
  const never = (t) => (builderBlock(t).match(/\*\*Never breaks:\*\*[^\n]*/) || [''])[0];
  const planted = '## Interface\n\n**Never breaks:** it never stages. It may edit an approved `## Interface` block when the code needs it.\n';
  const holds = (t) => /never changes an approved `?## Interface`? block/.test(flatPlain(never(t))) && /STATUS: BLOCKED/.test(never(t));
  assert.ok(!holds(planted), 'planted text allowing the edit must be rejected');
  assert.ok(never(BUILDER).length > 100, 'companion: the Never breaks line was found');
  assert.ok(holds(BUILDER), 'Never breaks says it never changes an approved block and names STATUS: BLOCKED');
  const inputs = (builderBlock(BUILDER).match(/\*\*Inputs:\*\*[^\n]*/) || [''])[0];
  assert.ok(/the job \(`interface`, `tests`, `code`, `tests then code` or `fix`\)/.test(inputs), 'Inputs lists the job interface');
  assert.ok(/approved after-text/i.test(inputs), 'Inputs names the approved after-text for the job interface');
  const how = flatPlain(sectionOf(BUILDER, 'How you work'));
  assert.ok(/approved interface is the contract/i.test(how), 'How you work calls an approved interface the contract');
  assert.ok(/`?tests`?, `?code`? or `?fix`?[^.]{0,200}(cannot|can not|can.t) be built[^.]{0,120}STATUS: BLOCKED/i.test(how),
    'How you work: for jobs tests, code and fix an interface that cannot be built is STATUS: BLOCKED');
  const brief = flatPlain(sectionOf(BUILDER, 'Your brief gives you'));
  assert.ok(/\*?\*?interface\*?\*?[^.]{0,200}verbatim/i.test(brief) && /nothing else/i.test(brief),
    'the brief section describes job interface: the After lines verbatim, nothing else');
});

// ── story #6j2mgpcgg2P3hMMR: the builder's brief carries the map and the front doors (rules/modules.md,
// "What a builder is given") ──

const REVIEWER = readAgent('story-reviewer.md');
const inputsOf = (t) => (builderBlock(t).match(/\*\*Inputs:\*\*[^\n]*/) || [''])[0];
const NEG = '(?:not|never|no longer|don\'t|do not|without)';
// "read the map before ..." said positively: the verb is not preceded by a negation.
const readsMapFirst = (t) => {
  const f = flatPlain(t);
  return new RegExp(`(?<!${NEG} )\\bread(?:s)? the (?:architecture )?map before (?:working on|you work on|touching|judging|you judge)`, 'i').test(f);
};
const briefHas = (t) => {
  const f = flatPlain(t);
  return /CONTEXT\.md/.test(f) && /## Interface/.test(f) && /depend on/i.test(f) && /used by/i.test(f);
};

test('the builder\'s brief lists the map and the front doors (AC1)', () => {
  const planted = '## Your brief gives you\n\n- The work folder. The builder is given no map and no Interface blocks.\n';
  assert.ok(!briefHas(planted), 'planted brief without the map and the blocks is rejected');
  const brief = sectionOf(BUILDER, 'Your brief gives you');
  assert.ok(brief.length > 200, 'companion: the section was found');
  assert.ok(briefHas(brief), '"Your brief gives you" names CONTEXT.md, the ## Interface blocks, the modules they depend on and those used by');
});

test('the builder reads the map before working on any module (AC1, AC2)', () => {
  assert.ok(!readsMapFirst('You never read the map before working on a module.'), 'planted negation is rejected');
  assert.ok(!readsMapFirst('You may skip the map.'), 'planted text without the claim is rejected');
  assert.ok(readsMapFirst('Read the map before working on any module.'), 'the check accepts the positive claim');
  const brief = sectionOf(BUILDER, 'Your brief gives you');
  assert.ok(brief.length > 200, 'companion: the section was found');
  assert.ok(readsMapFirst(brief), 'the section tells the builder to read the map before working on any module');
  assert.ok(/CONTEXT\.md/.test(inputsOf(BUILDER)), 'the Interface Inputs line names CONTEXT.md');
});

test('the builder reports another module\'s insides as DONE_WITH_CONCERNS (AC3)', () => {
  const gap = (t) => /DONE_WITH_CONCERNS/.test(t) && /^\s*(?:- )?`?Interface gap: <module> — <what[^\n]*/m.test(t);
  assert.ok(!gap('Found: <module> — its Interface lacked a thing'), 'planted Found: line is rejected');
  assert.ok(!gap('STATUS: DONE_WITH_CONCERNS for anything.'), 'planted status without the gap line is rejected');
  const report = sectionOf(BUILDER, 'Your report');
  assert.ok(report.length > 200, 'companion: "Your report" was found');
  assert.ok(gap(report), '"Your report" says DONE_WITH_CONCERNS with an `Interface gap: <module> — <what its Interface lacked>` line');
  const never = (builderBlock(BUILDER).match(/\*\*Never breaks:\*\*[^\n]*/) || [''])[0];
  const insides = (t) => /reads and edits the insides of the touched modules only/i.test(flatPlain(t)) && /through its Interface/i.test(flatPlain(t));
  assert.ok(!insides('It reads and edits the insides of any module it likes.'), 'planted wider reading is rejected');
  assert.ok(insides(never), 'Never breaks: insides of the touched modules only, every other module through its Interface');
  assert.ok(insides(sectionOf(BUILDER, 'How you work')), 'How you work says the same, not only the Interface line');
  const outputs = (builderBlock(BUILDER).match(/\*\*Outputs:\*\*[^\n]*/) || [''])[0];
  assert.ok(/DONE_WITH_CONCERNS/.test(outputs) && /Interface (?:lacked|gap)|what its Interface lacked/i.test(flatPlain(outputs)), 'Outputs names DONE_WITH_CONCERNS and what the Interface lacked');
});

test('the reviewer is given the map path and reads the map before judging (AC2)', () => {
  assert.ok(!readsMapFirst('You never read the map before judging a change.'), 'planted negation is rejected');
  const block = (REVIEWER.match(/^## Interface\n[\s\S]*?(?=^## |^---$)/m) || [''])[0];
  const inputs = (block.match(/\*\*Inputs:\*\*[^\n]*/) || [''])[0];
  assert.ok(inputs.length > 100, 'companion: the Inputs line was found');
  assert.ok(/CONTEXT\.md/.test(inputs), 'Inputs names the path of CONTEXT.md');
  assert.ok(readsMapFirst(REVIEWER), 'the body says it reads the map before judging a change to any module');
});

// ── story #6j2mgpx7844x8HgR: the pre-PR step keeps the map and the front doors current (rules/modules.md,
// "Docs stay current") ──

const PR_AGENT = readAgent('story-pr-agent.md');
const prBlock = (t) => (t.match(/^## Interface\n[\s\S]*?(?=^## |^---$)/m) || [''])[0];
const prLine = (t, label) => (prBlock(t).match(new RegExp('\\*\\*' + label + ':\\*\\*[^\\n]*')) || [''])[0];
const step35 = (t) => flatPlain(sectionOf(t, 'Step 3.5'));

test('story-pr-agent Step 3.5 checks the map and Interface blocks (AC1, AC2, AC3, AC4)', () => {
  const checks = (s) => /CONTEXT\.md/.test(s) && /## Interface/.test(s) && /a new module with no row/i.test(s)
    && /a job that moved/i.test(s) && /an output nobody listed/i.test(s) && /Interface gaps?/.test(s);
  const planted = '## Step 3.5 — Worktree setup freshness check\n\nOnly the Worktree setup section is checked. The map and the Interface blocks are never read.\n';
  assert.ok(!checks(step35(planted)), 'planted Step 3.5 without the map checks is rejected');
  const s = step35(PR_AGENT);
  assert.ok(s.length > 300, 'companion: Step 3.5 was found');
  assert.ok(/Worktree setup/.test(s), 'companion: the Worktree setup check is still in Step 3.5');
  assert.ok(checks(s), 'Step 3.5 names CONTEXT.md, ## Interface, a new module with no row, a job that moved, an output nobody listed and the builders\' Interface gaps');
});

test('an Interface gap is fixed or registered as a tracker item (AC2, AC6, AC7)', () => {
  const fixOrReport = (s) => /Interface gap: <module> — <what/.test(s) && /only (?:to describe|describing) what the change already does/i.test(s)
    && /(?:report|reports)/i.test(s);
  assert.ok(!fixOrReport(step35('## Step 3.5 — x\n\nFix the Interface however you like.\n')), 'planted unlimited fix is rejected');
  const s = step35(PR_AGENT);
  assert.ok(s.length > 300, 'companion: Step 3.5 was found');
  assert.ok(fixOrReport(s), 'Step 3.5 limits the fix to what the change already does and reports the rest as `Interface gap: <module> — <what>`');
  assert.ok(/mode: freshness/.test(s), 'Step 3.5 says what mode: freshness does');
  assert.ok(/Docs:/.test(s), 'Step 3.5 names the Docs: report lines');
  assert.ok(/BLOCKED/.test(s), 'Step 3.5 says BLOCKED when the change is wrong without the gap fixed');
});

test('the PR body says which: the description template has a Docs line (AC2, AC6)', () => {
  const tpl = (t) => (t.match(/## Step 8[\s\S]*$/) || [''])[0];
  const has = (t) => /^Docs:/m.test(tpl(t)) || /\nDocs:/.test(tpl(t));
  assert.ok(!has('## Step 8 — Draft\n\n```\n## Summary\nGotchas: none\n```\n'), 'planted template without a Docs line is rejected');
  assert.ok(tpl(PR_AGENT).length > 500, 'companion: Step 8 was found');
  assert.ok(has(PR_AGENT), 'the PR description template has a Docs: line');
});

test('story-pr-agent Interface names gaps and freshness (AC5, AC6, AC7, AC8)', () => {
  const inputsOk = (t) => /Interface gaps/.test(prLine(t, 'Inputs')) && /mode: freshness/.test(prLine(t, 'Inputs')) && /CONTEXT\.md/.test(prLine(t, 'Inputs'));
  const outputsOk = (t) => /CONTEXT\.md/.test(prLine(t, 'Outputs')) && /only to describe what the change already does/.test(flatPlain(prLine(t, 'Outputs')))
    && /Interface gap:/.test(prLine(t, 'Outputs'));
  const planted = '## Interface\n\n**Inputs:** the story id.\n**Outputs:** It may edit only the "Worktree setup" section.\n**Never breaks:** it commits freely.\n';
  assert.ok(!inputsOk(planted) && !outputsOk(planted), 'planted old Interface is rejected');
  assert.ok(prLine(PR_AGENT, 'Inputs').length > 100, 'companion: the Inputs line was found');
  assert.ok(inputsOk(PR_AGENT), 'Inputs names the builders\' Interface gaps, mode: freshness and CONTEXT.md');
  assert.ok(outputsOk(PR_AGENT), 'Outputs may edit CONTEXT.md and Interface blocks only to describe what the change already does, and reports `Interface gap:` lines');
  assert.ok(/it commits nothing/.test(prLine(PR_AGENT, 'Never breaks')), 'Never breaks still says it commits nothing');
});

test('Step 3.5 never commits and limits the fix in its own body (AC7, AC8)', () => {
  const commits = (s) => /git commit|git add/.test(s);
  assert.ok(commits('Then run git commit -m docs.'), 'check can fail: planted commit is detected');
  const s = step35(PR_AGENT);
  assert.ok(s.length > 300, 'companion: Step 3.5 was found');
  assert.ok(!commits(s), 'Step 3.5 has no git commit or git add');
  assert.ok(/only (?:to describe|describing) what the change already does|already does/i.test(s), 'the limit is in Step 3.5, not only on the Interface line');
});

test('fix 2, 3: Step 3.5 edits only CONTEXT.md and Modules touched blocks, never approved Interface files', () => {
  const s = step35(PR_AGENT);
  assert.ok(!/Modules touched/.test(step35('## Step 3.5 — x\n\nEdit any Interface block.\n')), 'planted text is rejected');
  assert.ok(/Modules touched/.test(s) && /never written/.test(s), 'Step 3.5 limits edits to Modules touched and reports other modules as Interface gaps, never written');
  assert.ok(/## Interface files/.test(s) && /read-only/.test(s), 'Step 3.5 treats the blocks in ## Interface files as read-only');
});

test('fix 8: Step 3.5 names a gap that already has an id and does not report it again', () => {
  const s = step35(PR_AGENT);
  assert.ok(!/does not report it again/.test(step35('## Step 3.5 — x\n\nReport every gap.\n')), 'planted text is rejected');
  assert.ok(/\| #<id>/.test(s) && /does not report it again/.test(s), 'a gap with an id goes in the Docs line and is not reported again');
});

test('fix 11: in freshness mode only the map and Interface check runs; the repeated sentence is cut', () => {
  const s = step35(PR_AGENT);
  assert.ok(!/Worktree setup runs only/.test(step35('## Step 3.5 — x\n\nBoth checks always run.\n')), 'planted text is rejected');
  assert.ok(/Worktree setup runs only in the full PR prep/.test(s), 'Worktree setup runs only in the full PR prep');
  assert.ok((s.match(/already does/g) || []).length === 1, 'the self-repeating sentence is cut');
});
