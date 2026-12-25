// Doc-consistency probe for story #6jFMG2jhrRmmHXr2, "a suite only CI can run is finished when CI passes".
// Nothing parses this prose, so a lost sentence does not throw; this probe pins it. Each check is tried on
// planted text saying the opposite (must be rejected) and on the real file (the enforcement).
//
// It reads /implement's own SKILL.md, rules/ and templates/.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const OWN = path.join(__dirname, '..');
const ROOT = path.join(OWN, '..', '..');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const flat = (s) => String(s).replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();

const SKILL = read(path.join(OWN, 'SKILL.md'));
const BODY = SKILL.slice(SKILL.indexOf('## Before you start'));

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

const WAIT_CHECKS = {
  'a Feature and a standalone run': has(/Feature and (a )?standalone/i),
  'logs that it is waiting': has(/after the PR opens[^.]*event=ci-waiting/i),
  'follows the check in the background': has(/follows? the check in the background/i),
  'waits itself, never hands over': has(/never ends its turn while[^.]*CI[^.]*and never hands the wait to the person/i),
  'asks the script': has(/ci-checks\.js wait --pr/i),
  'cards stay in review': has(/cards? stays? in (in-)?review/i),
  'no done and no run-finished': has(/no event=run-finished[^.]*no "done"[^.]*while CI is owed/i),
  'passed is logged and said': has(/passed:[^.]*event=ci-result[^.]*<suite>: passed in CI: <check( name)?>/i),
  'only then finished': has(/only then[^.]*(criterion is met|run finishes)/i),
  'the step stays pr while owed': has(/saved step stays pr while CI is owed/i),
  'done only after it passed': has(/becomes done only after (it|CI) (has )?passed/i),
};
const WAIT = [
  'For a Feature and a standalone run alike. After the PR opens the run logs `event=ci-waiting` and follows the check in the background with `ci-checks.js wait --pr <id> --check <name>`.',
  'The run never ends its turn while CI is running, and never hands the wait to the person. The cards stay in review.',
  'There is no `event=run-finished` line and no "done" in the summary while CI is owed.',
  '`passed`: print `event=ci-result`, the PR body\'s line becomes `<suite>: passed in CI: <check name>`, and only then the criterion is met and the run finishes.',
  'The saved step stays `pr` while CI is owed and becomes `done` only after it passed, so `resume-point.js` never says finished early.',
].join('\n');

test('Skill_NotDoneWhileCiIsOwed (AC2)', () => {
  rejectsPlants(WAIT_CHECKS, WAIT, {
    'a Feature and a standalone run': ['Feature and a standalone run alike', 'Feature only'],
    'logs that it is waiting': ['After the PR opens', 'Before the run starts'],
    'follows the check in the background': ['follows the check in the background', 'leaves the check to the reviewer'],
    'waits itself, never hands over': ['never hands the wait to the person', 'hands the wait to the person'],
    'asks the script': ['ci-checks.js wait --pr', 'a look at the page of'],
    'cards stay in review': ['stay in review', 'move to done'],
    'no done and no run-finished': ['There is no `event=run-finished`', 'Print `event=run-finished`'],
    'passed is logged and said': ['passed in CI:', 'passed:'],
    'only then finished': ['only then', 'at once'],
    'the step stays pr while owed': ['stays `pr`', 'becomes `done`'],
    'done only after it passed': ['only after it passed', 'as soon as the PR is open'],
  });
  assert.deepStrictEqual(missing(WAIT_CHECKS, section(BODY, 'Following CI')), [], 'SKILL.md, "Following CI"');
});

test('Skill_DoneIsHeldBackWhereverAPrOpens (AC2)', () => {
  const places = {
    'the Feature\'s PR': section(BODY, 'The Feature\'s PR'),
    'Phase 3': section(BODY, 'Phase 3'),
    'Hard rules': section(BODY, 'Hard rules'),
  };
  for (const [name, text] of Object.entries(places)) assert.ok(text.trim(), `companion: ${name} was found`);
  assert.deepStrictEqual(['the Feature\'s PR', 'Phase 3'].filter((k) => !/ci-owed[\s\S]*Following CI|Following CI[\s\S]*ci-owed/.test(places[k])), [], 'each place that opens a PR goes to Following CI when CI is owed');
  const never = (t) => /never[^.]*"?done"?[^.]*while CI is owed|while CI is owed[^.]*never[^.]*done/i.test(flat(t));
  assert.ok(never('A run is never "done" while CI is owed.'));
  assert.ok(!never('A run is "done" while CI is owed.'), 'planted text must be rejected');
  assert.ok(never(places['Hard rules']), 'SKILL.md, Hard rules');
});

const RED_CHECKS = {
  'the log goes to the fix loop as a red test': has(/failed[^.]*log goes to the fix loop as a red test/i),
  'a new commit': has(/a new commit/i),
  'the password scan before that push': has(/scanned? for passwords[^.]*before (that|the) push/i),
  'the same branch': has(/push(ed)? to the same branch/i),
  'never forced': has(/never forced/i),
  'the wait starts again': has(/wait starts again/i),
  'three tries then debug': has(/three tries, then \/debug/i),
  'a suite that ran nowhere is asked': has(/ran nothing[^.]*missing[^.]*ran nowhere[^.]*person is asked/i),
  'a time limit': has(/after 60 minutes[^.]*pauses/i),
  'the project\'s own limit': has(/CI wait limit:/),
  'a failed lookup is not waiting': has(/failed lookup is (an error|not)[^.]*never[^.]*(waiting|passed)/i),
  'missing is waited for first': has(/missing is waited for up to 10 minutes before it counts as never appeared/i),
  'the run of the pushed commit': has(/waits? for the run of the pushed commit/i),
  'an earlier result does not count': has(/result of (the|an) earlier commit (does not|never) counts?/i),
  'the first look waits for the PR head': has(/first look is after the PR shows the pushed commit as its head/i),
};
const RED = [
  '`failed`: the log goes to the fix loop as a red test, then a new commit. It is scanned for passwords before that push, then pushed to the same branch, never forced, and the wait starts again.',
  'Three tries, then `/debug`.',
  '`ran nothing` (the log shows no tests, or the check was skipped) or `missing`: the suite ran nowhere, so the person is asked.',
  'Still waiting after 60 minutes: the run pauses and says so. A project may write its own `CI wait limit:`. A failed lookup is an error, never read as waiting.',
  'Right after a push a check may not be there yet: `missing` is waited for up to 10 minutes before it counts as never appeared.',
  'After a new push the run logs `event=ci-waiting` again and waits for the run of the pushed commit: a result of the earlier commit does not count.',
  'The first look is after the PR shows the pushed commit as its head.',
].join('\n');

test('Skill_RedCiGoesToTheFixLoopAndIsPushedAgain (AC2)', () => {
  rejectsPlants(RED_CHECKS, RED, {
    'the log goes to the fix loop as a red test': ['goes to the fix loop as a red test', 'is shown to the person'],
    'a new commit': ['a new commit', 'an amended commit'],
    'the password scan before that push': ['scanned for passwords before that push', 'pushed without a scan'],
    'the same branch': ['pushed to the same branch', 'pushed to a new branch'],
    'never forced': ['never forced', 'forced'],
    'the wait starts again': ['the wait starts again', 'the run finishes'],
    'three tries then debug': ['Three tries, then `/debug`.', 'Try until it is green.'],
    'a suite that ran nowhere is asked': ['so the person is asked', 'so it counts as passed'],
    'a time limit': ['after 60 minutes', 'for ever'],
    'the project\'s own limit': ['CI wait limit:', 'limit:'],
    'a failed lookup is not waiting': ['never read as waiting', 'read as waiting'],
    'missing is waited for first': ['up to 10 minutes', 'for no time'],
    'the run of the pushed commit': ['the run of the pushed commit', 'whatever run is listed'],
    'an earlier result does not count': ['does not count', 'counts'],
    'the first look waits for the PR head': ['first look is after the PR shows', 'first look is before the PR shows'],
  });
  assert.deepStrictEqual(missing(RED_CHECKS, section(BODY, 'Following CI')), [], 'SKILL.md, "Following CI"');
});

// What review round 1 found: each is a sentence whose loss leaves a run finished too early or never finished.
const OWED_CHECKS = {
  'what is owed': has(/owed from its ci-waiting until a ci-result that says passed, or until it is recorded as did not run/i),
  'owed again': has(/--ci and logging ci-waiting again makes it owed again/i),
  'finished only when every suite is settled': has(/finished only when every suite once left to CI has passed there or has the person's open-pr/i),
  'an unanswered question pauses': has(/unanswered question keeps the run paused, never finished/i),
  'a pass is recorded': has(/record the run again[^;]*suite-runs\.js record[^;]*--ci/i),
  'every suite is owed after a push': has(/after every new push every suite left to CI is owed again/i),
  'the body line goes back': has(/put its body line back to not run here, CI runs it/i),
  'skipped tests are asked': has(/tests skipped[^.]*person is asked/i),
  'the wait is logged safely': has(/details? through "\$\(cat <file>\)"/i),
  'the limit of one log': has(/test command that prints no summary is not seen/i),
};
const OWED = [
  'A suite is owed from its `ci-waiting` until a `ci-result` that says passed, or until it is recorded as did not run, whichever is last; recording `--ci` and logging `ci-waiting` again makes it owed again.',
  'The run is finished only when every suite once left to CI has passed there or has the person\'s `open-pr`; an unanswered question keeps the run paused, never finished.',
  'Log both with the detail through `"$(cat <file>)"`. A test command that prints no summary is not seen.',
  '`passed`: record the run again (`suite-runs.js record --ci`).',
  'After every new push every suite left to CI is owed again: put its body line back to `not run here, CI runs it`.',
  '`tests skipped`: the person is asked.',
].join('\n');

test('Skill_OwedUntilEverySuiteIsSettled (AC2, AC3)', () => {
  rejectsPlants(OWED_CHECKS, OWED, {
    'what is owed': ['or until it is recorded as did not run', 'and for ever'],
    'owed again': ['makes it owed again', 'changes nothing'],
    'finished only when every suite is settled': ['every suite once left to CI', 'the first suite'],
    'an unanswered question pauses': ['paused, never finished', 'finished'],
    'a pass is recorded': ['record --ci', 'list'],
    'every suite is owed after a push': ['every suite left to CI is owed again', 'the red suite is owed again'],
    'the body line goes back': ['put its body line back', 'leave its body line'],
    'skipped tests are asked': ['the person is asked', 'it counts as passed'],
    'the wait is logged safely': ['through `"$(cat <file>)"`', 'inline'],
    'the limit of one log': ['is not seen', 'is counted'],
  });
  assert.deepStrictEqual(missing(OWED_CHECKS, section(BODY, 'Following CI')), [], 'SKILL.md, "Following CI"');
});

// What review round 2 found.
const ROUND2_CHECKS = {
  'asked before anything is recorded': has(/person is asked first[^.]*\. Record nothing yet/i),
  'owed while asked and after a crash': has(/stays owed while the question is open and after a crash/i),
  'only open-pr records': has(/only on the person's open-pr: record[^;]*--did-not-run/i),
  'the body line is the report\'s': has(/body's line to the did not run: line run-report\.js prints/i),
  'any other answer waits again': has(/any other answer[^.]*: do it: re-run the check and log ci-waiting again, or log it for every ci-owed: suite and push; then wait/i),
  'the same answer is asked again': has(/same answer from CI after that is a new question, also when the reason is the same/i),
  'never listed is missing': has(/check stderr still calls not listed counts as missing/i),
  'a head from elsewhere is fetched': has(/head is a commit the work folder does not have, fetch and fast-forward only[^.]*then wait/i),
  'no fast-forward is asked': has(/when that is not possible, ask/i),
  'the Azure body comes from the file': has(/az repos pr update --id <PR#> --description "\$\(cat <file>\)"/i),
  'never an inline body': has(/body from a file, never inline/i),
};
const ROUND2 = [
  '`tests skipped`: the person is asked first, with the counts. Record nothing yet: the suite stays owed while the question is open and after a crash.',
  'Only on the person\'s `open-pr`: record it (`suite-runs.js record ... --did-not-run "<reason>"`); put the PR body\'s line to the `did not run:` line `run-report.js` prints.',
  'On any other answer: do it: re-run the check and log `ci-waiting` again, or log it for every `ci-owed:` suite and push; then wait. The same answer from CI after that is a new question, also when the reason is the same.',
  'At the limit, a check stderr still calls not listed counts as `missing`.',
  'When the PR\'s head is a commit the work folder does not have, fetch and fast-forward only, then wait; when that is not possible, ask.',
  'Edit the body from a file, never inline (on Azure Repos `az repos pr update --id <PR#> --description "$(cat <file>)"`).',
].join('\n');

test('Skill_CiQuestionsKeepTheSuiteOwed (AC2, AC3)', () => {
  rejectsPlants(ROUND2_CHECKS, ROUND2, {
    'asked before anything is recorded': ['Record nothing yet', 'Record it at once'],
    'owed while asked and after a crash': ['stays owed', 'is settled'],
    'only open-pr records': ['Only on the person\'s `open-pr`', 'Before asking'],
    'the body line is the report\'s': ['`run-report.js` prints', 'the run writes'],
    'any other answer waits again': ['log it for every `ci-owed:` suite and push', 'push, then log the asked suite'],
    'the same answer is asked again': ['is a new question', 'is not asked again'],
    'never listed is missing': ['counts as `missing`', 'pauses the run'],
    'a head from elsewhere is fetched': ['fast-forward only', 'merge'],
    'no fast-forward is asked': ['not possible, ask', 'not possible, force it'],
    'the Azure body comes from the file': ['--description "$(cat <file>)"', '--description'],
    'never an inline body': ['never inline', 'or inline'],
  });
  assert.deepStrictEqual(missing(ROUND2_CHECKS, section(BODY, 'Following CI')), [], 'SKILL.md, "Following CI"');
});

// What was carried into the review panel: a resume that acts on an old answer, an old list or an old PR.
const CARRIED_CHECKS = {
  'a CI question is named in the log': has(/CI question's run-paused detail is its id/i),
  'an old answer is not carried out again': has(/answered one is carried out[^.]*only while no ci-waiting line for that suite is newer than that line/i),
  'an unpushed commit is pushed first': has(/work folder is ahead of the PR's head, push first/i),
  'the body matches the report before finished': has(/before that, make the PR body's lines match what run-report\.js prints/i),
};
const CARRIED = [
  'A CI question\'s `run-paused` detail is its id, and an answered one is carried out, on a resume too, only while no `ci-waiting` line for that suite is newer than that line.',
  'When the work folder is ahead of the PR\'s head, push first.',
  'Before that, make the PR body\'s lines match what `run-report.js` prints.',
].join('\n');

test('Skill_AResumeDoesNotActOnWhatIsOutOfDate (AC2, AC3)', () => {
  rejectsPlants(CARRIED_CHECKS, CARRIED, {
    'a CI question is named in the log': ['detail is its id', 'detail is free'],
    'an old answer is not carried out again': ['only while no', 'even when a'],
    'an unpushed commit is pushed first': ['push first', 'wait'],
    'the body matches the report before finished': ['Before that', 'Some day'],
  });
  assert.deepStrictEqual(missing(CARRIED_CHECKS, section(BODY, 'Following CI')), [], 'SKILL.md, "Following CI"');
});

const CUSTOM = { 'a custom CI answer is not a revision': has(/\(a custom answer to a CI question: as in Following CI\)/i) };
const AGAIN = { 'the owed list is read again': has(/then run resume again and follow what it prints/i) };

test('Skill_ResumeParagraphsAgreeWithFollowingCi (AC3)', () => {
  rejectsPlants(CUSTOM, 'A custom answer is a plan revision (a custom answer to a CI question: as in **Following CI**).', {
    'a custom CI answer is not a revision': ['as in **Following CI**', 'a revision too'],
  });
  rejectsPlants(AGAIN, 'Read the questions, then run `resume` again and follow what it prints.', {
    'the owed list is read again': ['run `resume` again and follow what it prints', 'follow the list printed before'],
  });
  const paragraph = (title, start) => section(BODY, title).split(/\n\s*\n/).find((p) => p.startsWith(start)) || '';
  assert.deepStrictEqual(missing(CUSTOM, paragraph('Resume mode', '**d2.')), [], 'SKILL.md, "Resume mode", d2');
  assert.deepStrictEqual(missing(CUSTOM, paragraph('Resume a Feature', '**Read the questions first.**')), [], 'SKILL.md, "Resume a Feature", the questions');
  assert.deepStrictEqual(missing(AGAIN, paragraph('Resume a Feature', '`resume` also prints')), [], 'SKILL.md, "Resume a Feature", the owed list');
});

// The command the run copies. What it does (the head, the 10 minutes, the limit) is ci-wait.test.js's.
test('Skill_TheWaitIsOneScriptCommand (AC2)', () => {
  const block = (section(BODY, 'Following CI').match(/```bash\n([\s\S]*?)```/) || [])[1] || '';
  assert.ok(block, 'companion: the block was found');
  assert.strictEqual(block.trim(), 'node "<skill-dir>/bin/ci-checks.js" wait --root "<home>" --work "<work folder>" --feature <fid> --pr <PR#> --check "$(cat <check file>)" --limit <limit>');
});

test('Skill_PrCommandsTakeThePrNumber (AC2)', () => {
  const wrong = /(--pr|gh pr (view|edit)|--id|get-pr-checks\.sh"?) <id>/;
  assert.ok(wrong.test('ci-checks.js wait --pr <id>'), 'planted text must be caught');
  assert.ok(!wrong.test('ci-checks.js wait --pr <PR#>'));
  assert.doesNotMatch(section(BODY, 'Following CI'), wrong);
  assert.doesNotMatch(BODY, /Following CI\*\* with id `pr-/, 'the rework run does not pass its state id as the PR number');
});

test('Skill_ResumeReadsAnswersBeforeFollowingCi (AC3)', () => {
  for (const title of ['Resume mode', 'Resume a Feature']) {
    const para = section(BODY, title).split(/\n\s*\n/).find((p) => /Following CI/.test(p)) || '';
    assert.ok(para, `companion: the paragraph of "${title}" was found`);
    assert.match(flat(para), /first[^.]*questions[\s\S]*Following CI/i, title);
    assert.match(flat(para), /no event=run-finished/, `${title}: a finished run is left alone`);
  }
});

test('Skill_CoversIsAskedWithTheBase (AC1)', () => {
  assert.match(section(BODY, 'A suite that cannot run'), /ci-checks\.js" covers [^\n]*--base /);
});

test('Skill_LeftToCiOnlyWithAJob (AC1)', () => {
  const ok = (t) => {
    const f = flat(t);
    return /ci-checks\.js covers/.test(f) && /ci-owed: <suite> = <check( name)?>/.test(f)
      && /<suite>: not run here, CI runs it: <check( name)?>/.test(f) && /waits-for-ci/.test(f) && /no such job[^.]*ask/i.test(f);
  };
  const good = 'Only when `ci-checks.js covers` finds the job: write `ci-owed: <suite> = <check name>`, say `<suite>: not run here, CI runs it: <check name>`, and a criterion only it proves is `waits-for-ci`. No such job: ask, as in step 2.';
  assert.ok(ok(good));
  assert.ok(!ok(good.replace('No such job: ask, as in step 2.', 'No such job: leave it to CI anyway.')), 'planted text must be rejected');
  assert.ok(!ok(good.replace('`ci-checks.js covers` finds the job', 'the project has a CI file')), 'planted unchecked CI must be rejected');
  assert.ok(ok(section(BODY, 'A suite that cannot run')), 'SKILL.md, "A suite that cannot run"');
});

test('Skill_ResumeLooksAtCiAgainAndTheEventsAreListed (AC3)', () => {
  for (const title of ['Resume mode', 'Resume a Feature']) {
    const text = section(BODY, title);
    assert.ok(text.trim(), `companion: "${title}" was found`);
    assert.ok(/ci-owed/.test(text) && /Following CI/.test(text), `SKILL.md, "${title}" sends a run that owes CI to Following CI`);
  }
  const events = BODY.split(/\n\s*\n/).find((p) => p.startsWith('Events:')) || '';
  assert.ok(events, 'companion: the Events list was found');
  assert.deepStrictEqual(['ci-waiting', 'ci-result'].filter((e) => !events.includes(`\`${e}\``)), []);
});

test('Rules_FollowingCiIsWaitedForAndOwedIsUnfinished (AC2)', () => {
  const waited = (t) => /following CI[^.]*(is waited for|waited for)[^.]*not handed over/i.test(flat(t));
  assert.ok(waited('Following CI is waited for, not handed over.'));
  assert.ok(!waited('Following CI is handed over, not waited for.'), 'planted text must be rejected');
  const unfinished = (t) => /suite (owed by CI|that CI still owes) is unfinished work, not a deferral/i.test(flat(t));
  assert.ok(unfinished('A suite owed by CI is unfinished work, not a deferral.'));
  assert.ok(!unfinished('A suite owed by CI is a deferral, not unfinished work.'), 'planted text must be rejected');
  assert.ok(waited(read(path.join(ROOT, 'rules', 'background-work.md'))), 'rules/background-work.md');
  assert.ok(unfinished(read(path.join(ROOT, 'rules', 'deferrals.md'))), 'rules/deferrals.md');
});

test('Templates_HaveTheCiWaitLimitLine (AC2)', () => {
  const files = ['tasks/lessons.md', 'tasks/notes.md', 'tasks-solo/notes.md'];
  assert.deepStrictEqual(files.filter((f) => !/^- CI wait limit:/m.test(read(path.join(ROOT, 'templates', f)))), []);
});

// Following CI is not all a run can still owe: a repair, or a story added to make one, would be walked past.
const STILL_OWED = {
  'Resume mode': {
    checks: { 'owed repairs before the wait': has(/then owed repairs \(d3\), then go to Following CI/i) },
    good: 'Read the questions, then owed repairs (**d3**), then go to **Following CI**.',
    plants: { 'owed repairs before the wait': ['then owed repairs (**d3**), then', 'then'] },
  },
  'Resume a Feature': {
    checks: {
      'on a resume before the wait': has(/On a resume[^.]*then run resume again/i),
      'a story next hands out is built first': has(/build any story next hands out[^.]*The Feature's PR/i),
    },
    good: 'Run **Red tests**, "On a resume", then run `resume` again: build any story `next` hands out, then **The Feature\'s PR**.',
    plants: {
      'on a resume before the wait': ['"On a resume", ', ''],
      'a story next hands out is built first': ['build any story `next` hands out', 'skip any story'],
    },
  },
  'Following CI': {
    checks: { 'finished only with nothing owed': has(/finishing also needs red-tests\.js open [^.]*to exit 0 and, in a Feature, feature-state\.js next [^.]*to print done/i) },
    good: 'Finishing also needs `red-tests.js open` (same scope) to exit 0 and, in a Feature, `feature-state.js next` to print `done`.',
    plants: { 'finished only with nothing owed': ['to print `done`', 'to print anything'] },
  },
  'The Feature\'s PR': {
    checks: {
      'an open PR is pushed to, not made again': has(/no gh pr create: push to the open PR and update its body/i),
      'the panel and Prove it run first': has(/added story[^.]*the panel and Prove it run for it before that push/i),
    },
    good: 'After an added story (the panel and Prove it run for it before that push) there is no `gh pr create`: push to the open PR and update its body.',
    plants: {
      'an open PR is pushed to, not made again': ['push to the open PR and update its body', 'open a second PR'],
      'the panel and Prove it run first': ['before that push', 'after that push'],
    },
  },
};

test('Skill_FollowingCiDoesNotWalkPastOwedWork (AC3)', () => {
  for (const { checks, good, plants } of Object.values(STILL_OWED)) rejectsPlants(checks, good, plants);
  const unsaid = Object.entries(STILL_OWED)
    .flatMap(([title, { checks }]) => missing(checks, section(BODY, title)).map((k) => `${title}: ${k}`));
  assert.deepStrictEqual(unsaid, [], 'SKILL.md');
});

// Second look of the panel (architecture N1): a resume with the PR open must not push a story that the panel
// and Prove it have not seen.
const PHASE_CHECKS = {
  'a built story goes through the PR step': has(/build any story next hands out \(Run the stories\), then The Feature panel, Prove it and The Feature's PR/i),
  'reviewing goes to the panel': has(/when next prints done[^.]*saved phase: reviewing → The Feature panel/i),
  'testing goes to Prove it': has(/testing → Prove it, each on through The Feature's PR/i),
  'an unpushed added story goes to the PR step': has(/with shipping: when a committed added= story is not in the PR's head yet[^.]*, The Feature's PR from step 1/i),
  'else Following CI': has(/from step 1; else Following CI\./i),
  'a closed or merged PR with work ahead is asked about': has(/PR that was closed or merged.*takes no push: when a story, a panel, Prove it or a push is still ahead, or it was closed without merging, ask/i),
  'a merged PR with nothing left goes on': has(/a merged one with nothing left to push goes to Following CI/i),
};
const PHASE = 'Build any story `next` hands out (**Run the stories**), then **The Feature panel**, **Prove it** and **The Feature\'s PR**. '
  + 'When `next` prints `done`, go by the saved `phase`: `reviewing` → **The Feature panel**, `testing` → **Prove it**, each on through **The Feature\'s PR**. '
  + 'With `shipping`: when a committed `added=` story is not in the PR\'s head yet, **The Feature\'s PR** from step 1; else **Following CI**. '
  + 'A PR that was closed or merged meanwhile takes no push: when a story, a panel, Prove it or a push is still ahead, or it was closed without merging, ask; a merged one with nothing left to push goes to **Following CI**.';

test('Skill_ResumeWithAnOpenPrGoesByTheSavedPhase (AC3)', () => {
  rejectsPlants(PHASE_CHECKS, PHASE, {
    'a built story goes through the PR step': ['and **The Feature\'s PR**. When', 'and then **Following CI**. When'],
    'reviewing goes to the panel': ['`reviewing` → **The Feature panel**', '`reviewing` → **Following CI**'],
    'testing goes to Prove it': ['`testing` → **Prove it**', '`testing` → **Following CI**'],
    'an unpushed added story goes to the PR step': ['is not in the PR\'s head yet', 'is committed'],
    'else Following CI': ['else **Following CI**', 'and then **Following CI**'],
    'a closed or merged PR with work ahead is asked about': ['closed without merging, ask', 'closed without merging, go on'],
    'a merged PR with nothing left goes on': ['nothing left to push goes to', 'nothing left to push is asked, not'],
  });
  const para = section(BODY, 'Resume a Feature').split(/\n\s*\n/).find((p) => p.startsWith('`resume` also prints')) || '';
  assert.deepStrictEqual(missing(PHASE_CHECKS, para), [], 'SKILL.md, "Resume a Feature", the owed list');
});

const FINISH_CHECKS = {
  'finished only after the panel and Prove it': has(/to print done, the saved phase to be shipping and every committed added= story to be in the PR's head/i),
  'the PR head is the work folder\'s': has(/needs the PR's head to be the work folder's HEAD[^.]*otherwise push, or fast-forward as in Waiting, and wait again/i),
  'no push before the panel': has(/with reviewing or testing nothing is pushed/i),
};
const FINISH = [
  'Finishing also needs `next` to print `done`, the saved `phase` to be `shipping` and every committed `added=` story to be in the PR\'s head.',
  'It needs the PR\'s head to be the work folder\'s HEAD too: otherwise push, or fast-forward as in **Waiting**, and wait again.',
  'With `reviewing` or `testing` nothing is pushed.',
].join('\n');

test('Skill_FinishingAndEveryPushWaitForTheirPhase (AC3)', () => {
  rejectsPlants(FINISH_CHECKS, FINISH, {
    'finished only after the panel and Prove it': ['to be `shipping`', 'to be anything'],
    'the PR head is the work folder\'s': ['push, or fast-forward as in **Waiting**,', 'push'],
    'no push before the panel': ['nothing is pushed', 'the story is pushed'],
  });
  assert.deepStrictEqual(missing(FINISH_CHECKS, section(BODY, 'Following CI')), [], 'SKILL.md, "Following CI"');
});

const WAITING_FIRST = { 'logged before each later push': has(/before every later push, the run logs event=ci-waiting/i) };

test('Skill_CiWaitingIsLoggedBeforeEachLaterPush (AC3)', () => {
  rejectsPlants(WAITING_FIRST, 'After the PR opens, and before every later push, the run logs `event=ci-waiting`.', {
    'logged before each later push': ['before every later push', 'after every new push'],
  });
  assert.deepStrictEqual(missing(WAITING_FIRST, section(BODY, 'Following CI')), [], 'SKILL.md, "Following CI"');
});

test('Architecture_AResumeNamesThePanelAndProveIt (AC3)', () => {
  const ok = (t) => /With the PR open[^|]*then the panel, Prove it and the PR step still ahead[^|]*then CI is followed again/i.test(flat(t));
  assert.ok(ok('With the PR open and CI still owing, owed work, then the panel, Prove it and the PR step still ahead, then CI is followed again'));
  assert.ok(!ok('With the PR open and CI still owing, owed work is done first, then CI is followed again'), 'planted text must be rejected');
  const row = read(path.join(ROOT, 'ARCHITECTURE.md')).split('\n').find((l) => l.startsWith('| Terminal closed')) || '';
  assert.ok(row, 'companion: the row was found');
  assert.ok(ok(row), 'ARCHITECTURE.md, "Terminal closed"');
});

const MOVED_CHECKS = {
  'a moved head is fast-forwarded': has(/head that moves during the wait ends the command at once[^.]*it moved during the wait[^.]*fetched, fast-forwarded and waited for again/i),
  'asked only when that cannot be': has(/asked only when a fast-forward is not possible/i),
  'every other error is asked': has(/every other error of the command is asked/i),
};
test('Skill_AMovedHeadIsFastForwardedAndOtherErrorsAreAsked (AC3)', () => {
  rejectsPlants(MOVED_CHECKS, 'A head that moves during the wait ends the command at once, saying `it moved during the wait`: it is fetched, fast-forwarded and waited for again, and asked only when a fast-forward is not possible. Every other error of the command is asked.', {
    'a moved head is fast-forwarded': ['fetched, fast-forwarded and waited for again', 'asked about'],
    'asked only when that cannot be': ['asked only when a fast-forward is not possible', 'asked every time'],
    'every other error is asked': ['is asked.', 'is retried.'],
  });
  assert.deepStrictEqual(missing(MOVED_CHECKS, section(BODY, 'Following CI')), [], 'SKILL.md, "Following CI"');
});

// Third look of the panel: a commit someone else pushed, and a PR head this computer does not have yet.
const FOREIGN_CHECKS = {
  'a fast-forward is logged before it': has(/fast-forward only \(that is a new push: before the fast-forward, log ci-waiting for every ci-owed: suite, on a resume too/i),
  'only a resume that changes nothing is silent': has(/a resume that neither pushes nor fast-forwards logs nothing/i),
  'the branch is fetched before the head is checked': has(/fetch the branch first[^;]*fetch origin <branch>/i),
  'another exit is an error': has(/any other exit is an error to ask about, never a no/i),
};
const FOREIGN = 'A resume that neither pushes nor fast-forwards logs nothing. Fetch and fast-forward only (that is a new push: before the fast-forward, log `ci-waiting` for every `ci-owed:` suite, on a resume too). '
  + 'Fetch the branch first (`git fetch origin <branch>`). Exit 1 is a no; any other exit is an error to ask about, never a no.';

test('Skill_AForeignCommitIsOwedAndAnUnknownHeadIsFetched (AC3)', () => {
  rejectsPlants(FOREIGN_CHECKS, FOREIGN, {
    'a fast-forward is logged before it': ['before the fast-forward', 'some time after the wait'],
    'only a resume that changes nothing is silent': ['neither pushes nor fast-forwards', 'pushes nothing'],
    'the branch is fetched before the head is checked': ['Fetch the branch first', 'Use the head as it is'],
    'another exit is an error': ['is an error to ask about, never a no', 'is a no'],
  });
  assert.deepStrictEqual(missing(FOREIGN_CHECKS, section(BODY, 'Following CI')), [], 'SKILL.md, "Following CI"');
});

// The closed-or-merged rule is written once, in "Resume a Feature"; the other ways to a push point at it.
const CLOSED_PR = {
  'Resume mode': {
    checks: { 'a standalone resume goes by the same rule': has(/PR closed or merged meanwhile goes by the rule in Resume a Feature/i) },
    good: 'A PR closed or merged meanwhile goes by the rule in **Resume a Feature**.',
    plants: { 'a standalone resume goes by the same rule': ['goes by the rule in **Resume a Feature**', 'is pushed to'] },
  },
  'Following CI': {
    checks: { 'a CI fix is checked before its push': has(/before that push, a PR closed or merged meanwhile goes by the rule in Resume a Feature/i) },
    good: 'Before that push, a PR closed or merged meanwhile goes by the rule in **Resume a Feature**.',
    plants: { 'a CI fix is checked before its push': ['Before that push', 'After that push'] },
  },
};

test('Skill_AClosedOrMergedPrHasOneRuleForEveryRun (AC3)', () => {
  for (const { checks, good, plants } of Object.values(CLOSED_PR)) rejectsPlants(checks, good, plants);
  const unsaid = Object.entries(CLOSED_PR)
    .flatMap(([title, { checks }]) => missing(checks, section(BODY, title)).map((k) => `${title}: ${k}`));
  assert.deepStrictEqual(unsaid, [], 'SKILL.md');
});

const AZURE_ASKS = (t) => {
  const f = flat(t);
  return /on Azure Repos[^.]*az repos pr update[^.]*asks[^.]*an allow rule for it would also allow completing \(merging\) a PR/i.test(f)
    && !/az repos pr update[^.]*(add|propose)s? an allow rule/i.test(f);
};
test('Docs_TheAzurePrEditAsks_AndWhy (AC3)', () => {
  const good = 'On Azure Repos the edit, `az repos pr update`, asks each time: an allow rule for it would also allow completing (merging) a PR.';
  assert.ok(AZURE_ASKS(good));
  assert.ok(!AZURE_ASKS(good.replace('asks each time', 'is let through')), 'planted text must be rejected');
  assert.ok(!AZURE_ASKS(good.replace('completing (merging)', 'reading')), 'planted: no reason');
  assert.ok(AZURE_ASKS(section(BODY, 'Before the first story')), 'SKILL.md, "Before the first story"');
  const row = read(path.join(ROOT, 'ARCHITECTURE.md')).split('\n').find((l) => l.startsWith('| Allowed commands')) || '';
  assert.ok(row && AZURE_ASKS(row), 'ARCHITECTURE.md, "Allowed commands"');
});
