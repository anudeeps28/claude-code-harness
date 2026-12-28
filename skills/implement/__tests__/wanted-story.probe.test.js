// Doc-consistency probe for story #6jG5GQXGgM2jvqH2, "a story you add joins the Feature's plan". Nothing
// parses this prose, so a lost sentence does not throw; this probe pins it. Each check is tried on planted
// text saying the opposite (must be rejected) and on the real file (the enforcement).
//
// It reads /implement's own SKILL.md and rules/. The planner's text is in
// agents/__tests__/agent-text-wanted-story.test.js.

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
const FRONTMATTER = SKILL.slice(0, SKILL.indexOf('## Interface'));

const missing = (checks, text) => Object.keys(checks).filter((k) => !checks[k].test(flat(text)));
function rejectsPlants(checks, good, plants) {
  assert.deepStrictEqual(missing(checks, good), [], 'the planted correct text must pass, or the plants prove nothing');
  assert.deepStrictEqual(Object.keys(plants).sort(), Object.keys(checks).sort(), 'every check needs a planted opposite');
  for (const [name, [from, to]] of Object.entries(plants)) {
    const bad = good.replace(from, to);
    assert.notStrictEqual(bad, good, `the plant for "${name}" must change the text`);
    assert.ok(missing(checks, bad).includes(name), `planted opposite of "${name}" must be rejected`);
  }
}

// A part of the text: its heading up to the next heading of the same or a higher level.
function part(title) {
  const head = BODY.match(new RegExp(`^(#{2,3}) ${title}.*$`, 'm'));
  if (!head) return '';
  const rest = BODY.slice(head.index + head[0].length);
  const next = rest.search(new RegExp(`^#{1,${head[1].length}} `, 'm'));
  return next === -1 ? rest : rest.slice(0, next);
}

const CHECKS = {
  'the flag, with the Feature id': /\/implement <fid> --add '<what you want>'/,
  'claimed first; a busy Feature is refused': /feature-state\.js"? claim[\s\S]*?\bbusy\b[^.]*pause it first/i,
  'a plan never approved is refused': /plan was never approved[^.]*refused/i,
  'the folder is made ready, then the base is brought in': /feature --carry-on[\s\S]*?\bcatch-up\b/i,
  'the words go unchanged into the item and the ticket': /words[^.]*\bunchanged\b[^.]*tracker item[^.]*ticket\.md/i,
  'the planner is given the words': /implement-planner-agent[^.]*`Added story:`/i,
  'added with the script': /add-story (?:(?!added-item|`).)*?--wanted/i,
  'a merged story is marked': /merged=<PR#>/,
  'the gate shows it like any plan gate': /plan gate[^.]*new sections[^.]*questions[^.]*interface changes/i,
  'nothing is built before the approval': /nothing is built before (it is approved|the approval)/i,
  'autonomous never approves it over something to ask': /--autonomous[^.]*(never|does not) approve[^.]*something to ask/i,
  'the person can take it back': /drop it[\s\S]{0,120}?drop-added --feature <fid> --story/i,
  'a resume finishes a half-done add': /draft[^.]*no row[^.]*carr(y|ies|ied) on/i,
  'one tracker item, found or made by the script': /added-item (?:(?!add-story|`).)*?--wanted/i,
  'a gate question names its story': /"story": "<id>"/,
  'the planner is called once per story': /implement-planner-agent[^.]*once (per|for each) story/i,
  'a paused build keeps its uncommitted work': /catch-up[\s\S]{0,40}?--keep-uncommitted/i,
};

const GOOD = [
  "`/implement <fid> --add '<what you want>'`.",
  'Run `feature-state.js claim` first. `busy` → stop and say: pause it first.',
  'A Feature whose plan was never approved is refused.',
  'Run `worktree.js feature --carry-on`, then `catch-up`.',
  "The person's words go unchanged into a new tracker item and into its `ticket.md`.",
  '`implement-planner-agent` gets an `Added story:` block with them.',
  '`feature-state.js add-story --feature <fid> --story <id> --wanted "$(cat <file>)"`.',
  'Each merged row gets `merged=<PR#>`.',
  'The plan gate shows the new sections, their questions and interface changes.',
  'Nothing is built before it is approved.',
  '`--autonomous` never approves one that has something to ask.',
  'On "drop it", run `feature-state.js drop-added --feature <fid> --story <id>`.',
  'A draft whose story has no row is carried on.',
  'Run `feature-state.js added-item --feature <fid> --wanted "$(cat <file>)"`: it finds the item or makes it.',
  'A gate question about an added story carries `"story": "<id>"`.',
  'For a wish too big for one story, `implement-planner-agent` is called once per story.',
  'With uncommitted work in the folder, run `catch-up --keep-uncommitted`.',
].join('\n');

const PLANTS = {
  'the flag, with the Feature id': ['<fid> --add', '--add'],
  'claimed first; a busy Feature is refused': ['stop and say: pause it first', 'carry on'],
  'a plan never approved is refused': ['is refused', 'is accepted'],
  'the folder is made ready, then the base is brought in': ['--carry-on', ''],
  'the words go unchanged into the item and the ticket': ['go unchanged', 'go, summed up,'],
  'the planner is given the words': ['`Added story:`', '`Pre-planning brief:`'],
  'added with the script': ['--story <id> --wanted', '--story <id> --repairs'],
  'a merged story is marked': ['merged=<PR#>', 'status=pending'],
  'the gate shows it like any plan gate': ['their questions and interface changes', 'their titles'],
  'nothing is built before the approval': ['Nothing is built before', 'It is built before'],
  'autonomous never approves it over something to ask': ['never approves', 'approves'],
  'the person can take it back': ['drop-added', 'stuck'],
  'a resume finishes a half-done add': ['is carried on', 'is deleted'],
  'one tracker item, found or made by the script': ['added-item', 'create-sub-issue.sh'],
  'a gate question names its story': ['"story": "<id>"', '"kind": "gate"'],
  'the planner is called once per story': ['once per story', 'once for all of them'],
  'a paused build keeps its uncommitted work': ['--keep-uncommitted', ''],
};

test('WantedStory_TheChecks_RejectTheOpposite (AC1-AC8)', () => {
  rejectsPlants(CHECKS, GOOD, PLANTS);
});

test('WantedStory_TheSkillSaysHowAStoryIsAdded (AC1, AC2, AC3, AC4, AC5, AC6, AC7, AC8)', () => {
  const own = part('A story the person adds');
  assert.ok(own, 'SKILL.md has a part "A story the person adds"');
  assert.deepStrictEqual(missing(CHECKS, own), []);
});

test('WantedStory_TheDescriptionNamesTheFlag (AC1)', () => {
  assert.match(FRONTMATTER, /^description:/m, 'companion: the frontmatter was read');
  assert.match(FRONTMATTER, /--add\b/);
});

test('WantedStory_TheAutonomousRuleCoversItsPlanGate (AC3)', () => {
  const says = (text) => /added stor(y|ies)[^.]*plan gate|plan gate[^.]*added stor(y|ies)/i.test(flat(text))
    && !/added stor(y|ies)[^.]*(no|without a) plan gate/i.test(flat(text));
  assert.ok(says('A story the person adds has a plan gate: an added story at its plan gate is approved like any other.'));
  assert.ok(!says('An added story is built without a plan gate.'));
  assert.ok(says(read(path.join(RULES, 'autonomous-mode.md'))), 'rules/autonomous-mode.md says it');
});

// ── review round 1 ───────────────────────────────────────────────────

const LATER = {
  'a folder made again is set up': /prints `created`[^.]*Worktree setup[^.]*restore commands/i,
  'a failed merged-PR lookup has a next step': /command fails[^.]*`none`[\s\S]{0,400}?questions\.js add/i,
  'the questions of a draft are saved for this Feature': /from-plan <files>\/added-<n>\.md --root "<home>" --feature <fid>/,
  'and checked for it': /questions\.js"? validate --root "<home>" --feature <fid>/,
};
const LATER_GOOD = [
  'When the first prints `created`, set it up from **Worktree setup**: copy the files, run the restore commands.',
  'When the command fails (code platform `none` always does), ask with `questions.js add`.',
  'node "<skill-dir>/bin/questions.js" from-plan <files>/added-<n>.md --root "<home>" --feature <fid>',
  'node "<skill-dir>/bin/questions.js" validate --root "<home>" --feature <fid>',
].join('\n');

test('WantedStory_TheNextStepsAreSaid (AC5)', () => {
  rejectsPlants(LATER, LATER_GOOD, {
    'a folder made again is set up': ['restore commands', 'nothing'],
    'a failed merged-PR lookup has a next step': ['with `questions.js add`', 'the person'],
    'the questions of a draft are saved for this Feature': ['.md --root "<home>" --feature <fid>', '.md'],
    'and checked for it': ['validate --root "<home>" --feature <fid>', 'validate'],
  });
  assert.deepStrictEqual(missing(LATER, part('A story the person adds')), []);
});

test('WantedStory_AResumeHandlesAWaitingPlanGateFirst (AC3, AC8)', () => {
  const says = (text) => /plan-gate lines below \(answer-first, approve, show-gate\), that comes first/.test(flat(text));
  assert.ok(says('When it prints one of the plan-gate lines below (answer-first, approve, show-gate), that comes first.'));
  assert.ok(!says('When it prints one of the plan-gate lines below (answer-first, approve, show-gate), do nothing else.'));
  const own = part('Resume a Feature');
  assert.ok(says(own));
  assert.ok(own.indexOf('that comes first') < own.indexOf('Do nothing else of the lines below'), 'said before the open-PR branch');
});

// ── review round 2 ───────────────────────────────────────────────────

const ROUND2 = {
  'kept-aside work is passed on and logged': /saved work[^.]*stays[^.]*tell the person[^.]*decisions log/i,
  'with how to see it and remove it': /git show <ref>[\s\S]{0,120}?git update-ref -d <ref>/,
  'and never removed by the run': /run never removes it/i,
  'a merge that cannot be told is asked': /no story commit is on[^.]*(squash|cannot be told)[^.]*ask/i,
};
const ROUND2_GOOD = [
  'When saved work `stays`, tell the person that line and put it in the decisions log.',
  'Give `git show <ref>` and `git update-ref -d <ref>`. The run never removes it.',
  'When no story commit is on the base branch, it cannot be told (a squash merge), so ask.',
].join('\n');

test('WantedStory_KeptWorkAndAnUnknownMergeGoToThePerson (AC5)', () => {
  rejectsPlants(ROUND2, ROUND2_GOOD, {
    'kept-aside work is passed on and logged': ['tell the person', 'ignore'],
    'with how to see it and remove it': ['git update-ref -d <ref>', 'nothing'],
    'and never removed by the run': ['never removes', 'removes'],
    'a merge that cannot be told is asked': ['so ask', 'so go on'],
  });
  const own = part('A story the person adds');
  assert.deepStrictEqual(missing(ROUND2, BODY), []);
  assert.doesNotMatch(flat(own), /nothing is merged, so go on/);
});

test('WantedStory_AWarnLineIsNotTheFirstLineOfAResume (AC3)', () => {
  const says = (text) => /any `warn:` lines come first and are not that line/.test(flat(text));
  assert.ok(says('The first line (any `warn:` lines come first and are not that line) decides.'));
  assert.ok(!says('The first line decides, a `warn:` line too.'));
  assert.ok(says(part('Resume a Feature')));
});

// ── review round 3 ───────────────────────────────────────────────────

const ROUND3 = {
  'a lookup that worked is not asked about': /lookup worked, its answer counts[^.]*nothing is asked/i,
  'kept work is said for every catch-up': /after any `catch-up`[^.]*saved work[^.]*stays/i,
};

test('WantedStory_AWorkedLookupAsksNothingAndEveryCatchUpPassesKeptWorkOn (AC5)', () => {
  rejectsPlants(ROUND3, 'When the lookup worked, its answer counts and nothing is asked. After any `catch-up`, when saved work `stays`, say so.', {
    'a lookup that worked is not asked about': ['nothing is asked', 'the person is asked'],
    'kept work is said for every catch-up': ['After any', 'After this'],
  });
  assert.deepStrictEqual(missing(ROUND3, BODY), []);
  assert.strictEqual(flat(BODY).split('git update-ref -d <ref>').length, 2, 'said once');
  const from = (start, end) => BODY.slice(BODY.indexOf(start), BODY.indexOf(end, BODY.indexOf(start) + start.length));
  for (const [name, text] of Object.entries({
    'the added story': part('A story the person adds'),
    'before the PR': from("### The Feature's PR", '#### A clash with the base branch'),
    'a clash': from('#### A clash with the base branch', '### The PR gate'),
  })) assert.ok(flat(text).includes('Saved work a catch-up kept'), `${name} points there`);
});
