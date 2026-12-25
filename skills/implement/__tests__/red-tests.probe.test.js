// Doc-consistency probe for story #6j2VR38QPm6PH6GR, "sort red tests before fixing them". Nothing parses
// this prose, so a lost sentence does not throw; this probe pins it. Each check is tried on planted text
// saying the opposite (must be rejected) and on the real file (the enforcement).
//
// It reads /implement's own SKILL.md and rules/. The agents' text is in
// agents/__tests__/agent-text-red-tests.test.js.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const OWN = path.join(__dirname, '..');
const RULES = path.join(OWN, '..', '..', 'rules');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const flat = (s) => String(s).replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

const SKILL = read(path.join(OWN, 'SKILL.md'));
const BODY = SKILL.slice(SKILL.indexOf('## Before you start'));
const TITLE = 'Red tests this run did not cause';

const missing = (checks, text) => Object.keys(checks).filter((k) => !checks[k](flat(text)));
function rejectsPlants(checks, good, plants) {
  assert.deepStrictEqual(missing(checks, good), [], 'the planted correct text must pass, or the plants prove nothing');
  assert.deepStrictEqual(Object.keys(plants).sort(), Object.keys(checks).sort(), 'every check needs a planted opposite');
  for (const [name, [from, to]] of Object.entries(plants)) {
    const bad = good.replace(from, to);
    assert.notStrictEqual(bad, good, `the plant for "${name}" must change the text`);
    assert.ok(missing(checks, bad).includes(name), `planted opposite of "${name}" must be rejected`);
  }
}
const has = (re) => (t) => re.test(t);

// The new section: its heading up to the next heading of the same or a higher level.
function section(text) {
  const head = text.match(new RegExp(`^(#{2,3}) ${TITLE}.*$`, 'm'));
  if (!head) return '';
  const rest = text.slice(head.index + head[0].length);
  const next = rest.search(new RegExp(`^#{1,${head[1].length}} `, 'm'));
  return next === -1 ? rest : rest.slice(0, next);
}

// ── finding the fix loops ─────────────────────────────────────────────

// Blocks: a heading, a numbered step, or a paragraph or bullet that opens in bold, each with what follows.
function blocks(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!out.length || /^(#{2,4} |\d+[a-z]?\.\s|\*\*|\s{0,3}- \*\*)/.test(line)) out.push([]);
    out[out.length - 1].push(line);
  }
  return out.map((b) => b.join('\n'));
}
const sentences = (b) => flat(b.replace(/\n\s*\n/g, '. ')).split(/(?<=[.!?])\s+/);
const RED = /\bred\b|\btests? fail\w*|\bon a failure\b|\bgate fails\b/i;
const FIX = /\bfix loop\b|job `fix`|back to the builder|\bfix first\b|story-builder|\bdiagnos|\bretried\b/i;
// A test that must fail before its code exists is not a red test to sort.
const NEW_TEST = /passes? before|red step|red set|red-evidence|seen red/i;
const sendsRedToAFix = (s) => RED.test(s) && FIX.test(s) && !NEW_TEST.test(s);
const fixLoops = (text) => blocks(text).filter((b) => sentences(b).some(sendsRedToAFix));
const unsorted = (text) => fixLoops(text).filter((b) => !b.includes(TITLE)).map((b) => b.split('\n')[0].slice(0, 70));

// The block that starts with `start` inside the part of the text after `after`.
const blockAt = (after, start) => blocks(BODY.slice(BODY.indexOf(after))).find((b) => start.test(b)) || '';

const SORT_CHECKS = {
  'alone first': has(/\balone\b[\s\S]*\bthree times\b[\s\S]*\bscratch\b/i),
  'the longer limit only after a timeout, never for a unit test': has(/three times[^.]*\blimit\b/i),
  'integration and end to end only': has(/only integration and end-to-end tests get the longer/i),
  'then on the base branch in a scratch copy': has(/worktree\.js[^.]*scratch[^.]*origin\/<base>|scratch copy[^.]*origin\/<base>/i),
  'recorded through the script': has(/red-tests\.js"? record/i),
  'before any fix': has(/before (any|every|the) fix/i),
  'a failure main does not show is a pass': has(/`pass` for a pass or another failure/i),
  'what the same failure is': has(/the same failure is the same first error line or failed assertion, or a timeout at the same limit/i),
  'main runs with the same limit as here': has(/the same limit is the one the last run of it here had/i),
};

test('Skill_AloneThenLongerThenMain_BeforeEveryFixLoop (AC1)', () => {
  const planted = '5. **See them green.** Red goes back to the builder (job `fix`).\n';
  assert.strictEqual(unsorted(planted).length, 1, 'planted fix loop that skips the check must be rejected');
  assert.deepStrictEqual(unsorted(planted.replace('Red goes', `First **${TITLE}**. Red goes`)), []);

  rejectsPlants(SORT_CHECKS, 'Before any fix, run the test alone. After a timeout run it with three times the limit; only integration and end-to-end tests get the longer re-run. Then run it in a scratch copy of origin/<base>. `--main` is `pass` for a pass or another failure. The same failure is the same first error line or failed assertion, or a timeout at the same limit; the same limit is the one the last run of it here had. Save it with `red-tests.js record`.', {
    'alone first': ['run the test alone', 'run the whole suite'],
    'the longer limit only after a timeout, never for a unit test': ['three times the limit', 'no limit'],
    'integration and end to end only': ['only integration and end-to-end tests get', 'every test gets'],
    'then on the base branch in a scratch copy': ['of origin/<base>', 'of the Feature branch'],
    'recorded through the script': ['red-tests.js record', 'a note'],
    'before any fix': ['Before any fix', 'After the fix'],
    'a failure main does not show is a pass': ['`pass` for a pass or another failure', '`fail` for a pass or another failure'],
    'what the same failure is': ['the same first error line', 'any error line'],
    'main runs with the same limit as here': ['the one the last run of it here had', 'the normal one'],
  });
  assert.deepStrictEqual(missing(SORT_CHECKS, section(BODY)), [], `SKILL.md, "${TITLE}"`);

  assert.ok(fixLoops(BODY).length >= 5, `the scan must find the fix loops, found ${fixLoops(BODY).length}`);
  // The section's own steps are the check itself, so they are not asked to name it.
  assert.deepStrictEqual(unsorted(BODY.replace(section(BODY), '\n')), [], 'every fix loop names the check in front of it');
  // Loops whose own words name no red test: the story review and the panel's fix loop.
  for (const [name, block] of [
    ['story loop step 6', blockAt('## The story loop', /^6\. \*\*Review/)],
    ['the panel fix loop', blockAt('### The Feature panel', /^6\. \*\*The fix loop/)],
  ]) {
    assert.ok(block, `${name} must be found`);
    assert.ok(block.includes(TITLE), `${name} names the check`);
  }
  const red = blockAt('## The story loop', /^3\. \*\*See them red/);
  assert.ok(red, 'step 3 must be found');
  assert.ok(!red.includes(TITLE), 'never step 3, where new tests must fail');
});

const ROUTE_CHECKS = {
  'the story commits only when allow exits 0': has(/red-tests\.js"? allow[^.]*exits 0|allow[^.]*exits 0/i),
  'a small repair is one builder attempt': has(/one `story-builder` attempt/i),
  'in its own commit': has(/\bown (`fix:` )?commit/i),
  'settled with the commit': has(/settle[^.]*--commit/i),
  'the size is checked': has(/red-tests\.js"? small|`small`/i),
  'a bigger one is asked': has(/(\bbigger\b|not small)[\s\S]{0,300}?questions\.js"? add/i),
  'never walked away from': has(/never (walked away from|registered and left)/i),
  'no skip, retry, loosening or longer limit': has(/(never|no repair)[^.]*\bskips?\b[^.]*\bretr(y|ies)\b[^.]*\bloosens?\b[^.]*\blimit\b/i),
  'nothing committed under --no-ship': has(/`--no-ship`[^.]*nothing is committed/i),
  'the repair names its module as touched': has(/names the repair's module as a touched module/i),
  'the neighbour tests run before the repair commit': has(/neighbour tests of the repaired paths[^.]*green/i),
  'the cheap scan of the repair commit': has(/loosened-scan\.js"? --base/i),
  'then a fresh reviewer reads its diff': has(/fresh `story-reviewer` \(model: `sonnet`[\s\S]{0,250}?reads the commit's diff/i),
  'for one question only': has(/one question only[\s\S]{0,80}?must not skip, retry, weaken, remove or shorten the test or an assertion, or raise a limit/i),
  'the undo is verified': has(/diff --quiet <[^>]+> HEAD -- <[^>]+>[^.]*must exit 0/i),
  'the question names the test': has(/question'?s? text names the test/i),
  'the reviewer has criteria in every run': has(/the story's criteria \(the Feature's after its stories; `none` in a `--rework` run\)/i),
};
const GOOD_ROUTES = [
  'The story may commit when `red-tests.js allow` exits 0.',
  'A small repair is one `story-builder` attempt, then `small`, in its own `fix:` commit and `settle --commit`.',
  'A bigger one is asked with `questions.js add`.',
  'A red test is never walked away from.',
  'No repair skips, retries or loosens the test or raises its limit.',
  'Under `--no-ship` nothing is committed.',
  'The brief names the repair\'s module as a touched module.',
  'The neighbour tests of the repaired paths are green.',
  'Run `loosened-scan.js --base <x>`.',
  'A fresh `story-reviewer` (model: `sonnet`) reads the commit\'s diff for one question only: it must not skip, retry, weaken, remove or shorten the test or an assertion, or raise a limit.',
  'Then `git diff --quiet <before> HEAD -- <paths>` must exit 0.',
  "The question's text names the test.",
  "It gets the story's criteria (the Feature's after its stories; `none` in a `--rework` run).",
].join(' ');

test('Skill_RoutesByVerdictAndNeverWalksAway (AC2)', () => {
  rejectsPlants(ROUTE_CHECKS, GOOD_ROUTES, {
    'the story commits only when allow exits 0': ['exits 0', 'was run'],
    'a small repair is one builder attempt': ['one `story-builder` attempt', 'any number of attempts'],
    'in its own commit': ['its own `fix:` commit', "the story's commit"],
    'settled with the commit': ['settle --commit', 'nothing'],
    'the size is checked': ['then `small`', 'then no check'],
    'a bigger one is asked': ['is asked with `questions.js add`', 'is registered'],
    'never walked away from': ['never walked away from', 'often left behind'],
    'no skip, retry, loosening or longer limit': ['No repair skips', 'A repair skips'],
    'nothing committed under --no-ship': ['nothing is committed', 'it is committed'],
    'the repair names its module as touched': ['as a touched module', 'as a forbidden module'],
    'the neighbour tests run before the repair commit': ['The neighbour tests of the repaired paths', 'The test alone'],
    'the cheap scan of the repair commit': ['loosened-scan.js --base', 'nothing --base'],
    'then a fresh reviewer reads its diff': ["reads the commit's diff", 'is told of the commit'],
    'for one question only': ['weaken, remove or shorten', 'rename'],
    'the undo is verified': ['must exit 0', 'may be run'],
    'the question names the test': ['text names the test', 'text is free'],
    'the reviewer has criteria in every run': ["the Feature's after its stories", 'nothing after its stories'],
  });
  assert.deepStrictEqual(missing(ROUTE_CHECKS, section(BODY)), [], `SKILL.md, "${TITLE}"`);

  const commit = flat(blockAt('## The story loop', /^7\. /));
  assert.match(commit, /never on red[^.]*except[^.]*red-tests\.js"? allow/i, 'step 7: never on red, except what allow accepts');
  assert.doesNotMatch(flat(BODY), /`slow:` line for an older test is logged[^.]*not fixed here/i, 'a slow older test goes through the same check');

  const deferrals = (t) => /red test is never deferred by the run[^.]*(\.[^.]*)?only a person/i.test(flat(t));
  assert.ok(deferrals('A red test is never deferred by the run, whoever broke it; only a person can choose that.'));
  assert.ok(!deferrals('A red test may be deferred by the run; only a person can undo that.'), 'planted opposite must be rejected');
  assert.ok(deferrals(read(path.join(RULES, 'deferrals.md'))), 'rules/deferrals.md');

  const autonomous = (t) => /small repair[^.]*self-answered[^.]*not a scope change/i.test(flat(t)) && /bigger one is asked/i.test(flat(t));
  assert.ok(autonomous('A small repair is self-answered and is not a scope change; a bigger one is asked.'));
  assert.ok(!autonomous('A small repair is asked; a bigger one is self-answered.'), 'planted opposite must be rejected');
  assert.ok(autonomous(read(path.join(RULES, 'autonomous-mode.md'))), 'rules/autonomous-mode.md');
});

test('Skill_EveryWholeSuiteResultIsRecorded (AC3)', () => {
  const recorded = (t) => sentences(t).some((s) => /every whole-suite (result|run)/i.test(s) && /suite-runs\.js"? record/i.test(s) && /main session/i.test(s));
  const good = 'Every whole-suite result is recorded with `suite-runs.js record` by the main session.';
  assert.ok(recorded(good));
  assert.ok(!recorded(good.replace('Every whole-suite result', 'A red result')), 'planted opposite must be rejected');
  assert.ok(recorded(BODY), 'SKILL.md: the main session records every whole-suite result');
});

// The part of /implement from one heading to the next heading of the same or a higher level.
function part(title) {
  const head = BODY.match(new RegExp(`^(#{2,3}) ${title}.*$`, 'm'));
  if (!head) return '';
  const rest = BODY.slice(head.index + head[0].length);
  const next = rest.search(new RegExp(`^#{1,${head[1].length}} `, 'm'));
  return next === -1 ? rest : rest.slice(0, next);
}

const RUN_CHECKS = {
  'a repaired test red again is judged again': has(/red again after its repair commit/i),
  'a Feature run uses --feature': has(/a Feature run always uses `--feature`, inside a story too/i),
  'project text never goes inline': has(/`--test`[\s\S]{0,60}?`--suite`[\s\S]{0,20}?`--did-not-run`[\s\S]{0,120}?`"\$\(cat <file>\)"`, never inline/i),
  'a resume looks for owed repairs': has(/On a resume[^.]*red-tests\.js open/i),
  'a half-done repair is put back': has(/put back the uncommitted files of a half-done/i),
  'a rework asks in chat and never settles a big one': has(/big repair \(any that is not small\) is asked in chat and never settled/i),
  'a rework pushes nothing untold': has(/nothing is pushed while a test that `red-tests\.js open --story pr-<PR#>` lists has not been told/i),
  'a rework comments the section on the PR': has(/`run-report\.js --story pr-<PR#>` prints[^.]*comment/i),
  'a rework repairs between its commit and its push': has(/small repair is made after step g's commit and before its push/i),
};
const GOOD_RUNS = [
  'It is checked again when it is red again after its repair commit.',
  'A Feature run always uses `--feature`, inside a story too.',
  '`--test`, `--suite` and `--did-not-run` are passed as `"$(cat <file>)"`, never inline.',
  'On a resume, run `red-tests.js open` first.',
  'Put back the uncommitted files of a half-done one.',
  'A big repair (any that is not small) is asked in chat and never settled.',
  'Nothing is pushed while a test that `red-tests.js open --story pr-<PR#>` lists has not been told to the person.',
  'What `run-report.js --story pr-<PR#>` prints goes on the PR as a comment.',
  "A small repair is made after step g's commit and before its push.",
].join(' ');

test('Skill_RecheckQuotingResumeAndRework (AC5)', () => {
  rejectsPlants(RUN_CHECKS, GOOD_RUNS, {
    'a repaired test red again is judged again': ['red again after', 'green after'],
    'a Feature run uses --feature': ['always uses `--feature`', 'may use `--story`'],
    'project text never goes inline': ['never inline', 'or inline'],
    'a resume looks for owed repairs': ['run `red-tests.js open` first', 'go on'],
    'a half-done repair is put back': ['Put back', 'Keep'],
    'a rework asks in chat and never settles a big one': ['and never settled', 'and settled'],
    'a rework pushes nothing untold': ['Nothing is pushed', 'All is pushed'],
    'a rework comments the section on the PR': ['as a comment', 'nowhere'],
    'a rework repairs between its commit and its push': ['before its push', 'after its push'],
  });
  assert.deepStrictEqual(missing(RUN_CHECKS, section(BODY)), [], `SKILL.md, "${TITLE}"`);

  // Both resume paths and the rework's push point at those rules.
  for (const [name, text] of [['Resume mode', part('Resume mode')], ['Resume a Feature', part('Resume a Feature')]]) {
    assert.ok(text.includes(TITLE) && text.includes('"On a resume"'), `${name} names the check`);
  }
  const push = blockAt('## Rework mode', /^\*\*g\. /);
  assert.ok(push.includes(TITLE) && push.includes('"A `--rework` run"'), 'rework step g names the check');
  // Step g lists its commit and push together, so it says what goes between them.
  assert.match(flat(push), /small repair[^.]*between the commit and the push/i, 'rework step g');
  const stale = (t) => /`--rework` run has no story or Feature (folder|id)/i.test(flat(t));
  assert.ok(stale('A `--rework` run has no story or Feature folder at all.'));
  assert.ok(!stale(BODY), 'a rework has a tasks/stories/pr-<n>/ folder');
});

test('Rules_ABrokenTestNotOfThisFeatureIsSortedNotSkipped (AC5)', () => {
  const sorted = (t) => /not related to the current feature[^.]*\.\s*Never skip it: `\/implement` sorts it first and repairs it, or asks/i.test(flat(t));
  assert.ok(sorted("If a test breaks and it's not related to the current feature — that's a regression. Never skip it: `/implement` sorts it first and repairs it, or asks."));
  assert.ok(!sorted("If a test breaks and it's not related to the current feature — that's a regression. Fix it before proceeding."));
  assert.ok(sorted(read(path.join(RULES, 'test-philosophy.md'))), 'rules/test-philosophy.md');
});

// The session's own gate questions: what is already red or cannot run is a fact there, never a question.
const KNOWN = 'Already red, or cannot run';
const KNOWN_CHECKS = {
  'the three and the unrunnable suite': has(/already red, flaky or slow on the base branch and a suite that cannot run on this computer/i),
  'from the plan heading': has(/## Known on the base branch/),
  'shown as facts, never asked': has(/shown at the gate as facts, never asked there/i),
  'no new story, stand-in or deferral': has(/never answered with a new story, a stand-in or a deferral/i),
  'the build rules handle them': has(/build handles them by Red tests this run did not cause and A suite that cannot run\b/i),
  'an autonomous gate still approves itself': has(/do not stop an `--autonomous` gate from approving itself/i),
};

test('Skill_PlanGate_ShowsKnownRedsAsFactsAndNeverAsks', () => {
  rejectsPlants(KNOWN_CHECKS, 'A test already red, flaky or slow on the base branch and a suite that cannot run on this computer (the plan\'s `## Known on the base branch` lines) are shown at the gate as facts, never asked there and never answered with a new story, a stand-in or a deferral, and they do not stop an `--autonomous` gate from approving itself. The build handles them by **Red tests this run did not cause** and **A suite that cannot run**.', {
    'the three and the unrunnable suite': ['cannot run on this computer', 'was not run'],
    'from the plan heading': ['## Known on the base branch', '## Probes'],
    'shown as facts, never asked': ['as facts, never asked there', 'as questions, asked there'],
    'no new story, stand-in or deferral': ['never answered with', 'answered with'],
    'the build rules handle them': ['The build handles them', 'The gate handles them'],
    'an autonomous gate still approves itself': ['they do not stop', 'they stop'],
  });
  const home = BODY.split('\n\n').filter((p) => p.startsWith(`**${KNOWN}.**`));
  assert.strictEqual(home.length, 1, 'the rule has one home');
  assert.ok(BODY.indexOf(home[0]) > BODY.indexOf('\n### The plan gate\n'), 'its home is The plan gate');
  assert.deepStrictEqual(missing(KNOWN_CHECKS, home[0]), []);
});

test('Skill_EveryPlaceThatCollectsGateQuestions_PointsAtTheKnownFactsRule', () => {
  const places = {
    'gate-<n> ids': 'The other items the plan gate puts to the person',
    'Feature plan gate': '6. **The one stop — the plan gate**',
    'Goal definition': 'Define it yourself from the brief',
    'single story plan gate': 'The run\'s one stop (with `--step`, its third)',
  };
  // The place itself: from its opening words to the next blank line.
  const at = (start) => {
    const from = BODY.indexOf(start);
    assert.ok(from !== -1, `${start} must be found`);
    return flat(BODY.slice(from, BODY.indexOf('\n\n', from)));
  };
  const points = (t) => t.includes(`"${KNOWN}"`);
  assert.ok(points(`ask them (not what is under "${KNOWN}")`));
  assert.ok(!points('ask every one of them'), 'planted text with no pointer must be rejected');
  assert.deepStrictEqual(Object.keys(places).filter((k) => !points(at(places[k]))), []);
});
