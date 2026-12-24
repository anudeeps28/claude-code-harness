// Doc-consistency probe for the three test levels, the unit-test limit and "nothing tested twice"
// (story #6jFJx5Qx53RwWV82). Nothing parses this prose, so a lost sentence does not throw; this probe
// pins it. Each content predicate is tested against planted text saying the OPPOSITE (must be rejected)
// and against the real file (the enforcement).
//
// It reads /implement's own files, rules/ and templates/. What the suite runner, the story reviewer and
// the planner say is asserted in agents/__tests__/agent-text-test-levels.test.js.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const OWN = path.join(__dirname, '..');
const REPO_ROOT = path.resolve(OWN, '..', '..');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const flat = (s) => String(s).replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

const PHILOSOPHY = read(path.join(REPO_ROOT, 'rules', 'test-philosophy.md'));
const TESTING = read(path.join(REPO_ROOT, 'rules', 'testing.md'));
const SKILL = read(path.join(OWN, 'SKILL.md'));

// The text between two markers ('' when either is missing).
function between(content, from, to) {
  const a = content.indexOf(from);
  if (a === -1) return '';
  const b = content.indexOf(to, a + from.length);
  return b === -1 ? '' : content.slice(a, b);
}

// Every check of `checks` (name → RegExp) holds on the flattened text; returns the names that do not.
const missing = (checks, text) => Object.keys(checks).filter((k) => !checks[k].test(flat(text)));

// Each planted opposite replaces one claim in otherwise correct text, and exactly that check must fail.
function rejectsPlants(checks, good, plants) {
  assert.deepStrictEqual(missing(checks, good), [], 'the planted correct text must pass, or the plants prove nothing');
  assert.deepStrictEqual(Object.keys(plants).sort(), Object.keys(checks).sort(), 'every check needs a planted opposite');
  for (const [name, [from, to]] of Object.entries(plants)) {
    const bad = good.replace(from, to);
    assert.notStrictEqual(bad, good, `the plant for "${name}" must change the text`);
    assert.ok(missing(checks, bad).includes(name), `planted opposite of "${name}" must be rejected`);
  }
}

// ── AC1: the three levels ─────────────────────────────────────────────

// The rows of the `| Level | Covers | Does not cover |` table, by level number.
function levelRows(text) {
  const rows = {};
  if (!/^\|\s*Level\s*\|\s*Covers\s*\|\s*Does not cover\s*\|/im.test(text)) return rows;
  for (const line of text.split('\n')) {
    const cells = line.split('|').map((c) => flat(c));
    const n = (cells[1] || '').match(/^([123])\b/);
    if (n && cells.length >= 5) rows[n[1]] = { covers: cells[2], not: cells[3] };
  }
  return rows;
}

const LEVEL_CLAIMS = {
  'unit covers': (r) => /^all (the )?business logic\b/i.test(r['1'].covers) && /every function's behaviou?r/i.test(r['1'].covers),
  'unit does not cover': (r) => /database/i.test(r['1'].not) && /network/i.test(r['1'].not) && /program/i.test(r['1'].not),
  'integration covers': (r) => /^only where parts meet\b/i.test(r['2'].covers) && [/database/i, /\bAPI\b/i, /files/i, /program/i].every((re) => re.test(r['2'].covers)) && !/business/i.test(r['2'].covers),
  'integration does not cover': (r) => /business (cases?|logic)\b[^.]*unit test/i.test(r['2'].not),
  'end to end covers': (r) => /^only (the app's )?critical journeys\b/i.test(r['3'].covers),
  'end to end does not cover': (r) => /single screen/i.test(r['3'].not) && /single rule/i.test(r['3'].not) && /error case/i.test(r['3'].not),
};
function levelProblems(text) {
  const rows = levelRows(text);
  const lost = ['1', '2', '3'].filter((n) => !rows[n] || !rows[n].covers || !rows[n].not);
  if (lost.length) return lost.map((n) => `level ${n} lacks a half`);
  return Object.keys(LEVEL_CLAIMS).filter((k) => !LEVEL_CLAIMS[k](rows));
}

const GOOD_TABLE = [
  '| Level | Covers | Does not cover |',
  '|---|---|---|',
  "| 1 Unit | all business logic; every function's behaviour | a real database, network, file store or other program |",
  '| 2 Integration | only where parts meet: database, API, files, another program | the business cases a unit test already proves |',
  "| 3 End to end | only the app's critical journeys, through the running app | a single screen, a single rule, an error case |",
].join('\n');

test('Rules_EachLevelSaysWhatItCoversAndWhatItDoesNot', () => {
  assert.deepStrictEqual(levelProblems(GOOD_TABLE), [], 'the planted correct table must pass');
  assert.ok(levelProblems(GOOD_TABLE.replace('a single screen, a single rule, an error case', '')).length, 'a missing half must be rejected');
  assert.ok(levelProblems(GOOD_TABLE.replace('only where parts meet', 'all business logic, and where parts meet')).length, 'business logic at Level 2 must be rejected');
  assert.ok(levelProblems(GOOD_TABLE.replace('only the app', 'not only the app')).length, 'end to end beyond the critical journeys must be rejected');
  assert.ok(levelProblems(GOOD_TABLE.replace('all business logic', 'not all business logic')).length, 'unit tests holding only part of the logic must be rejected');

  const headings = [...PHILOSOPHY.matchAll(/^### (Level [123]\b.*)$/gm)].map((m) => m[1]);
  assert.strictEqual(headings.length, 3, `test-philosophy.md must head three levels, found ${headings.join('; ')}`);
  assert.match(headings[2], /end.to.end/i, 'Level 3 is End to end, not Acceptance');
  assert.deepStrictEqual(levelProblems(PHILOSOPHY), [], 'rules/test-philosophy.md: each level states what it covers and what it does not');
});

test('Rules_CriticalJourneysComeFromTheNotesFileAndTheDemo', () => {
  const checks = {
    'listed in the notes file': /critical journeys are (the ones )?(the project lists|listed)[\s\S]{0,60}?notes file[\s\S]{0,120}?Critical journeys:[\s\S]{0,120}?Demo\b/i,
    'no fourth level': /acceptance is not a fourth level/i,
  };
  rejectsPlants(checks, "Critical journeys are the ones the project lists in its notes file (`Critical journeys:`), plus the running Feature's Demo. Acceptance is not a fourth level.", {
    'listed in the notes file': ['the project lists in its notes file', 'the builder picks, never the notes file'],
    'no fourth level': ['is not a fourth level', 'is a fourth level'],
  });
  assert.deepStrictEqual(missing(checks, PHILOSOPHY), [], 'rules/test-philosophy.md must say what a critical journey is');
});

test('Rules_TestingRulesAgreeWithTheLevels', () => {
  const integration = (t) => flat(between(t, '### When to write integration tests', '### How to write integration tests'));
  const acceptance = (t) => flat(between(t, '## Acceptance Tests', '## Regression Guards'));
  const holds = {
    'integration only where parts meet': (t) => /\bonly where parts meet\b/i.test(integration(t)) && !/touches multiple components/i.test(integration(t)),
    'a screen criterion gets a screen test': (t) => /(UI|screen) criterion[^.]*screen test[^.]*(unless|only)[^.]*critical journey/i.test(acceptance(t)),
  };
  const good = '### When to write integration tests\nOnly where parts meet.\n### How to write integration tests\n## Acceptance Tests\nA UI criterion maps to a screen test unless it is a critical journey.\n## Regression Guards\n';
  for (const [name, check] of Object.entries(holds)) assert.ok(check(good), `planted correct text must pass: ${name}`);
  assert.ok(!holds['integration only where parts meet'](good.replace('Only where parts meet.', 'Not only where parts meet: whenever a feature touches multiple components.')), 'planted old trigger must be rejected');
  assert.ok(!holds['a screen criterion gets a screen test'](good.replace('a screen test unless it is a critical journey', 'an end-to-end test, critical journey or not')), 'planted "always end to end" must be rejected');
  for (const [name, check] of Object.entries(holds)) assert.ok(check(TESTING), `rules/testing.md: ${name}`);
});

// A sentence that demands an end-to-end test of a screen ("gets", "needs", "has" one). It passes when the
// demand is negated, or limited by "unless ..." or "only if/when ... critical journey".
const sendsEveryScreenToE2e = (sentence) =>
  /(\bscreens?\b|\bUI\b(?![- ]automation))[^.;,]*?(?<!\b(not|never) )\b(gets?|needs?|has|have|requires?|maps? to|(is|are) (proven|tested)( by| with)?) ((?!no\b)[\w-]+ ){0,2}?`?(end.to.end|e2e)/i.test(sentence)
  && !/\bunless\b[^.]*critical journey|(?<!\bnot )\bonly (if|when)\b[^.]*critical journey/i.test(sentence);
const sentences = (t) => flat(t.replace(/\n\s*\n|\n(?=\s*[-|#*] )/g, '. ')).split(/(?<=[.!?])\s+/);
const offendersIn = (t) => sentences(t).filter(sendsEveryScreenToE2e);
const markdownUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  if (e.name === '__tests__') return [];
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return markdownUnder(p);
  return e.name.endsWith('.md') ? [p] : [];
});

// The demand is what is rejected: a screen (or a criterion about one) gets or needs an end-to-end test.
const SCREEN_ACCEPTED = [
  'Do not write an end-to-end test for a single screen.',
  'End-to-end tests are for critical journeys, never for a single screen.',
  'A screen needs no end-to-end test unless it is a critical journey.',
  'A screen that is not on a critical journey gets `ui-automation`; `e2e` is for a journey.',
  'A criterion about a screen is proven by a test of that screen, and by an end-to-end test only when it is a critical journey.',
];
const SCREEN_REJECTED = [
  'Every screen needs an end-to-end test, or a critical journey does.',
  'A criterion about a screen gets an end-to-end test even when it is not a critical journey.',
  'Every screen gets an end-to-end test.',
  'A criterion about a screen also gets an end-to-end test that drives the screen',
  'Every screen criterion gets an e2e test, critical journey or not.',
  'Every screen gets an end-to-end test, not only a critical journey.',
];

test('Rules_NoFileSendsEveryScreenCriterionToEndToEnd', () => {
  for (const s of SCREEN_ACCEPTED) assert.strictEqual(offendersIn(s).length, 0, `must be accepted: ${s}`);
  for (const s of SCREEN_REJECTED) assert.strictEqual(offendersIn(s).length, 1, `must be rejected: ${s}`);

  const files = [...markdownUnder(path.join(REPO_ROOT, 'rules')), ...markdownUnder(OWN)];
  assert.ok(files.some((f) => f.endsWith('test-rules.md')) && files.some((f) => f.endsWith('test-philosophy.md')), 'the scan must reach the rules and the test rules');
  const found = files.flatMap((f) => offendersIn(read(f)).map((s) => `${path.relative(REPO_ROOT, f)}: ${s}`));
  assert.deepStrictEqual(found, [], 'no rule or /implement file may send every screen criterion to an end-to-end test');
});

test('Loop_UiAutomationRowNamesAScreenOnItsOwn', () => {
  const row = (t) => flat((t.match(/^\s*\|\s*\*\*UI automation\*\*\s*\|.*$/m) || [''])[0]);
  const holds = (t) => /screen on its own/i.test(row(t)) && /critical journey[^|]*end.to.end/i.test(row(t));
  assert.ok(holds('| **UI automation** | A screen on its own, or a critical journey end to end | UI-facing |'), 'planted correct row must pass');
  assert.ok(!holds('| **UI automation** | User clicks through and sees the right thing | UI-facing |'), 'the old row must be rejected');
  assert.ok(holds(SKILL), 'SKILL.md Phase 1.5: the UI automation row says a screen on its own, or a critical journey end to end');
});

// ── AC3: nothing is tested twice ──────────────────────────────────────

test('Rules_EachBehaviourIsProvenAtTheLowestLevel', () => {
  // Anchored on the main rule, a bold paragraph of its own: a later sentence about criteria is not it.
  const mainRule = (t) => /^\*\*(Each|Every) behaviou?r is tested once, at the lowest level that can prove it\.?\*\*/m.test(t);
  const good = '**Each behaviour is tested once, at the lowest level that can prove it.** A higher level does not repeat it.';
  assert.ok(mainRule(good), 'planted correct text must pass');
  assert.ok(!mainRule(good.replace('tested once, at the lowest level', 'tested at every level, not only at the lowest level')), 'the opposite must be rejected');
  assert.ok(!mainRule('Each criterion is proven once, at the lowest level that can prove it.'), 'the acceptance sentence is not the main rule');
  assert.ok(mainRule(PHILOSOPHY), 'rules/test-philosophy.md must say nothing is tested twice');
  assert.ok(!/for user-facing features: acceptance test scenarios/i.test(flat(PHILOSOPHY)), 'the extra acceptance layer for user-facing features goes');
});

// ── AC2: the unit-test limit ──────────────────────────────────────────

test('Rules_UnitLimitIsOneSecondAndTheProjectsOwnWins', () => {
  const checks = {
    'over 1 second is fixed': /over 1 second is a problem to fix, never a reason for more time/i,
    "the project's own limit wins": /`?Unit test limit:`?[\s\S]{0,120}?notes file replaces the 1 second/i,
  };
  rejectsPlants(checks, "A unit test takes milliseconds. Over 1 second is a problem to fix, never a reason for more time. `Unit test limit:` in the project's notes file replaces the 1 second.", {
    'over 1 second is fixed': ['a problem to fix, never a reason', 'not a problem to fix, but a reason'],
    "the project's own limit wins": ['replaces the 1 second', 'never replaces the 1 second'],
  });
  assert.deepStrictEqual(missing(checks, PHILOSOPHY), [], 'rules/test-philosophy.md must set the limit');
});

const TIME_FLAGS = {
  Node: '`node --test`', Jest: '`--verbose`', Vitest: '`--reporter=verbose`', pytest: '`--durations=0 -vv`',
  '.NET': 'console;verbosity=normal', Go: '`go test -v`', Java: 'JUnit report', Rust: '`cargo nextest run`',
};
// The runners whose own row of the time table does not carry its flag.
const wrongTimeRows = (text) => Object.keys(TIME_FLAGS).filter((runner) => {
  const row = text.split('\n').map((l) => l.split('|').map((c) => c.trim())).find((c) => c[1] === runner);
  return !row || !row[2].includes(TIME_FLAGS[runner]);
});

test('Rules_EveryRunnerHasACommandThatPrintsEachTestsTime', () => {
  const good = Object.entries(TIME_FLAGS).map(([r, f]) => `| ${r} | ${f} |`).join('\n');
  assert.deepStrictEqual(wrongTimeRows(good), [], 'the planted correct table must pass');
  const swapped = good.replace('| Jest | `--verbose` |', '| Jest | `--reporter=verbose` |').replace('| Vitest | `--reporter=verbose` |', '| Vitest | `--verbose` |');
  assert.deepStrictEqual(wrongTimeRows(swapped), ['Jest', 'Vitest'], 'swapped rows must be rejected');
  assert.deepStrictEqual(wrongTimeRows(PHILOSOPHY), [], 'rules/test-philosophy.md: each runner has its own row in the time table');
});

// The notes file is tasks/lessons.md, else tasks/notes.md, and a set line wins over an empty one.
const NOTES_FILE_CHECKS = {
  'which file': /tasks\/lessons\.md`?, else (of )?`?tasks\/notes\.md/i,
  'the set line is used': /empty in the first and set in the second[^.]*\bthe set one is used/i,
};
test('Rules_NotesFileIsLessonsElseNotesAndTheSetLineWins', () => {
  rejectsPlants(NOTES_FILE_CHECKS, 'Read `tasks/lessons.md`, else `tasks/notes.md`: a line empty in the first and set in the second: the set one is used.', {
    'which file': ['`tasks/lessons.md`, else `tasks/notes.md`', '`tasks/notes.md`, else `tasks/lessons.md`'],
    'the set line is used': ['the set one is used', 'the default is used'],
  });
  assert.deepStrictEqual(missing(NOTES_FILE_CHECKS, PHILOSOPHY), [], 'rules/test-philosophy.md must say which notes file');
  assert.deepStrictEqual(missing(NOTES_FILE_CHECKS, between(SKILL, '5. **See them green.**', '6. **Review.**')), [], 'SKILL.md step 5 must say which notes file');
});

test('Rules_TestRulesSayWhichTestGoesAtWhichLevel', () => {
  const paragraph = (t) => (t.match(/^\*\*Nothing is tested twice\.?\*\*[\s\S]*?(?=\n\n|(?![\s\S]))/m) || [''])[0];
  const checks = {
    'unit for rules': /unit test[^;.]*\b(rule|logic|error case)/i,
    'integration only where parts meet': /integration test[^;.]*(?<!not )\bonly where parts meet/i,
    'end to end only for a critical journey': /end.to.end test[^;.]*(?<!not )\bonly\b[^;.]*critical journey/i,
    'points to the table': /rules\/test-philosophy\.md`?,? "?Three Levels of Testing/i,
  };
  rejectsPlants(checks, 'A unit test for a business rule; an integration test only where parts meet; an end-to-end test only for a critical journey (`rules/test-philosophy.md`, "Three Levels of Testing").', {
    'unit for rules': ['for a business rule', 'for nothing'],
    'integration only where parts meet': ['only where parts meet', 'for every business rule'],
    'end to end only for a critical journey': ['only for a critical journey', 'for every error case'],
    'points to the table': ['Three Levels of Testing', 'Speed'],
  });
  assert.deepStrictEqual(missing(checks, paragraph(read(path.join(OWN, 'reference', 'test-rules.md')))), [], 'test-rules.md must say which test goes at which level');
});

test('Rules_PlanScenariosAreOnlyWherePartsMeet', () => {
  const line = (t) => flat((t.match(/^.*Integration test scenarios.*$/m) || [''])[0]);
  const holds = (t) => /where parts meet/i.test(line(t)) && !/\bnot only where\b|components/i.test(line(t));
  assert.ok(holds('3. **Integration test scenarios** — Where parts meet'), 'planted correct line must pass');
  assert.ok(!holds('3. **Integration test scenarios** — How the feature interacts with other components'), 'the old line must be rejected');
  assert.ok(holds(PHILOSOPHY), 'rules/test-philosophy.md: the plan\'s integration scenarios are only where parts meet');
});

const LOOP_CHECKS = {
  'the runner gets the limit': /suite-runner[\s\S]{0,300}?unit-test limit/i,
  'default of 1 second': /1 second when (it is )?(unset|not set|empty)/i,
  'which tests are unit tests': /which tests are unit tests/i,
  "the list and command are the plan's": /unit tests\b[^.]*\bcommand\b[^.]*\bfrom the story's Commands\b/i,
  "a fix's unit tests count": /unit test a (review )?fix add(s|ed) counts too/i,
  'a slow test of the story is fixed': /`slow:` line for a test (this|the) story added or changed goes to `story-builder` \(job `fix`/i,
  'the limit is never raised': /limit is never raised/i,
  'unmeasured is logged': /unit test times: not measured[\s\S]{0,200}?decisions.log/i,
};
const GOOD_LOOP = 'The `suite-runner` gets the unit-test limit (1 second when unset) and which tests are unit tests with their command, both from the story\'s **Commands**; a unit test a fix added counts too. A `slow:` line for a test this story added or changed goes to `story-builder` (job `fix`) like a red one. The limit is never raised to pass. `unit test times: not measured (<why>)` goes in the decisions log.';

test('Loop_SlowUnitTestIsFixedNeverGivenMoreTime', () => {
  rejectsPlants(LOOP_CHECKS, GOOD_LOOP, {
    'the runner gets the limit': ['gets the unit-test limit', 'is not told any limit'],
    'default of 1 second': ['1 second when unset', 'no limit when unset'],
    'which tests are unit tests': ['which tests are unit tests', 'no list of tests'],
    "the list and command are the plan's": ["from the story's **Commands**", 'from the Proof kinds in the plan'],
    "a fix's unit tests count": ['counts too', 'does not count'],
    'a slow test of the story is fixed': ['goes to `story-builder`', 'never goes to `story-builder`'],
    'the limit is never raised': ['is never raised', 'is raised'],
    'unmeasured is logged': ['goes in the decisions log', 'is read as all fast'],
  });
  const loop = between(SKILL, '5. **See them green.**', '6. **Review.**') + between(SKILL, '7. **Commit.**', '**The unlisted-module check.**');
  assert.deepStrictEqual(missing(LOOP_CHECKS, loop), [], 'SKILL.md story loop, steps 5 and 7');
  const commit = {
    'the run is held to the limit': /(that|this) run is held to the unit-test limit too/i,
    'a slow test is fixed first': /`slow:` line for a test (this|the) story added or changed is fixed before the commit/i,
  };
  rejectsPlants(commit, 'That run is held to the unit-test limit too: a `slow:` line for a test this story added or changed is fixed before the commit.', {
    'the run is held to the limit': ['is held to the unit-test limit too', 'is one the unit-test limit does not apply to'],
    'a slow test is fixed first': ['is fixed before the commit', 'is left for later'],
  });
  assert.deepStrictEqual(missing(commit, between(SKILL, '7. **Commit.**', '**The unlisted-module check.**')), [], 'SKILL.md step 7: the run before the commit is held to the limit too');
});

test('Loop_FeatureFixLoopHoldsItsTestsToTheLimit', () => {
  const checks = { 'held to the limit as in step 5': /suite-runner[\s\S]{0,400}?(?<!not )held to the unit-test limit[^.]*\bstep 5\b/i };
  rejectsPlants(checks, 'Then `suite-runner` re-checks the suites, held to the unit-test limit as in step 5.', {
    'held to the limit as in step 5': ['held to the unit-test limit', 'not held to the unit-test limit'],
  });
  assert.deepStrictEqual(missing(checks, between(SKILL, '6. **The fix loop.** You never edit code yourself.', '### Prove it')), [], "SKILL.md: the Feature panel's fix loop");
});

// ── AC4: the reviewer is given the journeys, and the gate shows the proposed ones ──

test('Loop_ReviewBriefCarriesTheCriticalJourneys', () => {
  const checks = { 'the brief carries them': /carries the critical journeys[^.]*Critical journeys:[^.]*\bGoal\b[^.]*\bDemo\b/i };
  rejectsPlants(checks, 'The brief carries the critical journeys: the `Critical journeys:` line when it lists them, plus the plan\'s Goal and Demo.', {
    'the brief carries them': ['carries the critical journeys', 'carries no journeys'],
  });
  assert.deepStrictEqual(missing(checks, between(SKILL, '6. **Review.**', '6b. **Docs fresh.**')), [], 'SKILL.md step 6');
});

test('Loop_PlanGateShowsTheProposedJourneys', () => {
  const checks = { 'shown from the Goal': /(?<!not )\bshows? [^.]*critical journeys[^.]*\bGoal\b[^.]*propose/i };
  rejectsPlants(checks, 'Show the critical journeys the plan\'s `## Goal` proposes.', {
    'shown from the Goal': ['Show the', 'Leave out the'],
  });
  const single = between(SKILL, '### The plan gate', 'As the gate prints');
  const feature = between(SKILL, '6. **The one stop — the plan gate**', 'Say "none" under the heading');
  assert.deepStrictEqual(missing(checks, single), [], "SKILL.md: a single story's plan gate");
  assert.deepStrictEqual(missing(checks, feature), [], "SKILL.md: a Feature's plan gate");
});

test('Templates_CarryTheLimitAndTheJourneys', () => {
  const section = (t) => (t.match(/^## Test Commands\n[\s\S]*?(?=^## |(?![\s\S]))/m) || [''])[0];
  const holds = (t) => /Unit test limit:[^\n]*1 second/.test(section(t)) && /Critical journeys:/.test(section(t));
  assert.ok(holds('## Test Commands\n- Unit test limit: `<!-- 1 second when left empty -->`\n- Critical journeys: `<!-- list -->`\n'), 'planted correct section must pass');
  assert.ok(!holds('## Test Commands\n- Unit tests: `npm test`\n## Other\nUnit test limit: 1 second\nCritical journeys:\n'), 'lines outside Test Commands must be rejected');

  const templates = markdownUnder(path.join(REPO_ROOT, 'templates')).filter((f) => section(read(f)));
  assert.ok(templates.length >= 3, `expected the three notes templates, found ${templates.length}`);
  assert.deepStrictEqual(templates.filter((f) => !holds(read(f))).map((f) => path.relative(REPO_ROOT, f)), [], 'every template with Test Commands carries both lines');
});

// ── AC4: a test-rule finding blocks the commit ────────────────────────

test('Loop_TestRuleFindingBlocksTheCommit', () => {
  const checks = {
    'the brief names the tests': /brief names the (story's )?added and changed tests|story's added and changed tests/i,
    'never dropped as minor': /test-rule finding is never dropped as minor/i,
    'no commit until fixed or shown wrong': /not committed until it is fixed, or shown wrong[^.]*decisions.log/i,
  };
  rejectsPlants(checks, "The brief names the story's added and changed tests. A test-rule finding is never dropped as minor: the story is not committed until it is fixed, or shown wrong with the reason in the decisions log.", {
    'the brief names the tests': ["names the story's added and changed tests", 'names every test in the repo'],
    'never dropped as minor': ['is never dropped as minor', 'may be dropped as minor'],
    'no commit until fixed or shown wrong': ['is not committed until', 'is committed before'],
  });
  const review = between(SKILL, '6. **Review.**', '6b. **Docs fresh.**');
  assert.deepStrictEqual(missing(checks, review), [], 'SKILL.md story loop, step 6');
});
