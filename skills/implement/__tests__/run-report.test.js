// Tests for skills/implement/bin/run-report.js (F4 #47): the run report and the combined decisions
// log for a Feature's one PR.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'run-report.js');
const SUITE_RUNS = path.join(__dirname, '..', 'bin', 'suite-runs.js');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-'));
  const f = path.join(dir, 'tasks', 'features', '123');
  fs.mkdirSync(f, { recursive: true });
  fs.writeFileSync(path.join(f, 'feature-state.md'), [
    '# Feature state — 123',
    '',
    'feature: 123',
    'feature-branch: feature/123-orders',
    '',
    '## Stories',
    '',
    'story 201: status=committed title=Add the orders table started=2026-10-06T10:00:00Z finished=2026-10-06T10:25:30Z attempts=1 findings=2 agents=9 tokens=812000',
    'story 202: status=committed title=Show orders started=2026-10-06T10:26:00Z finished=2026-10-06T11:00:00Z attempts=2 findings=0 agents=12 tokens=1100500',
    '',
  ].join('\n'));
  for (const [sid, lines] of [['201', ['- Use a numeric id? → yes (reversible; matches the other tables)']], ['202', ['- Page size? → 20 (reversible; the default elsewhere)', '- Sort order? → newest first (reversible)']]]) {
    fs.mkdirSync(path.join(dir, 'tasks', 'stories', sid), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tasks', 'stories', sid, 'decisions-log.md'), lines.join('\n') + '\n');
  }
  return dir;
}

function run(dir) {
  const r = spawnSync(process.execPath, [SCRIPT, '--feature', '123', '--root', dir], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

test('RunReport_PerStoryAndTotalAgentsAndTokens', () => {
  const r = run(setup());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^\| #201 Add the orders table \| committed \| 25m 30s \| 1 \| 2 \| 9 \| 812,000 \| not measured \|$/m);
  assert.match(r.out, /^\| #202 Show orders \| committed \| 34m 0s \| 2 \| 0 \| 12 \| 1,100,500 \| not measured \|$/m);
  assert.match(r.out, /^\| \*\*Total\*\* \| \| 59m 30s \| 3 \| 2 \| 21 \| 1,912,500 \| not measured \|$/m);
});

test('RunReport_EveryDecisionPrefixedWithItsStory', () => {
  const r = run(setup());
  assert.match(r.out, /^## Decisions made on your behalf$/m);
  assert.match(r.out, /^- #201: Use a numeric id\? → yes/m);
  assert.match(r.out, /^- #202: Page size\? → 20/m);
  assert.match(r.out, /^- #202: Sort order\? → newest first/m);
});

test('RunReport_MissingMeasurementsShowAsNotMeasured', () => {
  const dir = setup();
  const file = path.join(dir, 'tasks', 'features', '123', 'feature-state.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(' agents=12 tokens=1100500', ''));
  const r = run(dir);
  assert.match(r.out, /^\| #202 Show orders \| committed \| 34m 0s \| 2 \| 0 \| not measured \| not measured \| not measured \|$/m);
  assert.match(r.out, /^\| \*\*Total\*\* \| .* \| 9 \(1 story not measured\) \| 812,000 \(1 story not measured\) \| not measured \|$/m);
});

test('RunReport_NoDecisions_SaysNone', () => {
  const dir = setup();
  fs.rmSync(path.join(dir, 'tasks', 'stories'), { recursive: true });
  assert.match(run(dir).out, /^## Decisions made on your behalf\n\nNone\.$/m);
});

// F72 #78 AC6: per story, the agents started, their tokens and which models ran them. Stories are
// committed (not merged) and carry models=<name>:<n>,... ; the Feature's own log holds the decisions.
function setupCommitted() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-c-'));
  const f = path.join(dir, 'tasks', 'features', '123');
  fs.mkdirSync(f, { recursive: true });
  fs.writeFileSync(path.join(f, 'feature-state.md'), [
    '# Feature state — 123', '', 'feature: 123', 'feature-branch: feature/123-orders', '', '## Stories', '',
    'story 201: status=committed title=Add the orders table started=2026-10-06T10:00:00Z finished=2026-10-06T10:25:30Z attempts=1 findings=2 agents=9 tokens=812000 models=sonnet:7,opus:2',
    'story 202: status=committed title=Show orders started=2026-10-06T10:26:00Z finished=2026-10-06T11:00:00Z attempts=2 findings=0 agents=11 tokens=1100500 models=sonnet:10,haiku:1',
    'story 203: status=committed title=Export orders started=2026-10-06T11:01:00Z finished=2026-10-06T11:10:00Z attempts=1 findings=0 agents=3 tokens=90000',
    '',
  ].join('\n'));
  return { dir, f };
}

test('RunReport_AgentsByModelPerStory', () => {
  const { dir } = setupCommitted();
  const r = run(dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^\| Story \|.*\| By model \|$/m, 'the table has a By model column');
  assert.match(r.out, /^\| #201 Add the orders table \| committed \| 25m 30s \| 1 \| 2 \| 9 \| 812,000 \| sonnet 7, opus 2 \|$/m);
  assert.match(r.out, /^\| #202 Show orders \| committed \| 34m 0s \| 2 \| 0 \| 11 \| 1,100,500 \| sonnet 10, haiku 1 \|$/m);
  assert.match(r.out, /^\| #203 Export orders \| committed .* \| not measured \|$/m, 'companion: no models= shows not measured');
  assert.match(r.out, /^\| \*\*Total\*\* .* \| sonnet 17, opus 2, haiku 1 \|$/m, 'the total adds each model across stories');
});

test('RunReport_DecisionsFromTheFeatureLog', () => {
  const { dir, f } = setupCommitted();
  fs.writeFileSync(path.join(f, 'decisions-log.md'), [
    '- Plan self-approved → yes (reversible; no open questions)',
    '- #201: Use a numeric id? → yes (reversible; matches the other tables)',
    '- #202: Page size? → 20 (reversible; the default elsewhere)',
    '',
  ].join('\n'));
  fs.mkdirSync(path.join(dir, 'tasks', 'stories', '201'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tasks', 'stories', '201', 'decisions-log.md'),
    '- #201: Cache the total? → no (reversible; nothing reads it twice)\n');
  const r = run(dir);
  assert.match(r.out, /^## Decisions made on your behalf$/m);
  assert.equal(r.out.split('\n').filter((l) => l.includes('Cache the total?')).length, 1, 'a story-log line already starting #201: appears exactly once');
  assert.match(r.out, /^- #201: Cache the total\?/m, 'and is not prefixed again');
  assert.match(r.out, /^- #201: Use a numeric id\? → yes/m, 'a story line from the Feature log is shown as written');
  assert.match(r.out, /^- #202: Page size\? → 20/m);
  assert.match(r.out, /^- Plan self-approved → yes/m, 'the orchestrator\'s own line is shown without a story prefix');
  assert.doesNotMatch(r.out, /#201: #201:/, 'a line already carrying its story id is not prefixed twice');
  assert.doesNotMatch(r.out, /^None\.$/m);
});

test('RunReport_PlanGateAnswers_OwnSection_NotUnderDecisions (C4)', () => {
  const { dir, f } = setupCommitted();
  fs.writeFileSync(path.join(f, 'decisions-log.md'), [
    "- [plan-gate] Which store? → Postgres (the person's answer at the plan gate)",
    '- [plan-gate] Retry limit? → 3 (recommended answer taken at the plan gate)',
    '- #201: Page size? → 20 (reversible; the default elsewhere)',
    '',
  ].join('\n'));
  const out = run(dir).out;
  const at = (re) => out.search(re);
  const answers = at(/^## Your answers at the plan gate$/m);
  const decisions = at(/^## Decisions made on your behalf$/m);
  assert.notEqual(answers, -1, 'the report has a "Your answers at the plan gate" section');
  assert.notEqual(decisions, -1);
  const answersPart = out.slice(answers, decisions);
  const decisionsPart = out.slice(decisions);
  assert.match(answersPart, /Which store\? → Postgres/);
  assert.match(answersPart, /Retry limit\? → 3/);
  assert.doesNotMatch(decisionsPart, /plan gate\)/, 'no plan-gate answer under "Decisions made on your behalf"');
  assert.match(decisionsPart, /^- #201: Page size\?/m, 'companion: a real decision stays under Decisions');
});

test('RunReport_LineEndingLikeAnAnswerWithoutMarker_StaysUnderDecisions (C4)', () => {
  const { dir, f } = setupCommitted();
  fs.writeFileSync(path.join(f, 'decisions-log.md'),
    "- Skip the cache? → yes (the person's answer at the plan gate)\n");
  const out = run(dir).out;
  assert.doesNotMatch(out, /^## Your answers at the plan gate$/m, 'a line without the plan-gate marker is not the person\'s answer');
  assert.match(out, /^## Decisions made on your behalf\n\n- Skip the cache\?/m);
});

test('RunReport_MarkerMidLine_StaysUnderDecisions (C4)', () => {
  const { dir, f } = setupCommitted();
  fs.writeFileSync(path.join(f, 'decisions-log.md'),
    '- #201: Quote the [plan-gate] marker? → yes (reversible; it is only text)\n');
  const out = run(dir).out;
  assert.doesNotMatch(out, /^## Your answers at the plan gate$/m, 'a marker in the middle of a line is not a plan-gate answer');
  assert.match(out, /^## Decisions made on your behalf\n\n- #201: Quote the \[plan-gate\] marker\?/m);
});

test('RunReport_PauseAnswers_OwnSectionAfterThePlanGates', () => {
  const { dir, f } = setupCommitted();
  fs.writeFileSync(path.join(f, 'decisions-log.md'), [
    "- [pause-2] Real key? → made up (the person's answer)",
    "- [plan-gate] Which store? → Postgres (the person's answer at the plan gate)",
    '- #201: Page size? → 20 (reversible; the default elsewhere)',
    '',
  ].join('\n'));
  const out = run(dir).out;
  assert.match(out, /^## Your answers at the plan gate\n\n- \[plan-gate\] Which store\?.*\n\n## Your answers during the run\n\n- \[pause-2\] Real key\? → made up.*\n\n## Decisions made on your behalf\n/m);
  const decisions = out.slice(out.indexOf('## Decisions made on your behalf'));
  assert.match(decisions, /^- #201: Page size\?/m, 'companion: a real decision stays under Decisions');
  assert.doesNotMatch(decisions, /Real key/);
});

test('RunReport_PauseMarkerNotAtTheExactStart_StaysUnderDecisions', () => {
  const { dir, f } = setupCommitted();
  const lines = [
    '#201: [pause-1] Retry? → yes',
    'Quote the [pause-1] marker? → yes (reversible; it is only text)',
    '[pause-x] Odd id? → yes',
    '[pause-3]No space? → yes',
  ];
  fs.writeFileSync(path.join(f, 'decisions-log.md'), lines.map((l) => `- ${l}\n`).join(''));
  const out = run(dir).out;
  assert.doesNotMatch(out, /^## Your answers during the run$/m, 'left out when there are none');
  const decisions = out.slice(out.indexOf('## Decisions made on your behalf'));
  for (const line of lines) assert.ok(decisions.includes(`- ${line}\n`), line);
});

test('RunReport_NoState_Fails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-empty-'));
  assert.equal(run(dir).code, 1);
});

// Story #6j2VR38QPm6PH6GR: the red tests this change did not cause.
const RED = [
  { test: 'Old_Rounding', level: 'unit', failure: 'assertion', alone: 'fail', main: 'fail', own: 'no', verdict: 'already-broken', origin: 'main', commit: 'abc1234' },
  { test: 'Old_Export', level: 'integration', failure: 'assertion', alone: 'pass', main: 'fail', own: 'no', verdict: 'flaky', origin: 'main', item: '90', question: 'pause-1' },
  { test: 'New_Total', level: 'unit', failure: 'assertion', alone: 'fail', main: 'pass', own: 'no', verdict: 'broken', origin: 'this-feature' },
];

function assertRedSection(out) {
  const at = out.search(/^## Red tests this change did not cause$/m);
  assert.notStrictEqual(at, -1, out);
  const section = out.slice(at).split(/\n(?=## (?!Red tests))/)[0];
  const row = (name) => section.split('\n').find((l) => l.includes(name)) || '';
  assert.match(row('Old_Rounding'), /already-broken/);
  assert.match(row('Old_Rounding'), /alone\b[^|;,]*fail/i, 'the evidence: the run alone');
  assert.match(row('Old_Rounding'), /main\b[^|;,]*fail/i, 'the evidence: the run on main');
  assert.match(row('Old_Rounding'), /abc1234/);
  assert.match(row('Old_Export'), /flaky/);
  assert.match(row('Old_Export'), /#90\b/);
  assert.doesNotMatch(section, /New_Total/, 'a test of this change is not listed as not caused by it');
}

test('RunReport_ListsTheTestsNotCaused (AC2)', () => {
  const dir = setup();
  fs.writeFileSync(path.join(dir, 'tasks', 'features', '123', 'red-tests.json'), JSON.stringify(RED));
  const r = run(dir);
  assert.strictEqual(r.code, 0, r.out);
  assertRedSection(r.out);
});

test('RunReport_StandaloneStory_ListsTheTestsNotCaused (AC2)', () => {
  const dir = setup();
  fs.writeFileSync(path.join(dir, 'tasks', 'stories', '201', 'red-tests.json'), JSON.stringify(RED));
  const r = spawnSync(process.execPath, [SCRIPT, '--story', '201', '--root', dir], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assertRedSection(r.stdout);
});

test('RunReport_CorruptRedTests_SaysWhichFile_NoStackTrace (AC2)', () => {
  for (const [folder, args] of [[['features', '123'], null], [['stories', '201'], ['--story', '201']]]) {
    const dir = setup();
    fs.writeFileSync(path.join(dir, 'tasks', ...folder, 'red-tests.json'), '{ half');
    const r = spawnSync(process.execPath, [SCRIPT, ...(args || ['--feature', '123']), '--root', dir], { encoding: 'utf8' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /^run-report\.js: cannot read .*red-tests\.json/);
    assert.doesNotMatch(r.stderr, /^\s+at /m, 'no stack trace');
  }
});

// Story #6jFMG2cWmqMpqv92: the stories added to the Feature to repair a test it did not break.
test('RunReport_ListsAddedStories (AC4)', () => {
  const dir = setup();
  const f = path.join(dir, 'tasks', 'features', '123');
  fs.appendFileSync(path.join(f, 'feature-state.md'), 'story 204: status=committed title=Round to cents added=Old_Rounding points=3 commit=abc1234\n');
  fs.writeFileSync(path.join(f, 'plan.md'), '## Story #204 — Round to cents\n\n**Points:** 3 (two files)\n');
  const r = run(dir);
  assert.strictEqual(r.code, 0, r.out);
  const at = r.out.search(/^## Stories added to this Feature$/m);
  assert.notStrictEqual(at, -1, r.out);
  const section = r.out.slice(at).split(/\n(?=## (?!Stories added))/)[0];
  const row = section.split('\n').find((l) => l.includes('#204')) || '';
  assert.match(row, /Round to cents/);
  assert.match(row, /Old_Rounding/);
  assert.match(row.replace(/#204|abc1234/g, ''), /\b3\b/, `the points: ${row}`);
  assert.match(row, /abc1234/);
  assert.doesNotMatch(section, /#201\b/, 'a planned story is not listed as added');

  assert.doesNotMatch(run(setup()).out, /^## Stories added to this Feature$/m, 'no section when none was added');
});

// Story #6j2VR4rpGGvvPPgR: the "Tests" section, for a Feature and for a standalone story.
const SCOPES = [
  { flags: ['--feature', '123'], folder: ['features', '123'] },
  { flags: ['--story', '201'], folder: ['stories', '201'] },
];

function record(dir, flags, ...args) {
  const r = spawnSync(process.execPath, [SUITE_RUNS, 'record', '--root', dir, ...flags, ...args], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
}

// The lines of the "## Tests" section.
function testsSection(dir, flags) {
  const r = spawnSync(process.execPath, [SCRIPT, ...flags, '--root', dir], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n');
  const at = lines.indexOf('## Tests');
  assert.notStrictEqual(at, -1, `no "## Tests" section:\n${r.stdout}`);
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end === -1 ? rest : rest.slice(0, end)).filter(Boolean);
}

const counts = (passed, skipped = 0) => ['--passed', String(passed), '--failed', '0', '--skipped', String(skipped)];

test('RunReport_SuiteThatDidNotRun_SaysSoWithTheReason (AC1)', () => {
  for (const { flags } of SCOPES) {
    const dir = setup();
    record(dir, flags, '--suite', 'unit', '--seconds', '38', ...counts(3));
    record(dir, flags, '--suite', 'e2e', '--seconds', '1', '--did-not-run', 'made-up-tool is not installed');
    const section = testsSection(dir, flags);
    const lineOf = (suite) => section.filter((l) => l.startsWith(`- ${suite}: `));
    assert.deepStrictEqual(lineOf('unit'), ['- unit: 3 passed, 0 failed, 0 skipped (38s)'], flags[0]);
    assert.deepStrictEqual(lineOf('e2e'), ['- e2e: did not run: made-up-tool is not installed'], flags[0]);
  }
});

test('RunReport_NoTestsBuildFailedAndUnnamedSkipsAreSaid (AC1)', () => {
  const dir = setup();
  const line = (suite, result) => `[harness] ts=2026-12-01T00:00:00Z feature=123 event=suite-run phase=testing detail="${suite}; 1s; ${result}"`;
  fs.writeFileSync(path.join(dir, 'tasks', 'features', '123', 'progress.log'), [
    line('integration', 'no tests; 0 passed, 0 failed, 0 skipped'),
    line('lint', 'no tests; 0 passed, 0 failed, 2 skipped'),
    line('build', 'build failed'),
    line('unit', 'passed; 3 passed, 0 failed, 2 skipped'),
    line('e2e', 'passed; 3 passed, 0 failed, 1 skipped'),
    line('api', 'passed; 3 passed, 0 failed, 4 skipped'),
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'tasks', 'features', '123', 'skipped-here.md'), '## API\n- Link_IsFollowed: no links here\n');
  assert.deepStrictEqual(testsSection(dir, ['--feature', '123']), [
    '- integration: no tests (1s)',
    '- lint: no tests, 2 skipped (1s)',
    '- build: build failed (1s)',
    '- unit: 3 passed, 0 failed, 2 skipped (1s)',
    '- e2e: 3 passed, 0 failed, 1 skipped (1s)',
    '- api: 3 passed, 0 failed, 4 skipped (1s)',
    '- did not run: Link_IsFollowed: no links here',
    '- 2 tests skipped in lint, names not reported',
    '- 2 tests skipped in unit, names not reported',
    '- 1 test skipped in e2e, names not reported',
    '- 3 tests skipped in api, names not reported',
  ]);
});

test('RunReport_TestsSkippedHereAreNamed (AC1)', () => {
  // Longer than the 200 characters a progress line keeps.
  const reason = `symbolic links are not allowed for this account ${'x'.repeat(220)}`;
  for (const { flags, folder } of SCOPES) {
    const dir = setup();
    const list = path.join(dir, 'skipped.txt');
    fs.writeFileSync(list, `Link_IsFollowed: ${reason}\r\nShim_Runs: this is not Windows\r\n`);
    record(dir, flags, '--suite', 'unit', '--seconds', '5', ...counts(3, 4), '--skipped-here', list);
    fs.rmSync(list);
    const section = testsSection(dir, flags);
    assert.ok(section.includes('- unit: 3 passed, 0 failed, 4 skipped (5s)'), section.join('\n'));
    assert.deepStrictEqual(section.filter((l) => l.startsWith('- did not run: ')), [
      `- did not run: Link_IsFollowed: ${reason}`,
      '- did not run: Shim_Runs: this is not Windows',
    ], flags[0]);
    assert.ok(fs.existsSync(path.join(dir, 'tasks', ...folder, 'skipped-here.md')), 'kept in skipped-here.md');
  }
});

// Story #6jFMG2jhrRmmHXr2.
test('RunReport_SuiteLeftToCi_IsNotRunHereNeverPassed (AC1)', () => {
  const line = '- e2e: not run here, CI runs it: E2E (Node 20)';
  for (const { flags, folder } of SCOPES) {
    const lineOf = (owed) => {
      const dir = setup();
      const state = path.join(dir, 'tasks', ...folder, folder[0] === 'features' ? 'feature-state.md' : 'executor-state.md');
      fs.mkdirSync(path.dirname(state), { recursive: true });
      const text = fs.existsSync(state) ? fs.readFileSync(state, 'utf8') : '# Executor state\n\nstep: pr\n';
      if (owed) fs.writeFileSync(state, text.replace(/^(feature: 123|step: pr)$/m, `$1\nci-owed: ${owed}`));
      record(dir, flags, '--suite', 'e2e', '--seconds', '1', '--ci', 'E2E (Node 20)');
      return testsSection(dir, flags).filter((l) => l.startsWith('- e2e'));
    };
    assert.deepStrictEqual(lineOf('e2e = E2E (Node 20)'), [line], flags[0]);
    for (const [what, owed] of [['no ci-owed line', null], ['another suite is owed', 'integration = E2E (Node 20)'], ['another check is owed', 'e2e = Build']]) {
      const found = lineOf(owed);
      assert.strictEqual(found.length, 1, `${flags[0]}, ${what}: the suite is still listed: ${found}`);
      assert.doesNotMatch(found[0], /CI runs it|\bpass(ed|es)?\b/, `${flags[0]}, ${what}`);
    }
  }
});

test('RunReport_PassedInCiOnlyWhileTheLastResultSaysSo (AC2)', () => {
  const PROGRESS = path.join(__dirname, '..', 'bin', 'progress.js');
  const owed = 'ci-owed: e2e = E2E (Node 20)';
  const notRun = '- e2e: not run here, CI runs it: E2E (Node 20)';
  const passed = '- e2e: passed in CI: E2E (Node 20)';
  for (const { flags, folder } of SCOPES) {
    const dir = setup();
    const feature = folder[0] === 'features';
    const state = path.join(dir, 'tasks', ...folder, feature ? 'feature-state.md' : 'executor-state.md');
    fs.mkdirSync(path.dirname(state), { recursive: true });
    const text = feature ? fs.readFileSync(state, 'utf8') : '# Executor state\n\nstep: pr\n';
    fs.writeFileSync(state, text.replace(/^(feature: 123|step: pr)$/m, `$1\n${owed}`));
    record(dir, flags, '--suite', 'e2e', '--seconds', '1', '--ci', 'E2E (Node 20)');
    const after = (event, detail) => {
      if (event) {
        const who = feature ? ['--feature', folder[1], '-'] : [folder[1]];
        const r = spawnSync(process.execPath, [PROGRESS, '--root', dir, ...who, event, 'testing', detail], { encoding: 'utf8' });
        assert.strictEqual(r.status, 0, r.stderr);
      }
      return testsSection(dir, flags).filter((l) => l.startsWith('- e2e'));
    };
    const seen = [
      after(),
      after('ci-waiting', 'e2e; E2E (Node 20)'),
      after('ci-result', 'e2e-windows; passed; Windows'),
      after('ci-result', 'e2e; passed; E2E (Node 20)'),
      after('ci-result', 'e2e; failed; E2E (Node 20)'),
      after('ci-result', 'e2e; passed; E2E (Node 20)'),
      after('ci-waiting', 'e2e; E2E (Node 20)'),
    ];
    assert.deepStrictEqual(seen, [[notRun], [notRun], [notRun], [passed], [notRun], [passed], [notRun]], flags[0]);
  }
});

// Story #6jG5GQg448pJxmJ2: the body of a Feature's later pull request.

test('a later pull request names the earlier one (AC7)', () => {
  const dir = setup();
  const file = path.join(dir, 'tasks', 'features', '123', 'feature-state.md');
  fs.writeFileSync(file, [
    '# Feature state — 123', '', 'feature: 123', 'feature-branch: feature/123-orders', '', '## Stories', '',
    'story 201: status=committed title=Add the orders table merged=7',
    'story 202: status=committed title=Show orders merged=7',
    'story 203: status=committed title=Export orders merged=7',
    'story 204: status=committed title=Print orders merged=9',
    'story 205: status=committed title=Repair rounding merged=9 added=Old_Rounding',
    'story 206: status=committed title=Mail an order',
    '',
  ].join('\n'));
  const r = run(dir);
  assert.equal(r.code, 0, r.out);

  const rows = r.out.split('\n').filter((l) => /^\| #\d/.test(l));
  assert.deepStrictEqual(rows.map((l) => l.split(' ')[1]), ['#206'], 'the run table lists this pull request\'s stories');
  const start = r.out.indexOf('\n## Merged before\n');
  assert.notEqual(start, -1, r.out);
  const before = r.out.slice(start + 1).split(/\n## /)[0];
  assert.match(before, /#7\b/);
  assert.match(before, /#9\b/);
  for (const [id, title] of [['201', 'Add the orders table'], ['202', 'Show orders'], ['203', 'Export orders'], ['204', 'Print orders'], ['205', 'Repair rounding']]) {
    assert.ok(before.split('\n').some((l) => l.includes(`#${id}`) && l.includes(title)), `#${id} is named as merged before:\n${before}`);
  }
  assert.doesNotMatch(before, /#206\b/);
  assert.doesNotMatch(r.out, /^## Stories added to this Feature$/m, 'the only added story is merged');
});

test('a first pull request names no earlier one (AC7)', () => {
  const r = run(setup());
  assert.match(r.out, /^\| #201 /m);
  assert.doesNotMatch(r.out, /Merged before/);
});
