// Doc-consistency probe for story #6j2VR4rpGGvvPPgR, "say did not run, never passed". Nothing parses this
// prose, so a lost sentence does not throw; this probe pins it. Each check is tried on planted text saying the
// opposite (must be rejected) and on the real file (the enforcement).
//
// It reads /implement's own SKILL.md and rules/. The agents' text is in
// agents/__tests__/agent-text-did-not-run.test.js.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const OWN = path.join(__dirname, '..');
const RULES = path.join(OWN, '..', '..', 'rules');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const flat = (s) => String(s).replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();

const SKILL = read(path.join(OWN, 'SKILL.md'));
const BODY = SKILL.slice(SKILL.indexOf('## Before you start'));
const TITLE = 'A suite that cannot run';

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

// From the heading that starts with `title` up to the next heading of the same or a higher level.
function section(text, title) {
  const head = text.match(new RegExp(`^(#{2,3}) ${title}.*$`, 'm'));
  if (!head) return '';
  const rest = text.slice(head.index + head[0].length);
  const next = rest.search(new RegExp(`^#{1,${head[1].length}} `, 'm'));
  return next === -1 ? rest : rest.slice(0, next);
}
const paragraph = (text, start) => text.split(/\n\s*\n/).find((p) => p.startsWith(start)) || '';

const FLOW_CHECKS = {
  'find out why and fix it first': has(/find out why and fix it[\s\S]*\bask\b[^.]*\b(password|sign-in)/i),
  'fixed inside the project, then run': has(/\binside the project\b[\s\S]*\brun(s)? the suite\b/i),
  'up to three tries, each logged': has(/each try is one decisions-log line[^.]*\.\s*up to three tries|up to three tries[^.]*decisions-log/i),
  'when to ask': has(/\bask\b[^.]*(password|sign-in)[^.]*money[^.]*whole computer[^.]*three tries/i),
  'the question': has(/kind: "?did-not-run"?[^.]*suite\b/i),
  'open-pr is the last option': has(/last(,)? open-pr\b/i),
  'never the run\'s own choice': has(/open-pr is never the run's own choice/i),
  'only a reply that says yes': has(/only from a reply that says yes to that question/i),
  'neither autonomous nor a take-what-you-recommend reply': has(/neither --autonomous nor [^.]*take what you recommend[^.]*gives it/i),
  'free text is not a yes': has(/free-text answer that is not that option is not a yes/i),
  'the PR says it': has(/<suite>: did not run: <reason>/i),
  'its only proof waits for a person': has(/proven only by that suite is needs-person/i),
};

const FLOW = [
  '1. **Find out why and fix it.** Do what a developer would inside the project, then run the suite. Each try is one decisions-log line. Up to three tries.',
  '2. **Ask** when it needs a password or a sign-in, anything that costs money, an install on the whole computer, or is still stuck after three tries. The question (`kind: "did-not-run"`, `suite: <name>`) has ways to get it running, and last `open-pr`.',
  '4. With `open-pr` chosen the PR opens with `<suite>: did not run: <reason>`, and a criterion proven only by that suite is `needs-person`.',
  '`open-pr` is never the run\'s own choice: it records it only from a reply that says yes to that question. Neither `--autonomous` nor a reply such as "take what you recommend" gives it, and a free-text answer that is not that option is not a yes.',
].join('\n');

test('Skill_FixFirstThenAskThenOnlyOnAYes (AC3)', () => {
  rejectsPlants(FLOW_CHECKS, FLOW, {
    'find out why and fix it first': ['**Find out why and fix it.**', 'Ask for the password at once.'],
    'fixed inside the project, then run': ['inside the project, then run the suite', 'on the whole computer'],
    'up to three tries, each logged': ['Up to three tries.', 'One try.'],
    'when to ask': [', an install on the whole computer,', ','],
    'the question': ['kind: "did-not-run"', 'kind: "other"'],
    'open-pr is the last option': ['last `open-pr`', 'first `open-pr`'],
    'never the run\'s own choice': ['is never the run\'s own choice', 'is the run\'s own choice'],
    'only a reply that says yes': ['only from a reply that says yes to that question', 'without asking'],
    'neither autonomous nor a take-what-you-recommend reply': ['Neither `--autonomous` nor', 'Both `--autonomous` and'],
    'free text is not a yes': ['is not a yes', 'is a yes'],
    'the PR says it': ['did not run: <reason>', 'N/A'],
    'its only proof waits for a person': ['is `needs-person`', 'is `met`'],
  });
  assert.deepStrictEqual(missing(FLOW_CHECKS, section(BODY, TITLE)), [], `SKILL.md, "${TITLE}"`);
});

test('Skill_EveryPlaceThatRunsASuiteUsesTheSection (AC3)', () => {
  const places = {
    'the panel, step 1': (section(BODY, 'The Feature panel').match(/^1\. [\s\S]*?(?=^2\. )/m) || [''])[0],
    'Prove it': section(BODY, 'Prove it'),
    'the Feature\'s PR': section(BODY, 'The Feature\'s PR'),
    'Phase 2.5': section(BODY, 'Phase 2\\.5'),
    'the standalone e2e gate': paragraph(BODY, '**e2e goal gate'),
  };
  for (const [name, text] of Object.entries(places)) assert.ok(text.trim(), `companion: ${name} was found`);
  assert.deepStrictEqual(Object.keys(places).filter((k) => !flat(places[k]).includes(TITLE)), []);
});

test('Skill_NotSetUpStaysRed (AC4)', () => {
  const stays = has(/missing e2e command \(NOT SET UP\) is not a machine problem and stays red/i);
  assert.ok(stays('A missing e2e command (NOT SET UP) is not a machine problem and stays red.'));
  assert.ok(!stays('A missing test command (NOT SET UP) is not a machine problem and stays red.'), 'planted text must be rejected');
  assert.ok(stays(flat(section(BODY, TITLE))), `SKILL.md, "${TITLE}"`);
});

test('Skill_RecordsTheTestsSkippedHere (AC1)', () => {
  const passes = (t) => /--skipped-here/.test(t);
  assert.ok(passes('suite-runs.js record ... --skipped-here <file>'));
  assert.ok(!passes('suite-runs.js record ... --skipped <s>'), 'planted command without it must be rejected');
  const durations = BODY.slice(BODY.indexOf('**Suite durations.**')).split(/^## /m)[0];
  assert.ok(durations.includes('suite-runs.js'), 'companion: the recording command was found');
  assert.ok(passes(durations), 'SKILL.md, Suite durations');
});

test('Skill_ACrashIsRecordedAsAFailure (AC5)', () => {
  const red = (t) => /started and then crashed is recorded with --failed at least 1/i.test(flat(t));
  assert.ok(red('A suite that started and then crashed is recorded with `--failed` at least 1.'));
  assert.ok(!red('A suite that started and then crashed is recorded with `--failed 0`.'), 'planted zero must be rejected');
  assert.ok(red(BODY.slice(BODY.indexOf('**Suite durations.**')).split(/^## /m)[0]), 'SKILL.md, Suite durations');
});

test('Skill_TheQuestionIsTiedToTheRecordedReason (AC3)', () => {
  const tied = (t) => /reason: <reason> as the line suite-runs\.js record printed/i.test(flat(t));
  const same = (t) => /same as before, record the same reason text[^.]*not asked twice/i.test(flat(t));
  const good = 'The question holds `reason: <reason>` as the line `suite-runs.js record` printed. When the cause is the same as before, record the same reason text, so the person is not asked twice.';
  assert.ok(tied(good) && same(good));
  assert.ok(!tied('The question holds the suite only.'), 'planted untied question must be rejected');
  assert.ok(!tied('`reason: <reason>` as `run-report.js` prints it.'), 'planted report as the source must be rejected');
  assert.ok(!same('When the cause is the same as before, record a new reason text.'), 'planted new text must be rejected');
  const text = section(BODY, TITLE);
  assert.ok(tied(text) && same(text), `SKILL.md, "${TITLE}"`);
});

test('Skill_TheStandalonePrIsCheckedBeforeItOpens (AC3, AC4)', () => {
  const checks = (t) => {
    const p = flat(paragraph(t, '**Before the PR opens'));
    return /also under --quick/i.test(p) && /open-pr/.test(p) && /needs-person/.test(p) && /PR body/.test(p);
  };
  const good = '**Before the PR opens (also under `--quick`):** check the `open-pr` answer, `needs-person` and the line in the PR body.';
  assert.ok(checks(good));
  assert.ok(!checks(good.replace('also under `--quick`', 'skipped with `--quick`')), 'planted --quick skip must be rejected');
  assert.ok(checks(BODY), 'SKILL.md has the check');
  const at = BODY.indexOf('**Before the PR opens');
  assert.ok(at > BODY.indexOf('Spawn a **`story-pr-agent`**') && at < BODY.indexOf('**Ship it'), 'after the body is drafted, before the PR opens');
});

test('Skill_ASuiteThatCannotRunIsAPauseTrigger (AC3)', () => {
  const listed = (t) => /\*\*Pause-anyway triggers\*\*[\s\S]*?^- [^\n]*suite that cannot run[\s\S]*?\n\n/im.test(t);
  assert.ok(listed('**Pause-anyway triggers**:\n- a **suite that cannot run**;\n\n'));
  assert.ok(!listed('**Pause-anyway triggers**:\n- a contradiction;\n\nA suite that cannot run.\n\n'), 'planted text outside the list must be rejected');
  assert.ok(listed(BODY), 'SKILL.md, Autonomous mode');
});

test('Rules_OpeningWithoutASuiteIsNeverSelfAnswered (AC3)', () => {
  const never = has(/suite that did not run is never self-answered|never self-answer\w*[^.]*suite that did not run/i);
  assert.ok(never('Opening a PR with a suite that did not run is never self-answered.'));
  assert.ok(!never('Opening a PR with a suite that did not run is self-answered.'), 'planted text must be rejected');
  assert.deepStrictEqual(['autonomous-mode.md', 'test-philosophy.md'].filter((f) => !never(flat(read(path.join(RULES, f))))), []);
});

test('Skill_AReworkAsksInChatAndPushesOnlyOnAYes (AC3)', () => {
  const rule = has(/did not run[^.]*asked about in chat[^.]*nothing is pushed while[^.]*no yes/i);
  assert.ok(rule('A suite that did not run is asked about in chat, and nothing is pushed while it has no yes.'));
  assert.ok(!rule('A suite that did not run is asked about in chat. Then push.'), 'planted push must be rejected');
  const rework = paragraph(BODY, '**A `--rework` run**');
  assert.ok(rework.trim(), 'companion: the paragraph was found');
  assert.ok(rule(flat(rework)), 'SKILL.md, "A --rework run"');
});
