'use strict';
// The shipped plan template, the executor-state template and the example todo carry what the Interface-first
// story loop reads: the four module lines before **Files:** (rules/modules.md, "The plan names the modules"),
// and the executor-state's interface step and its two sections. Reads templates/ and examples/ only.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCRIPT = path.join(__dirname, '..', 'bin', 'module-lines.js');
const lf = (t) => t.replace(/\r\n/g, '\n');
const readTemplate = (...p) => lf(fs.readFileSync(path.join(REPO_ROOT, 'templates', ...p), 'utf8'));
const readExample = (...p) => lf(fs.readFileSync(path.join(REPO_ROOT, 'examples', ...p), 'utf8'));
const readRule = (name) => lf(fs.readFileSync(path.join(REPO_ROOT, 'rules', name), 'utf8'));
const LABELS = ['**Modules touched:**', '**Interface changes:**', '**New dependencies:**', '**Never-breaks at risk:**'];

// The text of the story section ("## Story #...") up to the next level-2 heading.
const storySection = (t) => {
  const m = t.match(/^## Story #[^\n]*\n[\s\S]*?(?=^## (?!Story #)|(?![\s\S]))/m);
  return m ? m[0] : '';
};
const fourBeforeFiles = (s) => {
  const files = s.indexOf('**Files:**');
  return files > -1 && LABELS.every((l) => { const i = s.indexOf(l); return i > -1 && i < files; });
};

test('the plan template story section has the four module lines before Files (AC1)', () => {
  const planted = '## Story #X — t\n\n**Files:**\n- a\n\n**Modules touched:** a\n**Interface changes:** b\n**New dependencies:** c\n**Never-breaks at risk:** d\n';
  assert.ok(!fourBeforeFiles(storySection(planted)), 'planted lines after Files are rejected');
  const s = storySection(readTemplate('tasks', 'stories', 'plan.template.md'));
  assert.ok(s.length > 200, 'companion: the story section was found');
  assert.ok(fourBeforeFiles(s), 'the four labels all appear before **Files:**');
  const head = s.slice(0, s.indexOf('**Files:**'));
  assert.ok(/or "none"/.test(head), 'the lines show "or "none"" as the way to say no change');
  assert.ok(head.includes('**Interface before → after:**'), 'the optional Interface before → after part sits before **Files:**');
  assert.ok(/Interface-first|Interface first/i.test(readTemplate('tasks', 'stories', 'plan.template.md').split('One story section')[1] || ''), 'the closing comment names the Interface-first step');
});

test('plan template\'s Modules touched placeholder says how to write files of no module', () => {
  const s = storySection(readTemplate('tasks', 'stories', 'plan.template.md'));
  const line = s.split('\n').find((l) => l.startsWith('**Modules touched:**')) || '';
  assert.ok(line.includes('files of no module'), `expected guidance for files of no module, got: ${line}`);
});

test('a plan from the template with the placeholders filled in with "none" passes module-lines check (AC1)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-modlines-'));
  try {
    const filled = readTemplate('tasks', 'stories', 'plan.template.md')
      .replace(/^(\*\*(?:Modules touched|Interface changes|New dependencies|Never-breaks at risk):\*\*).*$/gm, '$1 none');
    const file = path.join(dir, 'plan.md');
    fs.writeFileSync(file, filled);
    const r = spawnSync(process.execPath, [SCRIPT, 'check', file, '--root', dir], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, `module-lines check exits 0: ${r.stdout}${r.stderr}`);
    const bad = filled.replace(/^\*\*Modules touched:\*\*.*\n/m, '');
    fs.writeFileSync(file, bad);
    const r2 = spawnSync(process.execPath, [SCRIPT, 'check', file, '--root', dir], { encoding: 'utf8' });
    assert.strictEqual(r2.status, 1, 'companion: a plan missing a line fails the same check');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the executor-state template lists the interface step and the two Interface sections (AC2)', () => {
  const has = (t) => /tests, red[\s\S]*?/.test(t) && /\binterface,\s*tests\b/.test(t.replace(/\s+/g, ' '))
    && /^## Interface files$/m.test(t) && /^## Interface gaps$/m.test(t)
    && /- <path>/.test(t) && /- <module>: <gap> \| #<id>/.test(t);
  assert.ok(!has('step: tests\n<!-- understand, goal, plan, tests, red -->\n## Red files\n'), 'planted template without them is rejected');
  const t = readTemplate('tasks', 'stories', 'executor-state.template.md');
  assert.ok(/^## Interface files$/m.test(t), 'has ## Interface files');
  assert.ok(/^## Interface gaps$/m.test(t), 'has ## Interface gaps');
  assert.ok(/- <path>/.test(t) && /- <module>: <gap> \| #<id>/.test(t), 'both sections carry their line shapes');
  assert.ok(/\binterface,\s*tests\b/.test(t.replace(/\s+/g, ' ')), 'the step list has interface before tests');
  assert.ok(has(t), 'all together');
});

test('the example todo story section carries the four module lines before Files (AC3)', () => {
  const planted = '## Story #1 — t\n\n**Files:**\n- a\n';
  assert.ok(!fourBeforeFiles(storySection(planted)), 'planted section without the lines is rejected');
  const s = storySection(readExample('tasks', 'todo.md'));
  assert.ok(s.length > 200, 'companion: the story section was found');
  assert.ok(fourBeforeFiles(s), 'the four labels all appear before **Files:**');
});

// ── the rules say what the story loop does with an approved Interface and the docs freshness job ──

const flat = (t) => String(t).replace(/[*`]/g, '').replace(/\s+/g, ' ');
const sec = (t, head) => {
  const i = t.indexOf(head);
  if (i === -1) return '';
  const rest = t.slice(i + head.length);
  const j = rest.search(/\n## /);
  return head + (j === -1 ? rest : rest.slice(0, j));
};

test('wave-execution: a restore never puts back an approved Interface file (AC8a)', () => {
  const has = (t) => /never (?:put back|restore)[^.]*## Interface files/i.test(flat(t)) || /Interface files/.test(flat(t)) && /approved Interface/i.test(flat(t));
  const t = readRule('wave-execution.md');
  const s = sec(t, '## When a job fails: restore before retrying');
  assert.ok(s.length > 500, 'companion: the section was found');
  assert.ok(!has('Never put back a test file the red step recorded as evidence.'), 'planted old text is rejected');
  assert.ok(has(s), 'the restore section names the approved Interface files (## Interface files) as never restored');
});

test('wave-execution: the freshness edits are allowed paths and story-pr-agent writes in the working directory (AC8b)', () => {
  const t = flat(readRule('wave-execution.md'));
  const stray = t.slice(t.indexOf('Every newly changed path'), t.indexOf('Every newly changed path') + 900);
  assert.ok(!/docs freshness/i.test('Every newly changed path should be one a builder reported.'), 'planted old text is rejected');
  assert.ok(/docs freshness/i.test(stray) && /CONTEXT\.md/.test(stray) && /Interface blocks/.test(stray), 'the docs freshness (6b) edits to CONTEXT.md and the touched modules\' Interface blocks are allowed paths');
  const intro = sec(readRule('wave-execution.md'), '## Build agents run in the orchestrator\'s working directory');
  assert.ok(/story-pr-agent/.test(intro) && /mode: freshness/.test(intro), 'the agents that write in the working directory include story-pr-agent in mode: freshness');
});

test('wave-execution: in a Feature the story baseline is written per story at step 1 with git -C (AC8c)', () => {
  const s = flat(sec(readRule('wave-execution.md'), '## The run\'s starting tree'));
  assert.ok(!/per story/.test(flat('At startup, before the first builder, record the dirty tree.')), 'planted old text is rejected');
  assert.ok(/per story/.test(s) && /git -C/.test(s) && /step 1/.test(s), 'a Feature story\'s baseline is written per story at step 1 with git -C "<feature-worktree>"');
});

test('agent-handoff: names the two exceptions /implement makes (AC9)', () => {
  const t = flat(readRule('agent-handoff.md'));
  const ok = (s) => /BLOCKED on an approved interface/i.test(s) && /scope-change pause/.test(s) && /## Interface gaps/.test(s) && /not the decisions log/.test(s);
  assert.ok(!ok('A BLOCKED builder is relaunched.'), 'planted old text is rejected');
  assert.ok(ok(t), 'the paragraph names the BLOCKED approved-interface scope-change pause and the Interface gap going to ## Interface gaps, not the decisions log');
});

test('git-worktrees: the Worktree setup check runs only in the full PR prep (AC10)', () => {
  const t = flat(readRule('git-worktrees.md'));
  assert.ok(!/Docs freshness check/.test('the story-pr-agent\'s pre-PR freshness check (Step 3.5)'), 'planted old text is rejected');
  assert.ok(/Docs freshness check/.test(t) && /mode: freshness/.test(t) && /skips Worktree setup/.test(t), 'Step 3.5 is the Docs freshness check, and mode: freshness skips Worktree setup');
});

// ── Second panel review of d09000d: the starting-tree rule matches step 1 of the story loop ──

test('wave-execution: the baseline commands use git -C "<work folder>" and the baseline is written per story at step 1, in both modes', () => {
  const body = sec(readRule('wave-execution.md'), '## The run\'s starting tree');
  assert.ok(body.length > 1500, 'companion: the section was found');
  const cmds = [...body.matchAll(/^[^\n]*status --porcelain[^\n]*$/gm)].map((m) => m[0]).filter((l) => /^git |^\(?`?git /.test(l.trim()) || /^git/.test(l));
  assert.ok(cmds.length >= 2, 'companion: the record and compare commands were found, got ' + cmds.length);
  for (const c of cmds) assert.ok(/git -C "<work folder>" status --porcelain/.test(c), 'the command names the work folder: ' + c.trim());
  const s = flat(body);
  assert.ok(!/At startup, before the first builder/.test(s), 'the baseline is no longer recorded "at startup, before the first builder"');
  assert.ok(/per story[^.]{0,80}step 1|step 1[^.]{0,80}per story/i.test(s), 'it is written per story, at step 1 of the story loop');
  assert.ok(!/standalone run keeps its startup/i.test(s), 'a standalone run does not keep a startup baseline: both modes write it at step 1');
  const pattern = flat(readRule('wave-execution.md').split('## One-line pattern for skills')[1] || '');
  assert.ok(/baseline/.test(pattern) && /per story|step 1/.test(pattern), 'the one-line pattern says the story\'s baseline is written per story at step 1');
});
