// Doc-consistency probe for story #6jFMG2cWmqMpqv92, "a bigger repair becomes a story of the Feature".
// Nothing parses this prose, so a lost sentence does not throw; this probe pins it. Each check is tried on
// planted text saying the opposite (must be rejected) and on the real file (the enforcement).
//
// It reads /implement's own SKILL.md and rules/. The planner's text is in
// agents/__tests__/agent-text-added-story.test.js.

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
const RED = 'Red tests this run did not cause';

const ROUTE_CHECKS = {
  'the planner estimates from an Added story block': /implement-planner-agent[^.]*`Added story:`/i,
  '3 points or less is medium': /\b3 points or less is medium\b/i,
  'more is big': /\bmore than 3 points is big\b|\b3 points or less is medium\. More is big\b/i,
  'the draft is checked': /proof-check\.js[^.]{0,80}module-lines\.js/i,
  'an ask or split line is asked first': /`ask:`[^.]*`split:`[^.]*asked first/i,
  'its own tracker item and ticket': /tracker-helper[^.]*sub-item[\s\S]{0,200}?ticket\.md/i,
  'added with the script': /feature-state\.js"? add-story/i,
  'medium is built without stopping': /\bmedium\b[^.]*\badded and built without stopping\b/i,
  'built next through the whole story loop, with its own commit': /next story built[^.]*whole story loop[^.]*own commit/i,
  'a second added story is big': /\bbig\b[^.]*when a story was already added|a second added story is big/i,
  'a repair that turns out bigger is big': /\bbig\b[^.]*turned out bigger than estimated|turn(s|ed) out bigger than estimated is big/i,
  'what turning out bigger is': /turned out bigger than estimated[^.]*\bstuck\b[^.]*module its section does not list/i,
  'a standalone run has no Feature to add to': /\bbig\b[^.]*in a standalone run|a standalone run[^.]*is big/i,
  'a big one is asked': /A big one is asked[^.]*questions\.js"? add/i,
  'what the question says': /what is broken[^.]*\bproof\b[^.]*did not break it[^.]*\bestimate\b[^.]*\brecommendation\b/i,
  'the four choices': /one story here[^.]*two or more stories here[^.]*a new Feature[^.]*a new section[^.]*several Features/i,
  'stories here are accepted by the answer': /add-story --answered/i,
  'a new Feature or section is one item for the person to plan': /last two[^.]*one item is registered[^.]*evidence[\s\S]{0,250}?--item[\s\S]{0,250}?\/plan-features[^.]*PR names it/i,
  'a resume finishes a draft with no row': /draft with no row[^.]*\bcarr(y|ies) on/i,
  'under --no-ship a medium one is only reported': /`--no-ship`[^.]*medium one is only reported/i,
  'the task list is updated': /main session updates the live task list/i,
  'only a chosen option accepts stories': /--answered[^.]*only[^.]*`one-story` or `stories-here`/i,
  'an approval unlocks nothing': /`approve`[^.]*approves that text and nothing else/i,
  'both questions are asked, the big one first': /both apply[^.]*both are asked[^.]*big one first/i,
  'the question names the test in backticks': /question's text names the test in backticks/i,
  'a custom answer is asked again': /custom answer[^.]*\bask(ed)? once more with the options/i,
  'a resume sizes a new draft first': /## Story #new[^.]{0,20}apply step 1's size rule first[^.]*big one goes to A big one/i,
  'a test of an added row is not owed': /a row's `added=`[^.]*not yet committed[^.]*not owed[^.]*that story repairs it/i,
  'a stuck added story is reset': /\bstuck\b[\s\S]{0,120}?set --feature <fid> --story <id> status=pending attempts=0/i,
  'only the story that turns the test green owns it': /only the story that turns (it|the test) green[^.]*own[\s\S]{0,200}?earlier[^.]*base-branch failure[^.]*not counted/i,
  'a standalone run is the one with no planner draft': /A standalone run has no Feature to add to/,
  'a committed row is settled only when no other row for the test is left': /committed with its test still open and no other `added=` row for that test left to commit, `suite-runner` shows the test green and it is settled/i,
};

const GOOD = [
  '`implement-planner-agent` estimates it from an `Added story:` block.',
  '3 points or less is medium. More is big.',
  'The draft passes `proof-check.js` and `module-lines.js`.',
  'An `ask:` or `split:` line is asked first.',
  '`tracker-helper` creates a sub-item of the Feature, and its `ticket.md` is written.',
  '`feature-state.js add-story` makes it part of the run.',
  'A medium one is added and built without stopping.',
  'It is the next story built, through the whole story loop, with its own commit.',
  'A second added story is big.',
  'A repair that turned out bigger than estimated is big.',
  'It turned out bigger than estimated when it is stuck or needs a module its section does not list.',
  'In a standalone run it is big.',
  'A big one is asked with `questions.js add`.',
  'The question says what is broken, the proof that this Feature did not break it, the estimate and a recommendation.',
  'The choices are one story here, two or more stories here, a new Feature, or a new section with several Features.',
  'For stories here, `add-story --answered <id>` accepts them.',
  'For the last two, one item is registered with the evidence, `settle --item <id>` links it, the person plans it with `/plan-features` and the PR names it.',
  'A draft with no row is found on resume, and the run carries on.',
  'Under `--no-ship` a medium one is only reported.',
  'The main session updates the live task list.',
  '`--answered` counts only a question answered `one-story` or `stories-here`.',
  'A draft\'s `approve` approves that text and nothing else.',
  'When both apply, both are asked, the big one first.',
  "The question's text names the test in backticks.",
  'A custom answer does not count: ask once more with the options.',
  "With `## Story #new`, apply step 1's size rule first, and a big one goes to A big one.",
  "A test named by a row's `added=` that is not yet committed is not owed: that story repairs it.",
  'A stuck one is reset with `feature-state.js set --feature <fid> --story <id> status=pending attempts=0`.',
  'Only the story that turns the test green takes it as its own. For an earlier one it stays a base-branch failure, not counted.',
  'A standalone run has no Feature to add to.',
  'A row committed with its test still open and no other `added=` row for that test left to commit, `suite-runner` shows the test green and it is settled.',
].join(' ');

test('Skill_MediumIsBuilt_BigIsAskedWithFourOptions (AC3)', () => {
  rejectsPlants(ROUTE_CHECKS, GOOD, {
    'the planner estimates from an Added story block': ['`Added story:` block', 'guess'],
    '3 points or less is medium': ['3 points or less is medium', '8 points or less is medium'],
    'more is big': ['More is big', 'More is medium too'],
    'the draft is checked': ['`proof-check.js` and `module-lines.js`', 'no check'],
    'an ask or split line is asked first': ['is asked first', 'is skipped'],
    'its own tracker item and ticket': ['creates a sub-item of the Feature', 'creates nothing'],
    'added with the script': ['feature-state.js add-story', 'a hand edit of the plan'],
    'medium is built without stopping': ['added and built without stopping', 'registered for later'],
    'built next through the whole story loop, with its own commit': ['through the whole story loop', 'with no review'],
    // the run adds a second story by itself
    'a second added story is big': ['A second added story is big', 'A second added story is added the same way'],
    'a repair that turns out bigger is big': ['estimated is big', 'estimated is carried on'],
    'what turning out bigger is': ['when it is stuck or', 'only when it'],
    'a standalone run has no Feature to add to': ['In a standalone run it is big', 'In a standalone run it is added'],
    // the run registers a big one and goes on
    'a big one is asked': ['A big one is asked with `questions.js add`', 'A big one is registered as an item and the run goes on'],
    'what the question says': ['the proof that this Feature did not break it, ', ''],
    'the four choices': ['two or more stories here, ', ''],
    'stories here are accepted by the answer': ['add-story --answered', 'add-story'],
    'a new Feature or section is one item for the person to plan': ['the person plans it with `/plan-features`', 'the run plans it itself'],
    'a resume finishes a draft with no row': ['carries on', 'starts over'],
    'under --no-ship a medium one is only reported': ['only reported', 'committed'],
    'the task list is updated': ['updates the live task list', 'leaves the task list'],
    'only a chosen option accepts stories': ['counts only a question', 'counts any question, such as one'],
    'an approval unlocks nothing': ['approves that text and nothing else', 'also adds a second story'],
    'both questions are asked, the big one first': ['the big one first', 'or only one'],
    'the question names the test in backticks': ['names the test in backticks', 'mentions the area'],
    'a custom answer is asked again': ['ask once more with the options', 'go on'],
    'a resume sizes a new draft first': ["apply step 1's size rule first", 'check the draft'],
    'a test of an added row is not owed': ['is not owed: that story repairs it', 'is repaired by size again'],
    'a stuck added story is reset': ['status=pending attempts=0', 'status=stuck'],
    'only the story that turns the test green owns it': ['Only the story that turns the test green', 'Every story'],
    'a standalone run is the one with no planner draft': ['A standalone run has', 'A standalone or `--rework` run has'],
    'a committed row is settled only when no other row for the test is left': [' and no other `added=` row for that test left to commit', ''],
  });
  assert.deepStrictEqual(missing(ROUTE_CHECKS, part(RED)), [], `SKILL.md, "${RED}"`);
});

const RULE_CHECKS = {
  'autonomous-mode.md': {
    'at most one added story without asking': /at most one[^.]*(added story|story)[^.]*without asking|added stor[^.]*at most one[^.]*without asking/i,
    'logged in the decisions log': /Added story #<id>: repairs <test>/,
  },
  'deferrals.md': {
    'a new Feature or section only by a person': /new Feature or (a new )?section[^.]*registered only (by|on) a person's answer/i,
  },
};

test('Rules_OneAddedStoryWithoutAsking_AndOnlyAPersonRegistersAFeature (AC3)', () => {
  rejectsPlants(RULE_CHECKS['autonomous-mode.md'], 'At most one added story is built without asking, logged as `Added story #<id>: repairs <test>`.', {
    'at most one added story without asking': ['At most one', 'Any number of'],
    'logged in the decisions log': ['Added story #<id>: repairs <test>', 'nothing'],
  });
  rejectsPlants(RULE_CHECKS['deferrals.md'], "A new Feature or section is registered only by a person's answer.", {
    'a new Feature or section only by a person': ["only by a person's answer", 'by the run'],
  });
  for (const [file, checks] of Object.entries(RULE_CHECKS)) {
    assert.deepStrictEqual(missing(checks, read(path.join(RULES, file))), [], `rules/${file}`);
  }
});

const PANEL_CHECKS = {
  'the whole panel again': /(added story|story added)[^.]*after the (review )?panel[^.]*\bwhole panel\b[^.]*\bagain\b|after the (review )?panel[^.]*(added story|story added)[^.]*\bwhole panel\b[^.]*\bagain\b/i,
  'and then Prove it': /whole panel[^.]*\bagain\b[^.]*\band then Prove it\b/i,
};

test('Skill_AddedStoryAfterThePanel_RunsThePanelAgain (AC5)', () => {
  const good = 'An added story built after the review panel has run sends the whole panel round again, and then Prove it.';
  rejectsPlants(PANEL_CHECKS, good, {
    'the whole panel again': ['the whole panel round again', 'only the reviewer who reported last round again'],
    'and then Prove it': [', and then Prove it', ''],
  });
  assert.ok(missing(PANEL_CHECKS, good.replace('again,', 'never,')).length, 'planted "never" must be rejected');
  assert.deepStrictEqual(missing(PANEL_CHECKS, `${part(RED)}\n${part('The Feature panel')}`), [], 'SKILL.md');
  // The panel's own two sentences about running once allow for the added story.
  assert.match(flat(part('The Feature panel')), /after every story is committed \(again after an added story\)/);
  assert.match(flat(BODY), /the full panel runs once, after every story is committed \(again after an added story\)/);
});
