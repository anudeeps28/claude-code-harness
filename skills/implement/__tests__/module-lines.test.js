'use strict';
// Tests for skills/implement/bin/module-lines.js (story #6j2mgpMp6mV4vcRR): every story section of a plan
// carries the four module lines (rules/modules.md, "The plan names the modules"), none blank.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'module-lines.js');

const LINES = {
  mt: '**Modules touched:** /a',
  ic: '**Interface changes:** none',
  nd: '**New dependencies:** none',
  nb: '**Never-breaks at risk:** none',
};
const section = (sid, over = {}) => {
  const l = { ...LINES, ...over };
  return [`## Story #${sid} — title`, '', ...Object.values(l).filter((v) => v !== null), '', '**Files:**', '- x — modify', ''].join('\n');
};

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'modlines-')); }
function run(content, extra = [], map = null) {
  const dir = tmp();
  try {
    const file = path.join(dir, 'plan.md');
    fs.writeFileSync(file, content);
    const args = [SCRIPT, 'check', file, ...extra];
    if (map) {
      const m = path.join(dir, 'CONTEXT.md');
      fs.writeFileSync(m, map);
      args.push('--context', m);
    }
    const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const row = (mod, agents = '—') => `| \`${mod}\` | skill | owns | ${agents} | — | [x](x) |`;
const MAP = [
  '## Architecture map', '',
  '| Module | Kind | Owns | Private agents | Depends on | Interface |',
  '|---|---|---|---|---|---|',
  row('/a', '`x-agent`, `y-agent`'), row('/b'), row('/c'), row('/d'), '',
].join('\n');

test('module-lines check rejects a blank Interface changes line (AC1, AC4, AC7)', () => {
  const r = run(section(1, { ic: '**Interface changes:**' }));
  assert.strictEqual(r.code, 1, 'a blank line must exit 1');
  assert.ok(r.out.includes('story 1: "Interface changes" is blank'), r.out);
  assert.ok(r.out.includes('write the change or "none"'), r.out);
  assert.ok(!r.out.includes('"New dependencies"') && !r.out.includes('"Modules touched"'), 'only the blank line is named: ' + r.out);
});

test('module-lines check rejects a blank Never-breaks at risk line (AC6)', () => {
  const r = run(section(1, { nb: '**Never-breaks at risk:**' }));
  assert.strictEqual(r.code, 1);
  assert.ok(r.out.includes('story 1: "Never-breaks at risk" is blank'), r.out);
});

test('module-lines check rejects a blank Modules touched line (AC3)', () => {
  const r = run(section(1, { mt: '**Modules touched:**   ' }));
  assert.strictEqual(r.code, 1);
  assert.ok(r.out.includes('story 1: "Modules touched" is blank'), r.out);
});

test('module-lines check names a missing line (AC3, AC5)', () => {
  const r = run(section(1, { nd: null }));
  assert.strictEqual(r.code, 1, 'a missing line must exit 1');
  assert.ok(r.out.includes('story 1: "New dependencies" is missing'), r.out);
  const m = run(section(1, { mt: null }));
  assert.strictEqual(m.code, 1);
  assert.ok(m.out.includes('story 1: "Modules touched" is missing'), m.out);
});

test('module-lines check does not take a mention in prose for the labelled line (AC3)', () => {
  const r = run(section(1, { mt: null }).replace('**Files:**', 'Modules touched are listed above.\n\n**Files:**'));
  assert.strictEqual(r.code, 1);
  assert.ok(r.out.includes('"Modules touched" is missing'), r.out);
});

test('module-lines check does not take the Interface part "Never breaks" for Never-breaks at risk (AC6)', () => {
  const r = run(section(1, { nb: '**Never breaks:** a promise' }));
  assert.strictEqual(r.code, 1);
  assert.ok(r.out.includes('"Never-breaks at risk" is missing'), r.out);
});

test('module-lines check accepts "none" (AC1, AC4, AC6, AC7)', () => {
  const r = run(section(1));
  assert.strictEqual(r.code, 0, r.out + r.err);
  assert.strictEqual(r.out, '', 'nothing printed when all is well');
});

test('module-lines check accepts "none" as Modules touched (AC3, Q20)', () => {
  const r = run(section(1, { mt: '**Modules touched:** none' }));
  assert.strictEqual(r.code, 0, r.out + r.err);
  assert.strictEqual(r.out, '');
});

test('module-lines check reads one story with --story and fails on a missing section (AC1, AC7)', () => {
  const plan = section(1) + '\n' + section(2, { ic: '**Interface changes:**' });
  assert.strictEqual(run(plan, ['--story', '1']).code, 0, 'story 1 is fine');
  const two = run(plan, ['--story', '2']);
  assert.strictEqual(two.code, 1);
  assert.ok(two.out.includes('story 2: "Interface changes" is blank'), two.out);
  const nine = run(plan, ['--story', '9']);
  assert.strictEqual(nine.code, 1);
  assert.ok(nine.out.includes('no "## Story #9" section'), nine.out);
  const all = run(plan);
  assert.strictEqual(all.code, 1, 'without --story every section is checked');
  assert.ok(all.out.includes('story 2:'), all.out);
});

test('module-lines check prints an ask line per non-"none" line (AC5, AC7)', () => {
  const r = run(section(1, { nd: '**New dependencies:** a → b' }));
  assert.strictEqual(r.code, 0, 'an ask line is not a failure');
  assert.ok(r.out.includes('ask: story 1: New dependencies — a → b'), r.out);
  assert.ok(!r.out.includes('ask: story 1: Interface changes'), 'a "none" line is not asked: ' + r.out);
});

test('module-lines check asks about Interface changes and Never-breaks at risk too (AC7)', () => {
  const root = rootWith('**Inputs:** a');
  let r;
  try {
    const sec = section(1, { ic: '**Interface changes:** /a — Inputs gains x', nb: '**Never-breaks at risk:** one commit per story (ADR-0005) — changes' });
    r = runRoot(withEntry(sec, entry('**Inputs:** a', '**Inputs:** a x').replace('- /z —', '- /a —')), root);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  assert.strictEqual(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes('ask: story 1: Interface changes — /a — Inputs gains x'), r.out);
  assert.ok(r.out.includes('ask: story 1: Never-breaks at risk — one commit per story (ADR-0005) — changes'), r.out);
});

test('module-lines check flags more than three modules as probably should be split (AC8, AC9, AC2)', () => {
  const r = run(section(1, { mt: '**Modules touched:** /a, /b, /c, /d' }), [], MAP);
  assert.strictEqual(r.code, 0, 'a split line is not a failure');
  assert.ok(r.out.includes('split: story 1 touches 4 modules'), r.out);
  assert.ok(r.out.includes('probably should be split'), r.out);
});

test('module-lines check does not flag exactly three modules (AC8)', () => {
  const r = run(section(1, { mt: '**Modules touched:** /a, /b, /c' }), [], MAP);
  assert.strictEqual(r.code, 0);
  assert.ok(!r.out.includes('split:'), r.out);
});

test('module-lines check counts a skill and its private agents as one module (AC8, AC2)', () => {
  const r = run(section(1, { mt: '**Modules touched:** /a, x-agent, y-agent, /b' }), [], MAP);
  assert.strictEqual(r.code, 0);
  assert.ok(!r.out.includes('split:'), 'a, x-agent, y-agent is one module, so two in all: ' + r.out);
  const over = run(section(1, { mt: '**Modules touched:** /a, x-agent, /b, /c, /d' }), [], MAP);
  assert.ok(over.out.includes('split: story 1 touches 4 modules'), 'companion: the count is by module, not by comma piece: ' + over.out);
});

test('module-lines check ignores text in parentheses when it splits Modules touched (AC8)', () => {
  const r = run(section(1, { mt: '**Modules touched:** /a (one row, with its agent, x-agent), /b' }), [], MAP);
  assert.strictEqual(r.code, 0, 'companion: the check ran: ' + r.err);
  assert.ok(!r.out.includes('split:'), r.out);
  const four = run(section(1, { mt: '**Modules touched:** /a (x), /b (y), /c (z), /d (w)' }), [], MAP);
  assert.ok(four.out.includes('split: story 1 touches 4 modules'), 'companion: four modules with notes still split: ' + four.out);
});

test('module-lines check strips parentheses nested three deep (AC8)', () => {
  const r = run(section(1, { mt: '**Modules touched:** /a (p, (q (r))), /b, /c' }), [], MAP);
  assert.strictEqual(r.code, 0, r.err);
  assert.ok(!r.out.includes('split:'), 'three modules, notes ignored at any depth: ' + r.out);
});

test('module-lines check warns on stderr when the map found by itself cannot be read (AC2)', () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'CONTEXT.md'));
    const file = path.join(dir, 'plan.md');
    fs.writeFileSync(file, section(1));
    const r = spawnSync(process.execPath, [SCRIPT, 'check', file], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(/CONTEXT\.md/.test(r.stderr) && /warn|cannot read/i.test(r.stderr), 'one-line warning expected: ' + r.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('module-lines check ignores a labelled line inside a code fence (AC3)', () => {
  const quoted = section(1, { mt: null }).replace('**Files:**', '```\n**Modules touched:** /a\n```\n\n**Files:**');
  const r = run(quoted);
  assert.strictEqual(r.code, 1);
  assert.ok(r.out.includes('"Modules touched" is missing'), r.out);
  const first = section(1, { mt: '**Modules touched:** /real' }).replace('## Story #1 — title\n', '## Story #1 — title\n\n```\n**Modules touched:** none\n```\n');
  const ok = run(first, [], MAP);
  assert.strictEqual(ok.code, 0, 'companion: the real line outside the fence is still read: ' + ok.out);
});

test('module-lines check without a map counts the comma pieces (AC2, Q13)', () => {
  const r = run(section(1, { mt: '**Modules touched:** a, b, c, d' }));
  assert.strictEqual(r.code, 0);
  assert.ok(r.out.includes('split: story 1 touches 4 modules'), r.out);
});

// ── story #6j2mgpPg5jc5MmF2: the plan gate shows interface changes (rules/modules.md, "Interface first") ──

const FILE = 'skills/z/SKILL.md';
const IC = '**Interface changes:** /z — Inputs gain --d';
// A work folder whose skills/z/SKILL.md has an Interface block; `inputs` is its Inputs line.
function rootWith(inputs) {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'skills', 'z'), { recursive: true });
  fs.writeFileSync(path.join(root, FILE), ['---', 'name: z', '---', '', '## Interface', '', inputs, '**Outputs:** a report', '', '## Body', '', 'text', ''].join('\n'));
  return root;
}
const entry = (before, after, part = 'Inputs') => [
  `- /z — ${FILE} — ${part}`, `  - Before: ${before}`, `  - After: ${after}`,
].join('\n');
const withEntry = (sec, e) => sec.replace('**Files:**', `**Interface before → after:**\n${e}\n\n**Files:**`);
function runRoot(content, root, extra = []) {
  const dir = tmp();
  try {
    const file = path.join(dir, 'plan.md');
    fs.writeFileSync(file, content);
    const r = spawnSync(process.execPath, [SCRIPT, 'check', file, '--root', root, ...extra], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('module-lines check rejects an interface change with no before → after (AC1, AC6)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const r = runRoot(section(1, { ic: IC }), root);
    assert.strictEqual(r.code, 1, 'an interface change with no before → after must exit 1: ' + r.out);
    assert.ok(r.out.includes('story 1: "Interface changes" is not "none" but there is no "Interface before → after"'), r.out);
    const ok = runRoot(withEntry(section(1, { ic: IC }), entry('**Inputs:** a', '**Inputs:** a --d')), root);
    assert.strictEqual(ok.code, 0, 'companion: with the part it passes: ' + ok.out + ok.err);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines check rejects a Before that is not the current Interface line (AC2)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const r = runRoot(withEntry(section(1, { ic: IC }), entry('Inputs gain a flag', '**Inputs:** a --d')), root);
    assert.strictEqual(r.code, 1, 'a summary as Before must exit 1: ' + r.out);
    assert.ok(r.out.includes('story 1: Before for skills/z/SKILL.md Inputs is not its current Interface line'), r.out);
    const other = runRoot(withEntry(section(1, { ic: IC }), entry('**Inputs:** something else', '**Inputs:** a --d')), root);
    assert.strictEqual(other.code, 1, 'a whole line that is not in the block must exit 1: ' + other.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines check accepts a Before equal to an earlier story\'s After (AC3)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const one = withEntry(section(1, { ic: IC }), entry('**Inputs:** a', '**Inputs:** a --d'));
    const two = withEntry(section(2, { ic: IC }), entry('**Inputs:** a --d', '**Inputs:** a --d --e'));
    const r = runRoot(one + '\n' + two, root);
    assert.strictEqual(r.code, 0, 'a chained plan must exit 0: ' + r.out + r.err);
    assert.ok(r.out.includes('ask: story 2: Interface change — /z Inputs'), r.out);
    const reversed = runRoot(two + '\n' + one, root);
    assert.strictEqual(reversed.code, 1, 'companion: the later story first is not chained: ' + reversed.out);
    assert.ok(reversed.out.includes('Before for skills/z/SKILL.md Inputs is not its current Interface line'), reversed.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines check holds story 2 to the After of story 1, not to the original line (AC3)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const one = withEntry(section(1, { ic: IC }), entry('**Inputs:** a', '**Inputs:** a --d'));
    const stale = withEntry(section(2, { ic: IC }), entry('**Inputs:** a', '**Inputs:** a --e'));
    const r = runRoot(one + '\n' + stale, root);
    assert.strictEqual(r.code, 1, 'a Before that is the original line after story 1 rewrote it must exit 1: ' + r.out);
    assert.ok(r.out.includes('story 2: Before for skills/z/SKILL.md Inputs is not its current Interface line'), r.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines check does not take an Outputs line as the Before of an Inputs entry (AC2)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const r = runRoot(withEntry(section(1, { ic: IC }), entry('**Outputs:** a report', '**Inputs:** a --d')), root);
    assert.strictEqual(r.code, 1, 'an Outputs line as the Before of an Inputs entry must exit 1: ' + r.out);
    assert.ok(r.out.includes('story 1: Before for skills/z/SKILL.md Inputs is not its current Interface line'), r.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines check --story still feeds the earlier sections\' Afters (AC3)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const one = withEntry(section(1, { ic: IC }), entry('**Inputs:** a', '**Inputs:** a --d'));
    const two = withEntry(section(2, { ic: IC }), entry('**Inputs:** a --d', '**Inputs:** a --d --e'));
    const r = runRoot(one + '\n' + two, root, ['--story', '2']);
    assert.strictEqual(r.code, 0, 'story 2 of the chained plan must exit 0: ' + r.out + r.err);
    const alone = runRoot(two, root, ['--story', '2']);
    assert.strictEqual(alone.code, 1, 'companion: story 2 alone has no earlier After: ' + alone.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines check prints one ask line per interface change (AC4)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const r = runRoot(withEntry(section(1, { ic: IC }), entry('**Inputs:** a', '**Inputs:** a --d')), root);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('ask: story 1: Interface change — /z Inputs'), r.out);
    const two = entry('**Inputs:** a', '**Inputs:** a --d') + '\n' + entry('**Outputs:** a report', '**Outputs:** a report and x', 'Outputs');
    const m = runRoot(withEntry(section(1, { ic: IC }), two), root);
    assert.strictEqual(m.code, 0, m.out + m.err);
    assert.strictEqual((m.out.match(/ask: story 1: Interface change — /g) || []).length, 2, 'one ask line per entry: ' + m.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an all-"none" plan has nothing to ask (AC2, AC7)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const r = runRoot(section(1, { mt: '**Modules touched:** /z' }), root);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.strictEqual(r.out, '', 'one module and four "none" lines print nothing: ' + r.out);
    const asks = runRoot(section(1, { mt: '**Modules touched:** /z', ic: IC }), root);
    assert.strictEqual(asks.code, 1, 'companion: a non-"none" Interface changes is what makes the check demand more: ' + asks.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ── story #6j2mgpW6QCh94fc2: the story loop writes the approved Interface first ──
// `module-lines.js interface <plan> --story <sid> --root <dir>`: the file's `## Interface` block holds the
// After line and no longer the Before line.

function runInterface(content, root, extra = ['--story', '1']) {
  const dir = tmp();
  try {
    const file = path.join(dir, 'plan.md');
    fs.writeFileSync(file, content);
    const r = spawnSync(process.execPath, [SCRIPT, 'interface', file, '--root', root, ...extra], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const IFACE_PLAN = withEntry(section(1, { ic: IC }), entry('**Inputs:** a', '**Inputs:** a --d'));

test('module-lines interface accepts the approved After (AC1)', () => {
  const root = rootWith('**Inputs:** a --d');
  try {
    const r = runInterface(IFACE_PLAN, root);
    assert.strictEqual(r.code, 0, 'a block holding the After line must exit 0: ' + r.out + r.err);
    assert.strictEqual(r.out, '', 'nothing is printed on success: ' + r.out);
    const stale = runInterface(IFACE_PLAN, rootWith('**Inputs:** a'));
    assert.strictEqual(stale.code, 1, 'companion: the check can fail, a block still holding the Before exits 1');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines interface rejects a block that does not match (AC1, AC2)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const r = runInterface(IFACE_PLAN, root);
    assert.strictEqual(r.code, 1, 'a block still holding the Before line must exit 1: ' + r.out + r.err);
    assert.ok(r.out.includes('story 1: skills/z/SKILL.md Inputs does not match the approved After'), r.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines interface rejects a block holding both the After and the old Before line (AC2)', () => {
  const root = rootWith('**Inputs:** a\n**Inputs:** a --d');
  try {
    const r = runInterface(IFACE_PLAN, root);
    assert.strictEqual(r.code, 1, 'a duplicate part line (After present, Before still there) must exit 1: ' + r.out + r.err);
    assert.ok(r.out.includes('story 1: skills/z/SKILL.md Inputs does not match the approved After'), r.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines interface reads only the Interface block, never the body (AC2)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    // The After line sits in the body only; the Interface block still holds the Before.
    fs.appendFileSync(path.join(root, FILE), '\n**Inputs:** a --d\n');
    const r = runInterface(IFACE_PLAN, root);
    assert.strictEqual(r.code, 1, 'an After line outside the block does not count: ' + r.out + r.err);
    assert.ok(r.out.includes('does not match the approved After'), r.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines interface checks a story with Interface changes none and prints nothing (AC4)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const r = runInterface(section(1, { mt: '**Modules touched:** /z' }), root);
    assert.strictEqual(r.code, 0, 'no approved change means exit 0: ' + r.out + r.err);
    assert.strictEqual(r.out, '', 'nothing printed: ' + r.out);
    const two = IFACE_PLAN + '\n' + section(2, { mt: '**Modules touched:** /z' });
    const other = runInterface(two, rootWith('**Inputs:** a'), ['--story', '2']);
    assert.strictEqual(other.code, 0, 'only the named story is checked: ' + other.out + other.err);
    const named = runInterface(two, rootWith('**Inputs:** a'), ['--story', '1']);
    assert.strictEqual(named.code, 1, 'companion: story 1 of the same plan, same block, fails: ' + named.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines interface rejects an Interface changes line with no before → after (fix 10)', () => {
  const root = rootWith('**Inputs:** a');
  try {
    const r = runInterface(section(1, { ic: IC }), root);
    assert.strictEqual(r.code, 1, 'a non-"none" Interface changes with no entries must exit 1: ' + r.out + r.err);
    assert.ok(r.out.includes('story 1: "Interface changes" is not "none" but there is no "Interface before → after"'), r.out);
    const none = runInterface(section(1, { mt: '**Modules touched:** /z' }), root);
    assert.strictEqual(none.code, 0, 'companion: "none" with no entries stays exit 0: ' + none.out + none.err);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
