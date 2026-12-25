'use strict';
// Whole-repo questions: "does any file anywhere name X?" and "is this file gone?". Moved out of the /implement
// probes (one-build-skill, one-loop, panel-fixes, trustworthy-builds; story #6j2mgpH6529FcgJ2): a test of one
// module may not read every other module, so the question is asked here, in the boundary family that rules/modules.md
// lets read every module's files (check 5 carve-out). Same test names and assertion messages as the probes had.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { repoRoot } = require('./helpers.js');
const { readRequired } = require('../../skills/implement/bin/startup-check.js');

const SKIP = new Set(['node_modules', '.git', 'tasks', '.claude', '_local', 'coverage']);

// Every file in the repo, as `/`-separated paths relative to the root.
function repoFiles() {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!rel && SKIP.has(e.name)) continue;
      // dist/ is build output: a packaged app holds copies of the repo's files.
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else out.push(r);
    }
  };
  walk(repoRoot, '');
  return out.sort();
}
const FILES = repoFiles();
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');
const exists = (...p) => FILES.some((f) => f === p.join('/') || f.startsWith(`${p.join('/')}/`));
const flat = (t) => String(t).replace(/\s+/g, ' ');

// Every markdown file that is an instruction: agents/, rules/, skills/ (not their tests), README.md, CONTRIBUTING.md.
const instructionFiles = () => FILES.filter((f) => f.endsWith('.md')
  && ((/^(agents|rules|skills)\//.test(f) && !/(^|\/)(__tests__|node_modules)\//.test(f)) || f === 'README.md' || f === 'CONTRIBUTING.md'));

function hitsIn(re, files) {
  const hits = [];
  for (const f of files) read(f).split('\n').forEach((line, i) => { if (re.test(line)) hits.push(`${f}:${i + 1}`); });
  return hits;
}

// ── from one-build-skill.probe.test.js ───────────────────────────────

// A reference to a retired skill or agent. "/story-runner-agent", "tasks/stories/",
// "story/<sid>-slug" branch names, "issue/story" and a regex such as /story worktree/ are not
// references, so "/story" must start a word and be followed by an id, a flag, punctuation or the end.
const RETIRED = /(?<![\w/])\/story(?![\w/-]| worktree| \d+ is)|\brun-tasks\b|story-plan-agent|skills\/story\//;

// Files that may name them: history, the decision and its inventory, the installer code that removes
// them and its tests, the one README line and the TROUBLESHOOTING note that say they were retired,
// the phase-marker rule's back-compatibility line, and the probes that say what they replaced.
const ALLOWED = [
  /^CHANGELOG\.md$/, /^grill-summary\.md$/, /^\.planning\//, /^ARCHITECTURE\.md$/, /^docs\/adr\//,
  /^docs\/story-retirement-inventory\.md$/,
  /^install\/lib\/updater\.js$/, /^install\/__tests__\//,
  /^README\.md$/, /^TROUBLESHOOTING\.md$/, /^rules\/phase-markers\.md$/,
  /^skills\/implement\/__tests__\/(tdd-mode|one-build-skill)\.probe\.test\.js$/,
  // The frozen list of the titles and messages the probes keep (it copies this probe's own sentences), and this file.
  /^scripts\/__tests__\/probe-promises(-rework-(install|skills))?\.js$/, /^scripts\/__tests__\/boundaries-repo\.test\.js$/,
];

test('Retired_NoReferenceOutsideTheAllowedFiles', () => {
  // The pattern can fail: planted references are found, the allowed forms are not.
  assert.ok(RETIRED.test('Run /story 12 to build it.'), 'a planted reference to /story is found');
  assert.ok(RETIRED.test('see skills/story/SKILL.md'), 'a planted path into the retired skill is found');
  assert.ok(!RETIRED.test('the story-runner-agent and tasks/stories/ stay'), 'the allowed forms are not references');
  const hits = [];
  for (const f of FILES) {
    if (!/\.(md|js|json|sh|html|yml|yaml)$/.test(f) || f === 'feature-unit-grill-brief.md' || ALLOWED.some((re) => re.test(f))) continue;
    read(f).split('\n').forEach((line, i) => { if (RETIRED.test(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 120)}`); });
  }
  assert.deepStrictEqual(hits, [], `references to retired /story, /run-tasks or story-plan-agent:\n${hits.join('\n')}`);
});

// ── from one-loop.probe.test.js ──────────────────────────────────────

test('NothingNamesTheExecutor', () => {
  const re = /story-executor-agent/;
  assert.ok(re.test('spawn a story-executor-agent'), 'the pattern finds the name');
  const files = instructionFiles();
  assert.ok(files.length >= 20, `companion: at least 20 files were read (${files.length})`);
  assert.deepEqual(hitsIn(re, files), [], 'no agent, rule, skill, README or CONTRIBUTING line names the executor');
});

test('MustFailAndWaves_NoLongerExistInTheInstructions', () => {
  const files = instructionFiles();
  assert.ok(files.length >= 20, `companion: at least 20 files were read (${files.length})`);
  assert.deepEqual(hitsIn(/must_fail|parallel_group/, files), [], 'no must_fail or parallel_group in any instruction file');
});

test('PlanLint_Retired', () => {
  for (const f of [
    ['hooks', 'plan-lint-check.js'], ['hooks', 'lib', 'plan-lint.js'],
    ['hooks', '__tests__', 'plan-lint.test.js'], ['hooks', '__tests__', 'plan-lint-check.test.js'],
    ['scripts', 'tdd-rig.js'],
  ]) assert.ok(!exists(...f), `${f.join('/')} is deleted`);
});

test('Troubleshoot_NothingSendsWorkToIt', () => {
  const re = /\/troubleshoot(?![\w-])|troubleshoot-investigator|skills\/troubleshoot/;
  assert.ok(re.test('route behavioral gaps to `/troubleshoot`.'), 'the pattern finds a route to it');
  assert.ok(!re.test('see TROUBLESHOOTING.md and /troubleshooting notes'), 'the pattern leaves the troubleshooting guide alone');
  const files = instructionFiles();
  assert.ok(files.length >= 20, `companion: at least 20 files were read (${files.length})`);
  assert.deepEqual(hitsIn(re, files), [], 'no skill, agent, rule, README or CONTRIBUTING line names /troubleshoot or its investigator');
});

// ── from panel-fixes.probe.test.js ───────────────────────────────────

test('Goal_HasOneHome_BriefForAStory_TestStrategyForAFeature', () => {
  // Every markdown file that is a live instruction: agents, skills, rules.
  const live = FILES.filter((f) => f.endsWith('.md') && /^(agents|skills|rules)\//.test(f) && !/(^|\/)(__tests__|node_modules)\//.test(f));
  assert.ok(live.length > 30, 'companion: the scan found the live instructions');
  const naming = live.filter((f) => /tasks\/stories\/<(?:id|sid)>\/test-strategy\.md/.test(read(f)));
  assert.deepEqual(naming, [], 'no live instruction names tasks/stories/<id>/test-strategy.md');
});

// ── from trustworthy-builds.probe.test.js ────────────────────────────

test('StartupCheck_EveryRequiredToolExistsInThisRepo', () => {
  for (const r of readRequired()) {
    const where = {
      agent: ['agents', `${r.name}.md`],
      skill: ['skills', r.name, 'SKILL.md'],
      'tracker-script': ['trackers', 'local', r.name],
      'code-platform-script': ['code-platform', 'github', r.name],
    }[r.kind];
    assert.ok(where, `unknown kind ${r.kind}`);
    assert.ok(exists(...where), `Required tools lists ${r.kind} ${r.name}, which is not in the repo (${where.join('/')})`);
  }
});

test('Names_NothingLaunchesTheOldAgentNames', () => {
  const offenders = FILES.filter((f) => /^(agents|skills|rules|templates)\//.test(f) && /\.(md|json)$/.test(f) && !/(^|\/)(__tests__|node_modules)\//.test(f))
    .filter((f) => /--agent (builder|reviewer)\b|"agent": "(builder|reviewer)"/.test(read(f)));
  assert.deepEqual(offenders, [], `still launch the old agent names: ${offenders.join(', ')}`);
});

// ── from install/__tests__/updater.test.js ───────────────────────────

// The hash in install's private lib/updater.js against hooks' file at the base release, read through git: a test
// of install may not read the hooks module's files, so the comparison of the two lives here.
test('Renamed_TheBaseReleaseHashOfHooksSecurityIsTheRealFilesHash', (t) => {
  let base;
  try {
    base = execFileSync('git', ['show', '321f444:hooks/SECURITY.md'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { t.skip('the base release is not in this clone'); return; }
  // updater.js is private to install (its README's Callable parts), so its RENAMED entry is read as text.
  const entry = read('install/lib/updater.js').match(/\[\s*'hooks\/SECURITY\.md'\s*,\s*'[^']*'\s*,\s*'([0-9a-f]{64})'\s*\]/);
  assert.ok(entry && entry[1], 'hooks/SECURITY.md carries the hash of its base-release content');
  assert.equal(entry[1], crypto.createHash('sha256').update(base).digest('hex'));
});

// The probes' absence checks that name files of other modules are asserted above; this one pins the helper itself.
test('the file walk finds this file and skips tasks/ and build output (AC2)', () => {
  assert.ok(exists('scripts', '__tests__', 'boundaries-repo.test.js'), 'the walk lists the repo');
  assert.ok(!FILES.some((f) => f.startsWith('tasks/')), 'tasks/ is not part of the repo walk');
  assert.ok(!FILES.some((f) => /(^|\/)dist\//.test(f)), 'dist/ is not part of the repo walk');
  assert.ok(flat(' a  b ') === ' a b ', 'companion: flat collapses whitespace');
});

// ── Windows-only tests run in CI (story #6j2VR4rpGGvvPPgR) ────────────
// A test skipped everywhere but Windows runs nowhere unless a step of a Windows job runs it.

// When a skip condition holds: 'off' Windows, 'on' it, or null when it says nothing about Windows. Its first
// Windows term counts (the platform test, or a constant holding one), turned round by "!" or by "? false".
function skipsWhen(condition, constants) {
  const terms = ["process\\.platform (?:===|!==) [\"']win32[\"']", ...[...constants.keys()].map((n) => `\\b${n}\\b`)];
  const found = condition.match(new RegExp(`(!)?(${terms.join('|')})(\\s*\\?\\s*false\\b)?`));
  if (!found) return null;
  const [, not, term, thenFalse] = found;
  const whenTrue = constants.get(term) ?? (term.includes('!==') ? 'off' : 'on');
  if (Boolean(not) === Boolean(thenFalse)) return whenTrue;
  return whenTrue === 'on' ? 'off' : 'on';
}

// The tests of one file that are skipped unless on Windows: by `skip:` in the options or by `.skip()` under an
// `if` in the body, or by a bare `return;` under an `if` one level inside the test (deeper is a callback's). A test
// reaches to the next one. Comment lines and lines of text in quotes are not code.
function windowsOnlyTests(file, text) {
  // A test's name on the line after "test(" is joined to it first, or it would go with the lines of text.
  const code = text.replace(/\r\n/g, '\n').replace(/^(\s*(?:test|it|describe)\()\n\s*/gm, '$1').replace(/^\s*(?:\/\/|["'`]).*$/gm, '');
  const constants = [...code.matchAll(/^const (\w+) = ([^\n]+)/gm)].reduce((known, [, name, value]) => {
    const when = skipsWhen(value, known);
    return when ? new Map([...known, [name, when]]) : known;
  }, new Map());
  // A helper at column 0 ends a test too: its block has no test name, so it is dropped.
  return code.split(/^(?=\s*(?:test|it|describe)\(|(?:async )?function |const )/m).flatMap((block) => {
    const name = block.match(/^\s*(?:test|it|describe)\((['"`])(.+?)\1/);
    const indent = block.match(/^([ \t]*)(?:test|it|describe)\(/m)?.[1] ?? '';
    const conditions = [
      ...block.matchAll(/\bskip:\s*([^,}\n]+)|\bif \(([^\n]*?)\)\s*\{?\s*(?:return\s+)?\w+\.skip\(/g),
      ...block.matchAll(new RegExp(`^${indent}  if \\(([^\\n]*?)\\)\\s*return;`, 'gm')),
    ];
    return name && conditions.some((m) => skipsWhen(m[1] ?? m[2], constants) === 'off') ? [{ file, name: name[2] }] : [];
  });
}

// The steps of the jobs that run on Windows: { run: text, dir: working-directory or '' }.
function windowsSteps(ci) {
  const lines = ci.replace(/\r\n/g, '\n').split('\n').filter((l) => !/^\s*#/.test(l));
  const jobs = lines.slice(lines.indexOf('jobs:') + 1).join('\n').split(/^(?= {2}[\w-]+:\s*$)/m);
  return jobs.filter((j) => /^ {4}runs-on:\s*windows/m.test(j))
    .flatMap((j) => j.split(/^ {6}- /m).slice(1))
    .map((step) => ({ run: step, dir: (step.match(/working-directory:\s*(\S+)/) || [])[1] || '' }));
}

// Whether a step runs that test: `node --test` naming its file (with a pattern that matches its name, when it
// has one), or `npm test` in the test's own package folder.
function stepRuns({ run, dir }, { file, name }) {
  if (dir) return /\bnpm test\b/.test(run) && file.startsWith(`${dir}/`);
  return run.split('\n').some((line) => {
    const command = line.match(/\bnode --test\b(.*)$/);
    if (!command || !command[1].split(/\s+/).includes(file)) return false;
    const pattern = command[1].match(/--test-name-pattern[= ](?:"([^"]*)"|'([^']*)'|(\S+))/);
    return !pattern || new RegExp(pattern[1] ?? pattern[2] ?? pattern[3]).test(name);
  });
}

const notRunOnWindows = (ci, tests) => {
  const steps = windowsSteps(ci);
  return tests.filter((t) => !steps.some((s) => stepRuns(s, t))).map((t) => `${t.file}: ${t.name}`);
};

test('Ci_WindowsJobRunsEveryWindowsOnlyTest (AC6)', () => {
  // The check can fail: planted tests and workflows.
  const planted = windowsOnlyTests('a/x.test.js', [
    "const WIN = process.platform === 'win32';",
    "test('Lock_Shim_One', { skip: process.platform !== 'win32' }, () => {});",
    "test('Lock_Shim_Two', { skip: !WIN }, () => {});",
    "test('Runs_Elsewhere', { skip: process.platform === 'win32' }, () => {});",
    "test('Runs_Everywhere', () => {});",
  ].join('\n'));
  assert.deepStrictEqual(planted.map((t) => t.name), ['Lock_Shim_One', 'Lock_Shim_Two']);
  const constants = [
    "const WIN = process.platform === 'win32';",
    "const POSIX_ONLY = process.platform === 'win32' ? 'why' : false;",
    "const NEEDS_WINDOWS = process.platform !== 'win32' ? 'why' : false;",
  ].join('\n');
  const namesIn = (...lines) => windowsOnlyTests('a/x.test.js', [constants, ...lines].join('\n')).map((t) => t.name);
  for (const [form, lines] of Object.entries({
    'a constant, then false': ["test('T', { skip: WIN ? false : 'windows only' }, () => {});"],
    'the condition and a reason': ["test('T', { skip: process.platform !== 'win32' && 'windows only' }, () => {});"],
    'options over several lines': ["test('T', {", '  timeout: 5,', "  skip: process.platform !== 'win32',", '}, () => {});'],
    'a skip in the body': ["test('T', (t) => {", "  if (process.platform !== 'win32') return t.skip('windows only');", '});'],
    'a skip in a block of the body': ["test('T', (t) => {", '  if (!WIN) {', "    t.skip('windows only');", '    return;', '  }', '});'],
    'a constant holding the reason': ["test('T', { skip: NEEDS_WINDOWS }, () => {});"],
    'the name on the next line': ['test(', "  'T',", '  { skip: !WIN },', '  () => {},', ');'],
    'win32 in double quotes': ["test('T', { skip: process.platform !== \"win32\" }, () => {});"],
    'a bare return in the body': ["test('T', () => {", '  if (!WIN) return;', '});'],
  })) assert.deepStrictEqual(namesIn(...lines), ['T'], form);
  for (const [form, lines] of Object.entries({
    'a POSIX constant': ["test('T', { skip: POSIX_ONLY }, () => {});"],
    'the Windows constant': ["test('T', { skip: WIN }, () => {});"],
    'a reason on Windows': ["test('T', { skip: WIN ? 'not on Windows' : false }, () => {});"],
    'false off Windows': ["test('T', { skip: !WIN ? false : 'not on Windows' }, () => {});"],
    'a skip in the body on Windows': ["test('T', (t) => {", "  if (process.platform === 'win32') return t.skip('POSIX only');", '});'],
    'a branch that skips nothing': ["test('T', () => {", '  if (!WIN) assert.ok(true);', '});'],
    'planted text in a string': ["test('T', () => {", '  "test(\'U\', { skip: !WIN }, () => {});",', '});'],
    'a bare return in a helper after the test': ["test('T', () => {});", '', 'function lockDown(f) {', '  if (!WIN) return;', '}'],
    'a bare return in a helper constant after the test': ["test('T', () => {});", 'const lockDown = (f) => {', '  if (!WIN) return;', '};'],
    'a bare return in a callback': ["test('T', () => {", '  files.forEach((f) => {', '    if (!WIN) return;', '  });', '  assert.ok(true);', '});'],
  })) assert.deepStrictEqual(namesIn(...lines), [], form);
  const workflow = (runsOn, command) => ['jobs:', '  win:', `    runs-on: ${runsOn}`, '    steps:', `      - run: ${command}`, ''].join('\n');
  const good = workflow('windows-latest', 'node --test --test-name-pattern="Lock_Shim" a/x.test.js');
  assert.deepStrictEqual(notRunOnWindows(good, planted), []);
  const all = ['a/x.test.js: Lock_Shim_One', 'a/x.test.js: Lock_Shim_Two'];
  for (const [what, ci] of Object.entries({
    'a pattern that matches nothing': good.replace('"Lock_Shim"', '"Lock_Nothing"'),
    'another file': good.replace('a/x.test.js', 'a/y.test.js'),
    'a job that is not Windows': workflow('ubuntu-latest', 'node --test a/x.test.js'),
    'a commented step': good.replace('      - run:', '      # - run:'),
  })) assert.deepStrictEqual(notRunOnWindows(ci, planted), all, what);
  const fourth = { file: 'b/z.test.js', name: 'Lock_Shim_Four' };
  assert.deepStrictEqual(notRunOnWindows(good, [...planted, fourth]), ['b/z.test.js: Lock_Shim_Four'], 'a Windows-only test in a file the job does not run');

  const found = FILES.filter((f) => /\.test\.(js|mjs|ts)$/.test(f)).flatMap((f) => windowsOnlyTests(f, read(f)));
  assert.ok(found.filter((t) => t.name.startsWith('Lock_WindowsCmdShim_')).length >= 3, `companion: the scan finds the real ones (${found.length})`);
  assert.deepStrictEqual(notRunOnWindows(read('.github/workflows/ci.yml'), found), [], 'Windows-only tests that no step of a Windows job runs');
});

// ── no file sends every screen criterion to an end-to-end test (#6jFJx5Qx53RwWV82) ──
// Asked here because a module's own test may read only its own module: every rule, agent and skill file
// is read. A sentence demanding an end-to-end test of a screen passes only when the demand is negated, or
// limited by "unless ..." or "only if/when ... critical journey".
const sendsEveryScreenToE2e = (sentence) =>
  /(\bscreens?\b|\bUI\b(?![- ]automation))[^.;,]*?(?<!\b(not|never) )\b(gets?|needs?|has|have|requires?|maps? to|(is|are) (proven|tested)( by| with)?) ((?!no\b)[\w-]+ ){0,2}?`?(end.to.end|e2e)/i.test(sentence)
  && !/\bunless\b[^.]*critical journey|(?<!\bnot )\bonly (if|when)\b[^.]*critical journey/i.test(sentence);
const sentencesOf = (text) => text.replace(/\*\*/g, '').replace(/\n\s*\n|\n(?=\s*[-|#*] )/g, '. ').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/);

test('Docs_NoRuleAgentOrSkillSendsEveryScreenCriterionToEndToEnd', () => {
  assert.ok(sendsEveryScreenToE2e('Every screen criterion gets an end-to-end test.'), 'the planted demand is rejected');
  assert.ok(!sendsEveryScreenToE2e('A screen needs no end-to-end test unless it is a critical journey.'), 'the limited rule passes');
  const files = instructionFiles().filter((f) => /^(agents|rules|skills)\//.test(f));
  for (const reached of ['rules/test-philosophy.md', 'agents/story-reviewer.md', 'skills/local-test/SKILL.md', 'skills/implement/reference/test-rules.md']) {
    assert.ok(files.includes(reached), `the scan reaches ${reached}`);
  }
  const found = files.flatMap((f) => sentencesOf(read(f)).filter(sendsEveryScreenToE2e).map((s) => `${f}: ${s}`));
  assert.deepStrictEqual(found, [], 'no rule, agent or skill file may send every screen criterion to an end-to-end test');
});
