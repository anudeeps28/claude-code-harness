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
const EMPTY_CWD = tmp();
process.on('exit', () => fs.rmSync(EMPTY_CWD, { recursive: true, force: true }));
// Runs the script with `args` in an empty temp cwd so no test silently reads the repo's real CONTEXT.md.
function cli(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: EMPTY_CWD });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
function run(content, extra = [], map = null) {
  const dir = tmp();
  try {
    const file = path.join(dir, 'plan.md');
    fs.writeFileSync(file, content);
    const args = ['check', file, ...extra];
    if (map) {
      const m = path.join(dir, 'CONTEXT.md');
      fs.writeFileSync(m, map);
      args.push('--context', m);
    }
    return cli(args);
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
    const r = cli(['check', file]);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(/CONTEXT\.md/.test(r.err) && /warn|cannot read/i.test(r.err), 'one-line warning expected: ' + r.err);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('module-lines check ignores a labelled line inside a code fence (AC3)', () => {
  const quoted = section(1, { mt: null }).replace('**Files:**', '```\n**Modules touched:** /a\n```\n\n**Files:**');
  const r = run(quoted);
  assert.strictEqual(r.code, 1);
  assert.ok(r.out.includes('"Modules touched" is missing'), r.out);
  const first = section(1, { mt: '**Modules touched:** /b' }).replace('## Story #1 — title\n', '## Story #1 — title\n\n```\n**Modules touched:** none\n```\n');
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
    return cli(['check', file, '--root', root, ...extra]);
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
    return cli(['interface', file, '--root', root, ...extra]);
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

// ── story #6j2mgpcgg2P3hMMR: the builder's front doors (rules/modules.md, "What a builder is given") ──
// `module-lines.js front-doors <plan> --story <sid> [--context <CONTEXT.md>] [--root <dir>]`: the map path,
// then the `## Interface` block of each touched module and of each neighbour (depends on / used by).

const frow = (mod, agents, deps) => `| \`${mod}\` | skill | owns | ${agents} | ${deps} | [skills${mod}/SKILL.md#interface](skills${mod}/SKILL.md#interface) |`;
const FMAP = [
  '## Architecture map', '',
  '| Module | Kind | Owns | Private agents | Depends on | Interface |',
  '|---|---|---|---|---|---|',
  frow('/a', '`x-agent`', '/b'), frow('/b', '—', '—'), frow('/c', '—', '/a'), frow('/d', '—', '—'), '',
].join('\n');

// A work folder with CONTEXT.md and one SKILL.md per module, each block holding a line unique to it.
function frontRoot(withMap = true) {
  const root = tmp();
  for (const m of ['a', 'b', 'c', 'd']) {
    fs.mkdirSync(path.join(root, 'skills', m), { recursive: true });
    fs.writeFileSync(path.join(root, 'skills', m, 'SKILL.md'),
      ['---', `name: ${m}`, '---', '', '## Interface', '', `**Inputs:** door-line-of-${m}`, '', '## Body', '', `body-secret-of-${m}`, ''].join('\n'));
  }
  if (withMap) fs.writeFileSync(path.join(root, 'CONTEXT.md'), FMAP);
  return root;
}
function runDoors(touched, root, extra = []) {
  const dir = tmp();
  try {
    const file = path.join(dir, 'plan.md');
    fs.writeFileSync(file, section(1, { mt: `**Modules touched:** ${touched}` }));
    return cli(['front-doors', file, '--story', '1', '--context', path.join(root, 'CONTEXT.md'), '--root', root, ...extra]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('module-lines front-doors prints the touched modules and their neighbours (AC2, AC4, AC5, AC6)', () => {
  const root = frontRoot();
  try {
    const r = runDoors('/a', root);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('Map: ' + path.join(root, 'CONTEXT.md')), 'the Map line names the map path: ' + r.out);
    assert.ok(r.out.includes('### /a'), 'touched module: ' + r.out);
    assert.ok(r.out.includes('### /b'), 'a module /a depends on: ' + r.out);
    assert.ok(r.out.includes('### /c'), 'a module that depends on /a: ' + r.out);
    for (const m of ['a', 'b', 'c']) assert.ok(r.out.includes(`**Inputs:** door-line-of-${m}`), `the Interface block text of /${m}: ` + r.out);
    assert.ok(!r.out.includes('### /d'), 'an unrelated module is not printed: ' + r.out);
    assert.ok(!r.out.includes('door-line-of-d'), 'nor its block: ' + r.out);
    assert.ok(!r.out.includes('body-secret-of-'), 'only the Interface block, never the body: ' + r.out);
    const solo = runDoors('/d', root);
    assert.ok(solo.out.includes('### /d') && !solo.out.includes('### /a'), 'companion: /d has no neighbours, the output follows the plan: ' + solo.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines front-doors resolves a private agent to its owner\'s row (AC1)', () => {
  const root = frontRoot();
  try {
    const r = runDoors('x-agent', root);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('### x-agent'), 'the agent is named on its own: ' + r.out);
    assert.ok(r.out.includes('### /b') && r.out.includes('**Inputs:** door-line-of-b'), 'neighbour from the owner\'s Depends on: ' + r.out);
    assert.ok(r.out.includes('### /c') && r.out.includes('**Inputs:** door-line-of-c'), 'neighbour from the owner\'s users: ' + r.out);
    assert.ok(!r.out.includes('### /d'), 'companion: the unrelated module stays out: ' + r.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines front-doors with no map says so and exits 0 (AC2, AC4, Q13)', () => {
  const root = frontRoot(false);
  try {
    const r = runDoors('/a', root);
    assert.strictEqual(r.code, 0, 'never a stop: ' + r.out + r.err);
    assert.ok(r.out.includes('no architecture map: ' + path.join(root, 'CONTEXT.md')), r.out);
    assert.ok(!/^Map: /m.test(r.out), 'no Map: line for a map that is not there: ' + r.out);
    assert.ok(r.out.includes('**Inputs:** door-line-of-a'), 'the touched module it can find by path is still printed: ' + r.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ── front-doors --files: the doors for changed files, when a fix has no single plan story ──
// `module-lines.js front-doors --files <path,...> [--context <CONTEXT.md>] [--root <dir>]`

function runFiles(files, root, extra = []) {
  return cli(['front-doors', '--files', files, '--context', path.join(root, 'CONTEXT.md'), '--root', root, ...extra]);
}

test('module-lines front-doors --files maps a file in a skill folder to its module and neighbours (AC2)', () => {
  const root = frontRoot();
  try {
    const r = runFiles('skills/a/bin/tool.js', root);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('Map: ' + path.join(root, 'CONTEXT.md')), 'the Map line: ' + r.out);
    assert.ok(r.out.includes('### /a'), 'the module the file lies in: ' + r.out);
    assert.ok(r.out.includes('### /b') && r.out.includes('### /c'), 'its neighbours both ways: ' + r.out);
    assert.ok(r.out.includes('**Inputs:** door-line-of-a'), 'the Interface block: ' + r.out);
    assert.ok(!r.out.includes('### /d') && !r.out.includes('body-secret-of-'), 'nothing unrelated, no body: ' + r.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines front-doors --files maps an agent file through its owner row (AC2)', () => {
  const root = frontRoot();
  try {
    fs.mkdirSync(path.join(root, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(root, 'agents', 'x-agent.md'), ['---', 'name: x-agent', '---', '', '## Interface', '', '**Inputs:** door-line-of-x-agent', '', '## Body', ''].join('\n'));
    const r = runFiles('agents/x-agent.md', root);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('### x-agent') && r.out.includes('**Inputs:** door-line-of-x-agent'), 'the agent on its own: ' + r.out);
    assert.ok(r.out.includes('### /b') && r.out.includes('### /c'), 'the owner skill\'s neighbours: ' + r.out);
    assert.ok(!r.out.includes('### /d'), 'companion: the unrelated module stays out: ' + r.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines front-doors --files lists a file in no module as such and exits 0 (AC2)', () => {
  const root = frontRoot();
  try {
    const r = runFiles('docs/notes.md,skills/d/SKILL.md', root);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('no module: docs/notes.md'), 'the path in no module is listed as such: ' + r.out);
    assert.ok(r.out.includes('### /d'), 'companion: the other file still maps: ' + r.out);
    assert.ok(!r.out.includes('no module: skills/d/SKILL.md'), 'a mapped file is not listed as in no module: ' + r.out);
    const bad = cli(['front-doors', '--files']);
    assert.strictEqual(bad.code, 2, 'companion: --files with no value is a usage error');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ── story #6j2mgppXMMv3Rqv2: flag a build that touches an unlisted module (rules/modules.md [L137]) ──
// `module-lines.js touched <plan> --story <sid> [--context <CONTEXT.md>] -- <paths...>`: prints
// `unlisted <module>: <path>` for each path in a module the story's Modules touched line does not list, exit 1.

function runTouched(touched, paths, { map = FMAP, extra = [] } = {}) {
  const dir = tmp();
  try {
    const file = path.join(dir, 'plan.md');
    fs.writeFileSync(file, section(1, { mt: `**Modules touched:** ${touched}` }));
    const args = ['touched', file, '--story', '1'];
    if (map) {
      const m = path.join(dir, 'CONTEXT.md');
      fs.writeFileSync(m, map);
      args.push('--context', m);
    }
    return cli([...args, ...extra, '--', ...paths]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('module-lines touched flags a file in an unlisted module (AC1)', () => {
  const r = runTouched('/a', ['skills/a/x.js', 'skills/b/y.js']);
  assert.strictEqual(r.code, 1, 'an unlisted module must exit 1: ' + r.out + r.err);
  assert.ok(r.out.includes('unlisted /b: skills/b/y.js'), r.out);
  assert.ok(!r.out.includes('skills/a/x.js'), 'the listed module is not named: ' + r.out);
});

test('module-lines touched passes a diff of listed modules only (AC2)', () => {
  const r = runTouched('/a', ['skills/a/x.js', 'skills/a/SKILL.md']);
  assert.strictEqual(r.code, 0, r.out + r.err);
  assert.strictEqual(r.out, '', 'nothing is printed: ' + r.out);
  const bad = runTouched('/a', ['skills/a/x.js', 'skills/c/SKILL.md']);
  assert.strictEqual(bad.code, 1, 'companion: the same call with a file of /c is flagged');
});

test('module-lines touched never flags files of no module (AC2)', () => {
  const free = ['rules/r.md', 'docs/d.md', 'CONTEXT.md', 'README.md', 'tasks/t.md', 'agents/__tests__/t.test.js'];
  const r = runTouched('/a', free);
  assert.strictEqual(r.code, 0, r.out + r.err);
  assert.strictEqual(r.out, '', 'nothing is printed: ' + r.out);
  const more = runTouched('/a', ['templates/t.md', 'examples/e.md']);
  assert.strictEqual(more.code, 0, 'templates/ and examples/ map to no module: ' + more.out);
  const bad = runTouched('/a', [...free, 'skills/b/y.js']);
  assert.strictEqual(bad.code, 1, 'companion: a module file among them is still flagged');
  assert.ok(bad.out.includes('unlisted /b: skills/b/y.js'), bad.out);
});

test('module-lines touched flags a private agent not listed (AC1, AC2, Q7)', () => {
  const r = runTouched('/a', ['agents/x-agent.md']);
  assert.strictEqual(r.code, 1, 'x-agent is private to /a but only /a is listed: ' + r.out + r.err);
  assert.ok(r.out.includes('unlisted x-agent: agents/x-agent.md'), r.out);
  const ok = runTouched('/a, x-agent', ['agents/x-agent.md']);
  assert.strictEqual(ok.code, 0, 'companion: listing the agent passes: ' + ok.out);
});

test('module-lines touched does not let a listed private agent list its whole owner skill (AC1, AC2)', () => {
  const r = runTouched('x-agent', ['skills/a/y.js']);
  assert.strictEqual(r.code, 1, r.out + r.err);
  assert.ok(r.out.includes('unlisted /a: skills/a/y.js'), r.out);
  const ok = runTouched('x-agent', ['agents/x-agent.md']);
  assert.strictEqual(ok.code, 0, 'companion: the agent itself is listed: ' + ok.out);
});

// A map that HAS agent rows, as the real one does: an agent row's Interface file is agents/<n>.md.
const AMAP = FMAP + '| `x-agent` | agent (private) | owns | — | — | [agents/x-agent.md#interface](agents/x-agent.md#interface) |\n'
  + '| `z-agent` | agent (shared) | owns | — | — | [agents/z-agent.md#interface](agents/z-agent.md#interface) |\n';

test('module-lines touched maps only agents/<name>.md to an agent row, never a deeper path (AC2)', () => {
  const r = runTouched('/b', ['agents/__tests__/t.test.js', 'agents/helper.js'], { map: AMAP });
  assert.strictEqual(r.code, 0, 'a path under agents/ that is not agents/<name>.md is in no module: ' + r.out + r.err);
  assert.strictEqual(r.out, '', r.out);
  const bad = runTouched('/b', ['agents/z-agent.md'], { map: AMAP });
  assert.strictEqual(bad.code, 1, 'companion: an agent file is still flagged');
  assert.ok(bad.out.includes('unlisted z-agent: agents/z-agent.md'), bad.out);
});

test('module-lines front-doors --files maps agents/ paths as touched does (AC2)', () => {
  const root = frontRoot();
  try {
    fs.writeFileSync(path.join(root, 'CONTEXT.md'), AMAP);
    const r = runFiles('agents/__tests__/t.test.js', root);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('no module: agents/__tests__/t.test.js'), r.out);
    assert.ok(!r.out.includes('### x-agent'), 'not the first agent row: ' + r.out);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines touched counts an unreadable --context as no map (AC2, Q13)', () => {
  const r = runTouched('/a', ['skills/b/y.js'], { map: null, extra: ['--context', path.join(os.tmpdir(), 'no-such-dir-xyz', 'CONTEXT.md')] });
  assert.strictEqual(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes('no architecture map: skills/b/y.js'), r.out);
});

test('module-lines touched is a usage error without --, without --story, or for a missing story (AC1)', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'plan.md');
    fs.writeFileSync(file, section(1, { mt: '**Modules touched:** /a' }));
    const go = (...a) => cli(['touched', file, ...a]);
    assert.strictEqual(go('--story', '1').code, 2, 'no -- is a usage error');
    assert.strictEqual(go('--', 'skills/a/x.js').code, 2, 'no --story is a usage error');
    const missing = go('--story', '9', '--', 'skills/a/x.js');
    assert.strictEqual(missing.code, 2, 'a missing story section is a usage error');
    assert.ok(/no "## Story #9" section/.test(missing.err), missing.err);
    assert.strictEqual(go('--story', '1', '--', 'skills/a/x.js').code, 0, 'companion: the same call with --story 1 passes');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('module-lines touched names every unlisted path, one line each (AC1)', () => {
  const r = runTouched('/a', ['skills/b/y.js', 'skills/d/z.js', 'skills/b/w.js']);
  assert.strictEqual(r.code, 1);
  const lines = r.out.trim().split('\n');
  assert.deepStrictEqual(lines, ['unlisted /b: skills/b/y.js', 'unlisted /d: skills/d/z.js', 'unlisted /b: skills/b/w.js']);
});

test('module-lines touched with no map says so and exits 0 (AC2, Q13)', () => {
  const r = runTouched('/a', ['skills/b/y.js'], { map: null });
  assert.strictEqual(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes('no architecture map: skills/b/y.js'), r.out);
  assert.ok(!r.out.includes('unlisted'), r.out);
});

// ── Feature panel fixes: nothing read outside --root (A01), --paths-file (A03), the real map (locality) ──

// A folder D holding the work folder D/root and a file D/outside.md that is not inside it.
function outsideRoot() {
  const dir = tmp();
  const root = path.join(dir, 'root');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(dir, 'outside.md'), ['## Interface', '', '**Inputs:** secret-outside-line', '', '## Body', ''].join('\n'));
  return { dir, root };
}

test('module-lines check never reads a file outside --root (A01)', () => {
  const { dir, root } = outsideRoot();
  try {
    const plan = withEntry(section(1, { ic: IC }), entry('**Inputs:** secret-outside-line', '**Inputs:** x').replace(FILE, '../outside.md'));
    const r = runRoot(plan, root);
    assert.strictEqual(r.code, 1, r.out + r.err);
    assert.ok(r.out.includes('outside work folder: ../outside.md'), r.out);
    assert.ok(!r.out.includes('is not its current Interface line'), 'the file is not read, so its line is not judged: ' + r.out);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('module-lines interface never reads a file outside --root (A01)', () => {
  const { dir, root } = outsideRoot();
  try {
    const plan = withEntry(section(1, { ic: IC }), entry('**Inputs:** a', '**Inputs:** secret-outside-line').replace(FILE, '../outside.md'));
    const r = runInterface(plan, root);
    assert.strictEqual(r.code, 1, r.out + r.err);
    assert.ok(r.out.includes('outside work folder: ../outside.md'), r.out);
    assert.ok(!r.out.includes('does not match the approved After'), r.out);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('module-lines front-doors never prints a block from outside --root (A01)', () => {
  const { dir, root } = outsideRoot();
  try {
    const map = FMAP.replace('skills/b/SKILL.md#interface](skills/b/SKILL.md#interface)', '../outside.md#interface](../outside.md#interface)');
    assert.ok(map.includes('../outside.md'), 'the planted map row is in place');
    fs.writeFileSync(path.join(root, 'CONTEXT.md'), map);
    const r = runDoors('/b', root);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('outside work folder: ../outside.md'), r.out);
    assert.ok(!r.out.includes('secret-outside-line'), 'the outside block is never printed: ' + r.out);
    const guessed = runDoors('../outside', root);
    assert.ok(!guessed.out.includes('secret-outside-line'), 'a module name from the plan cannot reach outside either: ' + guessed.out);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('module-lines front-doors --paths-file reads one path per line (A03)', () => {
  const root = frontRoot();
  try {
    const list = path.join(root, 'paths.txt');
    fs.writeFileSync(list, 'docs/notes; echo $(id).md\nskills/d/SKILL.md\n\n');
    const r = cli(['front-doors', '--paths-file', list, '--context', path.join(root, 'CONTEXT.md'), '--root', root]);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('no module: docs/notes; echo $(id).md'), 'a path with odd characters stays one path: ' + r.out);
    assert.ok(r.out.includes('### /d'), r.out);
    const missing = cli(['front-doors', '--paths-file', path.join(root, 'nope.txt'), '--root', root]);
    assert.strictEqual(missing.code, 2, 'an unreadable list is a usage error');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines touched --paths-file reads one path per line and needs no -- (A03)', () => {
  const dir = tmp();
  try {
    const plan = path.join(dir, 'plan.md');
    fs.writeFileSync(plan, section(1, { mt: '**Modules touched:** /a' }));
    fs.writeFileSync(path.join(dir, 'CONTEXT.md'), FMAP);
    const list = path.join(dir, 'paths.txt');
    fs.writeFileSync(list, 'skills/a/x.js\nskills/b/y; echo $(id).js\n');
    const r = cli(['touched', plan, '--story', '1', '--context', path.join(dir, 'CONTEXT.md'), '--paths-file', list]);
    assert.strictEqual(r.code, 1, r.out + r.err);
    assert.deepStrictEqual(r.out.trim().split('\n'), ['unlisted /b: skills/b/y; echo $(id).js']);
    const none = cli(['touched', plan, '--story', '1', '--context', path.join(dir, 'CONTEXT.md')]);
    assert.strictEqual(none.code, 2, 'companion: neither -- nor --paths-file is a usage error');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('module-lines reads the real CONTEXT.md /implement row by column (locality, architecture #5)', () => {
  const repo = path.join(__dirname, '..', '..', '..');
  const doors = (file) => cli(['front-doors', '--files', file, '--context', path.join(repo, 'CONTEXT.md'), '--root', repo]).out;
  const heads = (out) => out.split('\n').filter((l) => l.startsWith('### '));
  const skill = doors('skills/implement/SKILL.md');
  assert.ok(skill.includes('### /implement (skills/implement/SKILL.md)'), 'owner row and its Interface link: ' + skill);
  assert.ok(heads(skill).length > 1, 'Depends on is not empty, so /implement has neighbours: ' + heads(skill));
  for (const agent of ['story-builder', 'implement-planner-agent']) {
    const out = doors(`agents/${agent}.md`);
    assert.ok(heads(out).some((h) => h.startsWith(`### ${agent} `)), `${agent} is named on its own: ` + out);
    assert.ok(heads(out).length > 1, `${agent} is in the Private agents column of a row, so its neighbours come from that row: ` + out);
  }
});

// ── Second panel review, N1: a symlink inside --root whose real path is outside it is outside (security) ──
// insideRoot must compare real paths, so a link in the work folder cannot be used to read or print a file
// from elsewhere. `touched` reads no file under --root (it maps path text to modules), so it has no read to refuse.

const SECRET = 'secret-outside-line';
// D/root (the work folder), D/outside.md (a file with an Interface block) and D/outside-dir/{z,b}/SKILL.md.
function linkWorld() {
  const dir = tmp();
  const root = path.join(dir, 'root');
  fs.mkdirSync(root);
  const block = ['## Interface', '', `**Inputs:** ${SECRET}`, '', '## Body', ''].join('\n');
  fs.writeFileSync(path.join(dir, 'outside.md'), block);
  for (const m of ['z', 'b']) {
    fs.mkdirSync(path.join(dir, 'outside-dir', m), { recursive: true });
    fs.writeFileSync(path.join(dir, 'outside-dir', m, 'SKILL.md'), block);
  }
  return { dir, root };
}
// Makes `link` point at `target`; false when the platform refuses symlinks (the test is then skipped).
function symlinkOrSkip(t, target, link) {
  try { fs.mkdirSync(path.dirname(link), { recursive: true }); fs.symlinkSync(target, link); return true; } catch { t.skip('symlinks are not available here'); return false; }
}
const Z_BEFORE = entry(`**Inputs:** ${SECRET}`, '**Inputs:** x');

test('module-lines check refuses a file that is a symlink to outside --root (N1)', (t) => {
  const { dir, root } = linkWorld();
  try {
    if (!symlinkOrSkip(t, path.join(dir, 'outside.md'), path.join(root, FILE))) return;
    const r = runRoot(withEntry(section(1, { ic: IC }), Z_BEFORE), root);
    assert.strictEqual(r.code, 1, r.out + r.err);
    assert.ok(r.out.includes(`outside work folder: ${FILE}`), r.out);
    assert.ok(!r.out.includes('is not its current Interface line'), 'the linked file is not read: ' + r.out);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('module-lines check refuses a file under a symlinked directory that leads outside --root (N1)', (t) => {
  const { dir, root } = linkWorld();
  try {
    if (!symlinkOrSkip(t, path.join(dir, 'outside-dir'), path.join(root, 'skills'))) return;
    const r = runRoot(withEntry(section(1, { ic: IC }), Z_BEFORE), root);
    assert.strictEqual(r.code, 1, r.out + r.err);
    assert.ok(r.out.includes(`outside work folder: ${FILE}`), r.out);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('module-lines interface refuses a symlinked file and a symlinked directory leading outside --root (N1)', (t) => {
  const plan = withEntry(section(1, { ic: IC }), entry('**Inputs:** a', `**Inputs:** ${SECRET}`));
  const a = linkWorld();
  const b = linkWorld();
  try {
    if (!symlinkOrSkip(t, path.join(a.dir, 'outside.md'), path.join(a.root, FILE))) return;
    const file = runInterface(plan, a.root);
    assert.strictEqual(file.code, 1, file.out + file.err);
    assert.ok(file.out.includes(`outside work folder: ${FILE}`), file.out);
    assert.ok(!file.out.includes('does not match the approved After'), 'the linked file is not read: ' + file.out);
    if (!symlinkOrSkip(t, path.join(b.dir, 'outside-dir'), path.join(b.root, 'skills'))) return;
    const dirLink = runInterface(plan, b.root);
    assert.strictEqual(dirLink.code, 1, dirLink.out + dirLink.err);
    assert.ok(dirLink.out.includes(`outside work folder: ${FILE}`), dirLink.out);
  } finally { for (const w of [a, b]) fs.rmSync(w.dir, { recursive: true, force: true }); }
});

test('module-lines front-doors never prints a block through a symlink that leads outside --root (N1)', (t) => {
  const { dir, root } = linkWorld();
  try {
    const r0 = frontRoot();
    fs.cpSync(r0, root, { recursive: true });
    fs.rmSync(r0, { recursive: true, force: true });
    fs.rmSync(path.join(root, 'skills', 'b', 'SKILL.md'));
    if (!symlinkOrSkip(t, path.join(dir, 'outside.md'), path.join(root, 'skills', 'b', 'SKILL.md'))) return;
    const file = runDoors('/b', root);
    assert.strictEqual(file.code, 0, file.out + file.err);
    assert.ok(file.out.includes('outside work folder: skills/b/SKILL.md'), file.out);
    assert.ok(!file.out.includes(SECRET), 'the outside block is never printed: ' + file.out);
    fs.rmSync(path.join(root, 'skills', 'b'), { recursive: true, force: true });
    if (!symlinkOrSkip(t, path.join(dir, 'outside-dir', 'b'), path.join(root, 'skills', 'b'))) return;
    const dirLink = runDoors('/b', root);
    assert.ok(dirLink.out.includes('outside work folder: skills/b/SKILL.md'), dirLink.out);
    assert.ok(!dirLink.out.includes(SECRET), 'a symlinked directory leaks nothing either: ' + dirLink.out);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('module-lines front-doors --files and --paths-file never print a block through a symlink (N1)', (t) => {
  const { dir, root } = linkWorld();
  try {
    const r0 = frontRoot();
    fs.cpSync(r0, root, { recursive: true });
    fs.rmSync(r0, { recursive: true, force: true });
    fs.rmSync(path.join(root, 'skills', 'b', 'SKILL.md'));
    if (!symlinkOrSkip(t, path.join(dir, 'outside.md'), path.join(root, 'skills', 'b', 'SKILL.md'))) return;
    const list = path.join(dir, 'paths.txt');
    fs.writeFileSync(list, 'skills/b/SKILL.md\n');
    const ctx = path.join(root, 'CONTEXT.md');
    for (const args of [['--files', 'skills/b/SKILL.md'], ['--paths-file', list]]) {
      const r = cli(['front-doors', ...args, '--context', ctx, '--root', root]);
      assert.strictEqual(r.code, 0, r.out + r.err);
      assert.ok(r.out.includes('outside work folder: skills/b/SKILL.md'), args[0] + ': ' + r.out);
      assert.ok(!r.out.includes(SECRET), args[0] + ' prints nothing from outside --root: ' + r.out);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── Interface gaps: `touched --gaps <comma list of modules>` (round-3 review, item 1) ──
// A module a builder reported an `Interface gap:` for may have its Interface file changed (a skill's SKILL.md,
// an agent's .md, a code module's README.md) without being "unlisted". Any other path of it, and any module
// not in --gaps, is still flagged. The script judges by path; the hunk rule is 6b's (SKILL.md).

const GMAP = AMAP + '| `hooks` | code | owns | — | — | [hooks/README.md#interface](hooks/README.md#interface) |\n';

test('module-lines touched --gaps lets a gap module\'s Interface file through (round 3, item 1)', () => {
  const r = runTouched('/a', ['skills/b/SKILL.md'], { extra: ['--gaps', '/b'] });
  assert.strictEqual(r.code, 0, 'the Interface file of a gap module is not unlisted: ' + r.out + r.err);
  assert.strictEqual(r.out, '', r.out);
  const bad = runTouched('/a', ['skills/b/SKILL.md']);
  assert.strictEqual(bad.code, 1, 'companion: without --gaps the same path is flagged');
});

test('module-lines touched --gaps covers an agent file and a code-module README (round 3, item 1)', () => {
  const r = runTouched('/a', ['agents/z-agent.md', 'hooks/README.md'], { map: GMAP, extra: ['--gaps', 'z-agent,hooks'] });
  assert.strictEqual(r.code, 0, r.out + r.err);
  assert.strictEqual(r.out, '', r.out);
  const bad = runTouched('/a', ['agents/z-agent.md', 'hooks/README.md'], { map: GMAP });
  assert.strictEqual(bad.code, 1, 'companion: without --gaps both are flagged: ' + bad.out);
});

test('module-lines touched --gaps still flags other paths of a gap module (round 3, item 1)', () => {
  const r = runTouched('/a', ['skills/b/SKILL.md', 'skills/b/bin/x.js'], { extra: ['--gaps', '/b'] });
  assert.strictEqual(r.code, 1, 'the gap module\'s code is still unlisted: ' + r.out + r.err);
  assert.ok(r.out.includes('unlisted /b: skills/b/bin/x.js'), r.out);
  assert.ok(!r.out.includes('skills/b/SKILL.md'), 'its Interface file is not named: ' + r.out);
});

test('module-lines touched --gaps does not free a module that is not in the list (round 3, item 1)', () => {
  const r = runTouched('/a', ['skills/b/SKILL.md', 'skills/c/SKILL.md'], { extra: ['--gaps', '/b'] });
  assert.strictEqual(r.code, 1, r.out + r.err);
  assert.ok(r.out.includes('unlisted /c: skills/c/SKILL.md'), r.out);
  assert.ok(!r.out.includes('skills/b/SKILL.md'), 'companion: /b, in --gaps, is free: ' + r.out);
});

test('module-lines touched keeps --paths-file working next to --gaps (round 3, item 1)', () => {
  const dir = tmp();
  try {
    const plan = path.join(dir, 'plan.md');
    fs.writeFileSync(plan, section(1, { mt: '**Modules touched:** /a' }));
    const ctx = path.join(dir, 'CONTEXT.md');
    fs.writeFileSync(ctx, FMAP);
    const list = path.join(dir, 'paths.txt');
    fs.writeFileSync(list, 'skills/b/SKILL.md\nskills/c/y.js\n');
    const r = cli(['touched', plan, '--story', '1', '--context', ctx, '--gaps', '/b', '--paths-file', list]);
    assert.strictEqual(r.code, 1, r.out + r.err);
    assert.ok(r.out.includes('unlisted /c: skills/c/y.js') && !r.out.includes('skills/b/SKILL.md'), r.out);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── round 4, item 2: --gaps names match the map's exact name (a skill `/foo` and an agent `foo` are two modules) ──

const FOOMAP = FMAP + '| `/foo` | skill | owns | — | — | [skills/foo/SKILL.md#interface](skills/foo/SKILL.md#interface) |\n'
  + '| `foo` | agent (shared) | owns | — | — | [agents/foo.md#interface](agents/foo.md#interface) |\n';

test('module-lines touched --gaps foo (an agent) does not free the skill /foo\'s SKILL.md (round 4, item 2)', () => {
  const r = runTouched('/a', ['skills/foo/SKILL.md', 'agents/foo.md'], { map: FOOMAP, extra: ['--gaps', 'foo'] });
  assert.strictEqual(r.code, 1, 'the skill /foo is not in --gaps: ' + r.out + r.err);
  assert.ok(r.out.includes('unlisted /foo: skills/foo/SKILL.md'), r.out);
  assert.ok(!r.out.includes('agents/foo.md'), 'companion: the agent foo is free: ' + r.out);
});

test('module-lines touched --gaps /foo (a skill) does not free agents/foo.md (round 4, item 2)', () => {
  const r = runTouched('/a', ['skills/foo/SKILL.md', 'agents/foo.md'], { map: FOOMAP, extra: ['--gaps', '/foo'] });
  assert.strictEqual(r.code, 1, 'the agent foo is not in --gaps: ' + r.out + r.err);
  assert.ok(r.out.includes('unlisted foo: agents/foo.md'), r.out);
  assert.ok(!r.out.includes('skills/foo/SKILL.md'), 'companion: the skill /foo is free: ' + r.out);
});

// ── rules/app-modules.md: an app's map has four columns (Module | Owns | May depend on | Way in), names
// without backticks, and each module's Interface in the README.md beside its way in. ──

const APP_MAP = [
  '## Architecture map', '',
  '| Module | Owns | May depend on | Way in |',
  '|---|---|---|---|',
  '| billing | invoices | orders, shared | `src/billing/index.ts` |',
  '| orders | orders | shared | `src/orders/index.ts` |',
  '| search | search | shared | `src/search/index.ts` |',
  '| shared | helpers | — | `src/shared/index.ts` |', '',
].join('\n');

function appRoot() {
  const root = tmp();
  for (const m of ['billing', 'orders', 'search', 'shared']) {
    fs.mkdirSync(path.join(root, 'src', m), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', m, 'README.md'),
      [`# ${m}`, '', '## Interface', '', `**Inputs:** door-line-of-${m}`, '', '## Notes', '', `body-secret-of-${m}`, ''].join('\n'));
  }
  fs.writeFileSync(path.join(root, 'CONTEXT.md'), APP_MAP);
  return root;
}

test('module-lines touched reads an app map: a file of an unlisted business area is flagged', () => {
  const r = runTouched('billing', ['src/billing/pay.ts', 'src/search/find.ts'], { map: APP_MAP });
  assert.strictEqual(r.code, 1, 'an unlisted app module must exit 1: ' + r.out + r.err);
  assert.ok(r.out.includes('unlisted search: src/search/find.ts'), r.out);
  assert.ok(!r.out.includes('src/billing/pay.ts'), 'the listed module is not named: ' + r.out);
  const ok = runTouched('billing', ['src/billing/pay.ts', 'src/billing/README.md'], { map: APP_MAP });
  assert.strictEqual(ok.code, 0, 'companion: only the listed module passes: ' + ok.out + ok.err);
});

test('module-lines front-doors reads an app map: the README Interface of the module and its neighbours', () => {
  const root = appRoot();
  try {
    const r = runDoors('billing', root);
    assert.strictEqual(r.code, 0, r.out + r.err);
    for (const m of ['billing', 'orders', 'shared']) {
      assert.ok(r.out.includes(`### ${m} (src/${m}/README.md)`), `${m} is printed with its README: ${r.out}`);
      assert.ok(r.out.includes(`door-line-of-${m}`), `${m}'s Interface block is printed`);
    }
    assert.ok(!r.out.includes('door-line-of-search'), 'a module billing does not use is not printed');
    assert.ok(!r.out.includes('body-secret-of-billing'), 'only the Interface block is printed, never the body');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('module-lines reads an app map by column name, so an extra column does not shift the cells (live run, /architect added Kind)', () => {
  const withKind = APP_MAP
    .replace('| Module | Owns | May depend on | Way in |', '| Module | Kind | Owns | May depend on | Way in |')
    .replace('|---|---|---|---|', '|---|---|---|---|---|')
    .replace(/^\| (billing|orders|search|shared) \|/gm, '| $1 | module |');
  const r = runTouched('billing', ['src/billing/pay.ts', 'src/search/find.ts'], { map: withKind });
  assert.strictEqual(r.code, 1, 'the unlisted module is still flagged: ' + r.out + r.err);
  assert.ok(r.out.includes('unlisted search: src/search/find.ts'), r.out);
  const ok = runTouched('billing', ['src/billing/pay.ts'], { map: withKind });
  assert.strictEqual(ok.code, 0, 'companion: the listed module passes: ' + ok.out + ok.err);
});

test('module-lines keeps the underscores inside an app module name (user_accounts), stripping only italics around it', () => {
  const map = APP_MAP.replace('| search | search | shared | `src/search/index.ts` |', '| _user_accounts_ | accounts | shared | `src/user_accounts/index.ts` |');
  const r = runTouched('billing', ['src/user_accounts/login.ts'], { map });
  assert.strictEqual(r.code, 1, r.out + r.err);
  assert.ok(r.out.includes('unlisted user_accounts: src/user_accounts/login.ts'), r.out);
});

// ── story #6j9VxGV2mJ6RhX22: check rejects pieces naming no module and touched splits on ";" ──

test('module-lines check rejects a Modules touched piece that names no module and says how to write files of no module', () => {
  const r = run(section(1, { mt: '**Modules touched:** /a (x); plus files of no module: rules/a.md, docs/b.md' }), [], MAP);
  assert.strictEqual(r.code, 1, 'a piece naming no module must exit 1: ' + r.out + r.err);
  assert.ok(r.out.includes('story 1: "Modules touched" names "plus files of no module: rules/a.md", which is no module in the map'), r.out);
  assert.ok(r.out.includes('leave files of no module out'), r.out);
  assert.ok(r.out.includes('in parentheses after a module'), r.out);
  assert.ok(r.out.includes('none ('), r.out);
  assert.ok(!r.out.includes('names "/a"'), 'the valid module /a is not flagged: ' + r.out);
});

test('module-lines check names each bad piece on its own line', () => {
  const r = run(section(1, { mt: '**Modules touched:** /a, /nosuch, docs/x.md' }), [], MAP);
  assert.strictEqual(r.code, 1, r.out + r.err);
  const lines = r.out.trim().split('\n');
  assert.strictEqual(lines.length, 2, 'two bad pieces give two lines: ' + r.out);
  assert.ok(lines[0].includes('"/nosuch"') && lines[1].includes('"docs/x.md"'), r.out);
});

test('module-lines touched does not report a listed module when the line also holds a no-module note after ";"', () => {
  const r = runTouched('/a (x); plus files of no module: rules/a.md, docs/b.md', ['skills/a/x.js'], { map: FMAP });
  assert.strictEqual(r.code, 0, 'listed /a must not be flagged as unlisted: ' + r.out + r.err);
  assert.strictEqual(r.out, '');
});

test('module-lines check accepts modules with notes in parentheses, none (…), a private agent and an app module', () => {
  for (const [mt, map] of [
    ['**Modules touched:** /a (files of no module too: docs/x.md), /b', MAP],
    ['**Modules touched:** none (files of no module: docs/x.md)', MAP],
    ['**Modules touched:** x-agent', MAP],
    ['**Modules touched:** billing', APP_MAP],
  ]) {
    const r = run(section(1, { mt }), [], map);
    assert.strictEqual(r.code, 0, `${mt} must pass: ${r.out}${r.err}`);
    assert.strictEqual(r.out, '', `${mt} must print nothing: ${r.out}`);
  }
});

test('module-lines check with no readable map does not judge the names', () => {
  const r = run(section(1, { mt: '**Modules touched:** a, b, c, d' }));
  assert.strictEqual(r.code, 0, r.out + r.err);
  assert.ok(r.out.includes('split: story 1 touches 4 modules'), r.out);
});
