'use strict';
// The agents' own text for the module-boundary stories (rules/modules.md): the planner reads the map and the
// Interface blocks and writes the four module lines; story-builder reads the map and reports gaps; story-reviewer
// is given the map; story-pr-agent's Step 3.5 fixes or registers Interface gaps; the evaluator searches Interface
// blocks for what a change made false; the architect asks the locality test. Reads the agents/*.md files, never
// the dogfood copy under .claude/.

const test = require('node:test');
const assert = require('node:assert');
const { readAgent, flatPlain, interfaceBlockOf } = require('./helpers.js');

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
const builderBlock = interfaceBlockOf;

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
  // Person's ruling (second panel review, tasks/features/6j2mgjwMgrvf3fwR/brief.md): a builder may READ another
  // module's insides, never edit them. The old text "reads and edits the insides of the touched modules only"
  // forbade the read, so the check now pins the edit limit and the read allowance.
  const insides = (t) => /(?:edits? (?:the insides of )?the touched modules only|never edits?[^.]{0,80}(?:another|any other|an untouched|any untouched|other) module)/i.test(flatPlain(t))
    && !/reads and edits the insides of the touched modules only/i.test(flatPlain(t));
  assert.ok(!insides('It reads and edits the insides of the touched modules only, and uses every other module through its Interface.'), 'planted old text is rejected');
  assert.ok(insides(never), 'Never breaks: edits the touched modules only; it may read, never edit, another module\'s insides');
  assert.ok(insides(sectionOf(BUILDER, 'How you work')), 'How you work says the same, not only the Interface line');
  const outputs = (builderBlock(BUILDER).match(/\*\*Outputs:\*\*[^\n]*/) || [''])[0];
  assert.ok(/DONE_WITH_CONCERNS/.test(outputs) && /Interface (?:lacked|gap)|what its Interface lacked/i.test(flatPlain(outputs)), 'Outputs names DONE_WITH_CONCERNS and what the Interface lacked');
});

test('the reviewer is given the map path and reads the map before judging (AC2)', () => {
  assert.ok(!readsMapFirst('You never read the map before judging a change.'), 'planted negation is rejected');
  const block = interfaceBlockOf(REVIEWER);
  const inputs = (block.match(/\*\*Inputs:\*\*[^\n]*/) || [''])[0];
  assert.ok(inputs.length > 100, 'companion: the Inputs line was found');
  assert.ok(/CONTEXT\.md/.test(inputs), 'Inputs names the path of CONTEXT.md');
  assert.ok(readsMapFirst(REVIEWER), 'the body says it reads the map before judging a change to any module');
});

// ── story #6j2mgpx7844x8HgR: the pre-PR step keeps the map and the front doors current (rules/modules.md,
// "Docs stay current") ──

const PR_AGENT = readAgent('story-pr-agent.md');
const prBlock = interfaceBlockOf;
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
  assert.ok(/tracker item/.test(s) && /rules\/deferrals\.md/.test(s), 'Step 3.5 registers the gap as a tracker item per rules/deferrals.md');
  assert.ok(!(/tracker item/.test(step35('## Step 3.5 — x\n\nReport the gap.\n')) && /rules\/deferrals\.md/.test(step35('## Step 3.5 — x\n\nReport the gap.\n'))), 'planted Step 3.5 without the registration is rejected');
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

// ── story #6j2mgq2Xhc8824MR: the reviews check Interface blocks and the locality test (rules/modules.md,
// "Docs stay current" and "The locality test") ──

const EVALUATOR = readAgent('evaluator-agent.md');
const ARCHITECT = readAgent('architect-reviewer-agent.md');
const interfaceBlock = interfaceBlockOf;

// The bullet items (with their wrapped lines) of Step 5.7, the made-false step: not Step 5.6, not the Interface block.
const madeFalseList = (t) => flatPlain(sectionOf(t, 'Step 5.7').split('\n').filter((l) => /^(?:- |\s+\S)/.test(l)).join('\n'));
const searchesInterface = (t) => /## Interface/.test(madeFalseList(t));

test('the evaluator\'s made-false step searches Interface blocks (AC1, AC2)', () => {
  const planted = '## Step 5.6 — Dead code\n\n- a module\'s `## Interface` block\n\n## Step 5.7 — Dead code: what did this change make false?\n\n- a comment describing the old behaviour;\n- a label, a log message;\n\n## Step 6\n';
  assert.ok(!searchesInterface(planted), 'planted text with Interface only in Step 5.6 must be rejected');
  assert.ok(!searchesInterface('## Interface\n\n**Never breaks:** ## Interface\n\n## Step 5.7 — x\n\n- a comment;\n'), 'planted Interface outside Step 5.7 must be rejected');
  assert.ok(madeFalseList(EVALUATOR).length > 200, 'companion: Step 5.7\'s list was found');
  assert.ok(searchesInterface(EVALUATOR), 'Step 5.7\'s list contains a module\'s ## Interface block');
  const s = madeFalseList(EVALUATOR);
  assert.ok(/README\.md/.test(s), 'the item names a code module\'s README.md as well');
});

// The 3d step of the architect: its heading and body.
const step3d = (t) => {
  const lines = t.split('\n');
  const from = lines.findIndex((l) => /^### 3d\b/.test(l));
  if (from === -1) return '';
  let to = lines.length;
  for (let i = from + 1; i < lines.length; i++) if (/^#{1,3} /.test(lines[i])) { to = i; break; }
  return lines.slice(from, to).join('\n');
};
const asksLocality = (t) => {
  const s = flatPlain(step3d(t));
  return /^### 3d\b[^\n]*locality test/i.test(step3d(t))
    && s.includes('An agent can change one module safely by reading only that module plus the interfaces of the')
    && s.includes('modules it uses and the modules that use it')
    && s.includes('does this change still pass the locality test?');
};

test('the architect asks the locality test (AC2, AC3, AC4, AC6, AC7)', () => {
  const planted = '### 3c — x\n\ntext\n\n### 3d — The locality test\n\nAn agent can change one module safely by reading related modules.\nDoes it pass?\n\n## Step 4\n';
  assert.ok(!asksLocality(planted), 'planted paraphrase of the test must be rejected');
  assert.ok(!asksLocality('### 3d — Other\n\nmodules it uses and the modules that use it\n'), 'planted heading without the locality test is rejected');
  assert.ok(step3d(ARCHITECT).length > 200, 'companion: the 3d step was found');
  assert.ok(asksLocality(ARCHITECT), '3d is headed with the locality test, quotes both halves of it and asks "does this change still pass the locality test?"');
  const s = flatPlain(step3d(ARCHITECT));
  assert.ok(/architecture map/i.test(s), 'the step says it applies where there is an architecture map');
  assert.ok(!/(?:only|just) (?:in|for) (?:this|the harness) repo/i.test(s), 'the step is not limited to this repo');
  const step3 = flatPlain(sectionOf(ARCHITECT, 'Step 3'));
  assert.ok(/3d/.test(step3), 'Step 3 contains 3d');
});

const reportsLocality = (t) => {
  const s = flatPlain(step3d(t));
  const table = (t.match(/#### Findings\n[\s\S]*?(?=\n####|\n---|$)/) || [''])[0];
  return /Locality/.test(s) && /ADVISORY/.test(s) && /BLOCK/.test(s) && /a search of the whole repo/.test(s)
    && /3a/.test(s) && /\|\s*\d+\s*\|\s*Locality\s*\|[^|\n]*\|\s*ADVISORY\s*\|/.test(table);
};

test('the architect reports a locality failure as a finding (AC2, AC5, AC9)', () => {
  const planted = '### 3d — The locality test\n\nIf it fails, say so.\n\n## Step 4\n\n#### Findings\n\n| # | Category |\n|---|---|\n| 1 | Module boundary | f | BLOCK / ADVISORY |\n';
  assert.ok(!reportsLocality(planted), 'planted step without a Locality finding must be rejected');
  const head = '### 3d — The locality test\n\nA Locality finding is ADVISORY, or BLOCK as the 3a row, after a search of the whole repo.\n\n## Step 4\n\n#### Findings\n\n| # | Category | Location | Severity |\n|---|---|---|---|\n';
  assert.ok(reportsLocality(head + '| 5 | Locality | f | ADVISORY | x |\n'), 'companion: an ADVISORY-only Locality row is accepted');
  assert.ok(!reportsLocality(head + '| 5 | Locality | f | BLOCK / ADVISORY | x |\n'), 'planted Locality row reading BLOCK / ADVISORY must be rejected');
  assert.ok(step3d(ARCHITECT).length > 200, 'companion: the 3d step was found');
  assert.ok(reportsLocality(ARCHITECT), '3d names a Locality finding (ADVISORY, or BLOCK as the 3a row when it is also a boundary violation) and "a search of the whole repo"; the findings table Locality row has severity ADVISORY alone');
});

test('architect Interface names the locality test (AC2, AC7)', () => {
  const outputs = (t) => (interfaceBlock(t).match(/\*\*Outputs:\*\*[^\n]*/) || [''])[0];
  const names = (t) => /locality test/.test(flatPlain(outputs(t))) && /module boundaries/.test(flatPlain(outputs(t)));
  assert.ok(!names('## Interface\n\n**Outputs:** Starts with the STATUS line, then its findings on architecture drift, NFR compliance and data-flow integrity.\n'), 'planted old Outputs is rejected');
  assert.ok(outputs(ARCHITECT).length > 100, 'companion: the Outputs line was found');
  assert.ok(names(ARCHITECT), 'Outputs names module boundaries and the locality test');
  assert.ok(/never code quality, test coverage or security/.test(flatPlain(interfaceBlock(ARCHITECT))), 'Never breaks still limits the review to architecture drift, NFR and data flow');
});

// How 3d judges, and one row per defect.
const judgesLocality = (t) => {
  const s = flatPlain(step3d(t));
  return /## Interface/.test(s) && /Depends on/.test(s) && /modules that use it/.test(s)
    && /cannot be judged from (?:those|these) alone/.test(s) && /cite the line/i.test(s);
};
const guideLine = (t, word) => flatPlain((((t.split('**Severity guide:**')[1] || '').match(new RegExp('^- \\*\\*' + word + '\\*\\*.*(?:\\n  .*)*', 'm'))) || [''])[0]);
const oneRow = (t) => {
  const s = flatPlain(step3d(t));
  return /once, as the Module boundary \(3a\) finding/.test(s) && /names? the locality failure in its Finding cell/.test(s)
    && /ADVISORY with no boundary violation/.test(s)
    && /Locality/.test(guideLine(t, 'ADVISORY')) && /Locality that is also a boundary violation/.test(guideLine(t, 'BLOCK')) && /3a/.test(guideLine(t, 'BLOCK'));
};

test('the architect says how to judge locality: read the Interfaces, cite the line (AC2, AC3)', () => {
  const planted = '### 3d — The locality test\n\nFor each module the diff changes, ask: does this change still pass the locality test? Report a Locality finding.\n\n## Step 4\n';
  assert.ok(!judgesLocality(planted), 'planted 3d without the procedure is rejected');
  assert.ok(step3d(ARCHITECT).length > 200, 'companion: the 3d step was found');
  assert.ok(judgesLocality(ARCHITECT), '3d reads the changed module\'s ## Interface and those of the Depends on modules and users, makes "cannot be judged from those alone" the finding and cites the line');
});

test('a locality failure that is also a boundary violation is one row (AC5, AC9)', () => {
  const planted = '### 3d — The locality test\n\nIt is ADVISORY, or BLOCK when it is also a 3a boundary violation.\n\n**Severity guide:**\n- **BLOCK** — x\n- **ADVISORY** — y\n';
  assert.ok(!oneRow(planted), 'planted 3d that invites two rows is rejected');
  assert.ok(guideLine(ARCHITECT, 'BLOCK').length > 20, 'companion: the BLOCK line of the Severity guide was found');
  assert.ok(oneRow(ARCHITECT), '3d says report it once as the 3a finding naming the locality failure; the Severity guide names Locality on both lines');
});

// ── Feature panel fixes, part 2: the Interface lines describe what the body does ──

test('story-pr-agent Interface describes the body: Modules touched, read-only Interface files, the freshness report', () => {
  const inputs = (t) => flatPlain(prLine(t, 'Inputs'));
  const outputs = (t) => flatPlain(prLine(t, 'Outputs'));
  const ok = (t) => /Modules touched/.test(inputs(t)) && /## Interface files/.test(inputs(t)) && /read-only/.test(inputs(t))
    && /(?:only|besides[^.]{0,40}) the modules in (?:the story's )?Modules touched/i.test(outputs(t)) && /never edits an approved block/i.test(outputs(t))
    && /mode: freshness/.test(outputs(t)) && /Docs: lines and Interface gap: lines only/.test(outputs(t));
  const planted = '## Interface\n\n**Inputs:** the story id and mode: freshness, CONTEXT.md, Interface gaps.\n**Outputs:** It may also edit CONTEXT.md and the `## Interface` blocks the change left out of date.\n';
  assert.ok(!ok(planted), 'planted old Interface is rejected');
  assert.ok(prLine(PR_AGENT, 'Outputs').length > 200, 'companion: the Outputs line was found');
  assert.ok(ok(PR_AGENT), 'Inputs names Modules touched and the read-only ## Interface files; Outputs limits the edit to Modules touched, excludes approved blocks and gives the mode: freshness report shape');
});

test('story-pr-agent says the commits are not yet made in mode: freshness, in the Interface, the intro and the description', () => {
  const fresh = (s) => /mode: freshness/.test(s) && /before the story's commit/.test(s) && /no PR body/.test(s);
  const never = flatPlain(prLine(PR_AGENT, 'Never breaks'));
  assert.ok(!fresh('the story loop already made the commits (ADR-0005)'), 'planted old text is rejected');
  assert.ok(fresh(never), 'Never breaks: in mode: freshness it runs before the story\'s commit and drafts no PR body');
  assert.ok(/it commits nothing/.test(never) && /ADR-0005/.test(never), 'Never breaks keeps "commits nothing" and the ADR');
  const intro = flatPlain(PR_AGENT.split('\n---\n')[2] || '').slice(0, 900);
  assert.ok(/mode: freshness/.test(intro) && /before the story's commit/.test(intro), 'the intro says so too');
  const desc = (PR_AGENT.match(/^description:.*$/m) || [''])[0];
  assert.ok(/docs freshness/i.test(desc), 'the description mentions the per-story docs-freshness job');
  assert.ok(!/docs freshness/i.test('description: Runs the checklist.'), 'planted description is rejected');
});

// Person's ruling (second panel review; brief.md "Corrections from Anudeep", last line): this test used to pin the
// strict rule (a builder never reads another module's insides, it finishes what it can). It now pins the reversed
// rule: it may READ another module's insides (never edit them), finishes the whole job, and reports the gap.
test('story-builder may read another module\'s insides, finishes the whole job and reports an Interface gap (person\'s ruling)', () => {
  const how = flatPlain(sectionOf(BUILDER, 'How you work'));
  const rule = (s) => /may read[^.]{0,120}never edit/i.test(s) && /finish(?:es)? (?:the whole|the) job/i.test(s) && /Interface gap:/.test(s) && /DONE_WITH_CONCERNS/.test(s);
  assert.ok(!rule('You never read another module\'s insides. When its Interface is not enough, finish what you can and report DONE_WITH_CONCERNS with an Interface gap: line.'), 'planted strict text is rejected');
  assert.ok(rule(how), 'How you work: when another module\'s Interface is not enough it may read (never edit) its insides, finishes the whole job and reports DONE_WITH_CONCERNS with an Interface gap: line');
  const outputs = flatPlain((builderBlock(BUILDER).match(/\*\*Outputs:\*\*[^\n]*/) || [''])[0]);
  assert.ok(/When it had to read another module's insides, it finishes the job and the report is STATUS: DONE_WITH_CONCERNS with an Interface gap: line naming that module and what its Interface lacked/.test(outputs), 'Outputs: "When it had to read another module\'s insides, it finishes the job and the report is STATUS: DONE_WITH_CONCERNS with an Interface gap: line naming that module and what its Interface lacked."');
  const stops = (s) => /finish(?:es)? what (?:it|you) can|never reads? (?:another|any other) module's insides|you never read another module|stops short/i.test(s);
  assert.ok(stops('finish what you can'), 'companion: the stop-short phrasing is detected');
  assert.ok(!stops(flatPlain(BUILDER)), 'no text in story-builder.md says it stops short, finishes what it can or never reads another module\'s insides');
  const desc = (BUILDER.match(/^description:.*$/m) || [''])[0];
  assert.ok(/job `?interface`?|`interface`/.test(desc), 'the description mentions the job interface');
  assert.ok(!/job interface/.test('description: Writes code and tests.'), 'planted description is rejected');
});

test('story-pr-agent may add the missing line to the block of a module named in an Interface gap: line (person\'s ruling)', () => {
  const outputs = flatPlain(prLine(PR_AGENT, 'Outputs'));
  const okOut = (s) => /may add[^.]{0,200}Interface gap: line[^.]{0,200}(?:missing line|line describing)[^.]{0,200}already does/i.test(s)
    && /never changing behaviour/i.test(s) && /## Interface files/.test(s) && /Front doors repaired/.test(s);
  assert.ok(!okOut('It never edits an approved block, and reports each gap beyond that as an Interface gap: line.'), 'planted old Outputs is rejected');
  assert.ok(okOut(outputs), 'Outputs: besides the blocks in Modules touched it may add to the block of a module named in an Interface gap: line the missing line describing what that module already does (never changing behaviour, never an approved block in ## Interface files); the PR description lists each edit under "Front doors repaired"');
  const s = step35(PR_AGENT);
  assert.ok(/may add/.test(s) && /Interface gap:/.test(s) && /Front doors repaired/.test(s), 'Step 3.5 says the same: may add the missing line for a named gap, listed under "Front doors repaired"');
  assert.ok(/tracker item/.test(s) && /\| #<id>/.test(s), 'a gap it cannot repair in scope is still registered as a tracker item (| #<id>)');
  assert.ok(/Front doors repaired/.test((PR_AGENT.match(/## Step 8[\s\S]*$/) || [''])[0]), 'the PR description template (Step 8) has a "Front doors repaired" heading');
});

test('round 3, item 2: story-pr-agent Step 3.5 may change only CONTEXT.md and two kinds of Interface file; any other path is a stop', () => {
  const s = step35(PR_AGENT);
  const only = (t) => /may change only[^.]{0,500}CONTEXT\.md[^.]{0,500}Modules touched[^.]{0,300}Interface gap/i.test(t);
  assert.ok(!only('## Step 3.5 — x\n\nEdit CONTEXT.md and the blocks.\n'), 'planted text is rejected');
  assert.ok(s.length > 300, 'companion: Step 3.5 was found');
  assert.ok(only(s), 'Step 3.5: it may change only CONTEXT.md, the Interface file of a module in Modules touched, the Interface file of a gap module');
  assert.ok(/any other path[^.]{0,300}(?:stop|scope.change)/i.test(s), 'Step 3.5: a change to any other path (rules/, package.json, a workflow) is a stop, not a repair');
});

test('round 4, item 6: Step 3.5\'s "may change only ... any other path is a stop" is scoped to the map and Interface check, not Worktree setup', () => {
  const s = step35(PR_AGENT);
  const idx = s.search(/may change only/i);
  assert.ok(idx > -1, 'companion: the may-change-only sentence exists');
  const scoped = (t) => /(?:in the map and (?:the )?Interface (?:check|blocks)|for the map and (?:the )?Interface check|this check)[^.]{0,200}may change only|may change only[^.]{0,500}(?:in this check|for this check|map and Interface check)/i.test(t);
  assert.ok(!scoped('You may change only CONTEXT.md. Any other path you changed is a stop.'), 'planted unscoped text is rejected');
  assert.ok(scoped(s.slice(Math.max(0, idx - 300), idx + 900)), 'the sentence says it covers the map and Interface check only');
  assert.ok(/Worktree setup[^.]{0,300}(?:not covered|does not apply|is not (?:a )?(?:stop|limited)|outside this (?:limit|list))|(?:not covered|does not apply)[^.]{0,200}Worktree setup/i.test(s)
    || /tasks\/lessons\.md[^.]{0,200}(?:not covered|still|also allowed|is allowed)/i.test(s), 'it says the Worktree-setup update of tasks/lessons.md / tasks/notes.md is not forbidden by it');
});

// Coverage audit 2026-12-13 (rules/modules.md, "An agent reads the map before working on any module"): the two
// agents outside the /implement path that read or edit code, babysit-pr-fixer and debug-agent, read the map too.
for (const name of ['babysit-pr-fixer.md', 'debug-agent.md']) {
  test(`${name} reads the map before working on any module`, () => {
    const text = readAgent(name);
    assert.ok(/CONTEXT\.md/.test(inputsOf(text)), 'the Interface Inputs line names CONTEXT.md');
    const step = sectionOf(text, 'Step 1');
    assert.ok(step.length > 50, 'companion: Step 1 was found');
    assert.ok(/CONTEXT\.md/.test(step) && readsMapFirst(step), 'Step 1 reads CONTEXT.md before working on any module');
    assert.ok(/no `?CONTEXT\.md`?|has no `?CONTEXT\.md`?/i.test(step), 'Step 1 says what to do when there is no CONTEXT.md');
  });
}

test('implement-planner-agent plans an app by its modules (rules/app-modules.md)', () => {
  const text = readAgent('implement-planner-agent.md');
  assert.ok(/rules\/app-modules\.md/.test(inputsOf(text)), 'the Interface Inputs line names rules/app-modules.md');
  const step = sectionOf(text, 'Step 2b');
  assert.ok(step.length > 50, 'companion: Step 2b was found');
  assert.ok(/no map[\s\S]{0,400}(propose|proposes)[\s\S]{0,200}module list/i.test(step), 'no map: the plan proposes the module list');
  assert.ok(/new app[\s\S]{0,400}first story/i.test(step), 'a new app: the first story sets up the shape');
  assert.ok(/(split by layer|by layer)[\s\S]{0,400}(own stories|separate stor)/i.test(step), 'a layered app: the move is proposed as its own stories');
  assert.ok(/starting list[\s\S]{0,400}create-sub-issue\.sh/.test(step), 'the starting list becomes a master task with one sub-task per break');
  assert.ok(/module check/i.test(step) && /test command/i.test(step), 'the check is wired into the test command');
});
