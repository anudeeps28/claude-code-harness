'use strict';
// Doc-consistency probe for story #6jG5GQg448pJxmJ2, "the added story is built and gets its own pull request".
// Nothing parses this prose, so a lost sentence does not throw; this probe pins it. Each check is tried on
// planted text saying the opposite (must be rejected) and on the real file (the enforcement). It reads only
// /implement's own SKILL.md.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SKILL = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const BODY = SKILL.slice(SKILL.indexOf('## Before you start'));
const flat = (s) => String(s).replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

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
const has = (re) => (text) => re.test(text);

// A part of the text: its heading up to the next heading of the same or a higher level.
function part(title) {
  const head = BODY.match(new RegExp(`^(#{2,3}) ${title}.*$`, 'm'));
  if (!head) return '';
  const rest = BODY.slice(head.index + head[0].length);
  const next = rest.search(new RegExp(`^#{1,${head[1].length}} `, 'm'));
  return next === -1 ? rest : rest.slice(0, next);
}

// ── the ship step ────────────────────────────────────────────────────

const SHIP = {
  'which pull request is asked before the push': (t) => {
    const asked = t.indexOf('pr-target.js');
    const push = t.search(/push -u origin "<feature-branch>"/);
    return asked !== -1 && push !== -1 && asked < push;
  },
  'push goes to the open one': has(/`push #<n>`[^.]*\bopen\b|\bopen\b[^.]*`push #<n>`/i),
  'new opens another': has(/`new`[^.]*(gh pr create|opens? (a new|another)|a new (PR|pull request))|(gh pr create|opens? (a new (PR|pull request)|another))[^.]*`new`/i),
  'ask pushes nothing': has(/`ask:[^`]*`[^.]*(nothing is pushed|push(es)? nothing|no push)/i),
  'the log does not decide': (t) => !/With an `event=pr-opened` line already in `progress\.log`[^)]*\)[^.]*there is no `gh pr create`/.test(t),
  'the full review and Prove it run on what is new': has(/(full review|Feature panel)[^.]*Prove it[^.]*\brun\b[^.]*\bon what is new\b/i),
  'the body lists only the new stories and names the earlier PRs': has(/lists? only (their|its|the new) stories[^.]*names? the earlier PRs?/i),
  'the earlier body is kept': has(/\bkept as `pr-body-<PR#>\.md`/i),
  'the new number is logged': has(/`event=pr-opened`[^.]*new number|new number[^.]*`event=pr-opened`/i),
  'a closed Feature item stays closed and the run says so': has(/Feature('s)? item[^.]*\bclosed\b[^.]*stays closed[^.]*(the run|it) says so/i),
};

const SHIP_GOOD = [
  'For a later PR the full review and Prove it run again on what is new.',
  'The earlier body is kept as `pr-body-<PR#>.md` first.',
  'The new body lists only its stories and names the earlier PRs.',
  'Ask which PR takes the push with `pr-target.js --feature <fid>`.',
  'On `push #<n>` that PR is open and takes the push.',
  'On `new`, `gh pr create` opens another.',
  'On `ask: <why>` nothing is pushed and the person is asked.',
  '`git push -u origin "<feature-branch>"`.',
  'Print `event=pr-opened` with the new number.',
  'A Feature item that was closed stays closed, and the run says so.',
].join(' ');

test('the ship step of a later pull request (AC1 AC4 AC6 AC7)', () => {
  rejectsPlants(SHIP, SHIP_GOOD, {
    'which pull request is asked before the push': ['pr-target.js --feature', 'progress.js --feature'],
    'push goes to the open one': ['that PR is open and takes the push', 'a second PR is made'],
    'new opens another': ['`gh pr create` opens another', 'the open one is edited'],
    'ask pushes nothing': ['nothing is pushed and the person is asked', 'the push goes out anyway'],
    'the log does not decide': ['A Feature item', 'With an `event=pr-opened` line already in `progress.log` (a repair), there is no `gh pr create`. A Feature item'],
    'the full review and Prove it run on what is new': ['run again on what is new', 'are not run again'],
    'the body lists only the new stories and names the earlier PRs': ['lists only its stories', 'lists all the stories'],
    'the earlier body is kept': ['is kept as `pr-body-<PR#>.md`', 'is overwritten'],
    'the new number is logged': ['with the new number', 'with the old one'],
    'a closed Feature item stays closed and the run says so': ['stays closed, and the run says so', 'is opened again'],
  });
  assert.deepStrictEqual(missing(SHIP, part("The Feature's PR")), []);
});

// ── before and after each push ───────────────────────────────────────

const AGAIN = {
  'a push to the open PR logs it again when no counting line names it': has(/`push #<n>`[^]*`event=pr-opened` with `PR #<n>`[^.]*when no `event=pr-opened` line that counts names #<n>/),
  'it is not left out on a push to the open PR': (t) => !/without printing `event=pr-opened` again/.test(t),
  'the earlier body is copied only once': has(/copied[^.]*`pr-body-<PR#>\.md`[^.]*only when that file does not exist/i),
  'with code platform none the answer pushes': has(/code platform `none`[^]*yes pushes[^.]*opens the PR/i),
};

const AGAIN_GOOD = [
  'On `push #<n>` push, then print `event=pr-opened` with `PR #<n>` when no `event=pr-opened` line that counts names #<n>.',
  'The body is copied to `pr-body-<PR#>.md`, only when that file does not exist.',
  'With code platform `none` the script always answers ask; the person\'s yes pushes and opens the PR.',
].join(' ');

test('the steps around a push (AC1 AC7 AC8)', () => {
  rejectsPlants(AGAIN, AGAIN_GOOD, {
    'a push to the open PR logs it again when no counting line names it': ['line that counts names', 'line at all names'],
    'it is not left out on a push to the open PR': ['On `push', 'Go on without printing `event=pr-opened` again. On `push'],
    'the earlier body is copied only once': ['only when that file does not exist', 'every time'],
    'with code platform none the answer pushes': ['yes pushes', 'yes changes nothing'],
  });
  assert.deepStrictEqual(missing(AGAIN, part("The Feature's PR")), []);
});

const OTHER_PUSHES = {
  'CI fixes ask for the PR state first': has(/before every push[^.]*pr-target\.js[^.]*gh pr view[^.]*state/i),
  'CI pushes log the PR again': has(/after it[^.]*`event=pr-opened`[^.]*line that counts/i),
};

test('the pushes of Following CI ask first', () => {
  rejectsPlants(OTHER_PUSHES, 'Before every push ask which PR takes it (`pr-target.js`, or `gh pr view <PR#> --json state`). After it, print `event=pr-opened` when no line that counts names it.', {
    'CI fixes ask for the PR state first': ['Before every push', 'After the last push'],
    'CI pushes log the PR again': ['`event=pr-opened`', 'nothing'],
  });
  assert.deepStrictEqual(missing(OTHER_PUSHES, part('Following CI')), []);
});

const REWORK = { 'a rework asks for the PR state first': has(/before the push[^.]*gh pr view <PR#> --json state[^]*?not open[^.]*nothing is pushed/i) };

test('a rework asks before it pushes', () => {
  rejectsPlants(REWORK, 'Before the push, ask `gh pr view <PR#> --json state`; when it is not open, nothing is pushed.', {
    'a rework asks for the PR state first': ['nothing is pushed', 'push anyway'],
  });
  assert.deepStrictEqual(missing(REWORK, part('Rework mode')), []);
});

// ── the resume ───────────────────────────────────────────────────────

const RESUME = {
  'merged rows are marked': has(/get-merged-pr\.sh|Mark what is merged/),
  'what is left or added goes out in a new PR': has(/merged[^.]*stories[^.]*(still to be built|added or left|left over)[^.]*new PR/i),
  'merged rows are marked before the state is resumed': (t) => {
    const mark = t.search(/Mark what is merged/);
    const resume = t.search(/feature-state\.js" resume --feature/);
    return mark !== -1 && resume !== -1 && mark < resume;
  },
  'a PR that was never logged is opened or logged': has(/with no `event=pr-opened` line that counts[^.]*The Feature's PR from step 1/),
  'only skipped stories after a merge finish the run': has(/every (row|story)[^.]*`merged=`[^.]*skipped[^]*?`event=run-finished`[^.]*nothing (was|is) pushed/i),
  'an open ci-owed line is not nothing new': has(/Nothing new after a merge\.[^.]*`resume` prints no `ci-owed:` line/i),
  'a skipped story is named only when there is one': has(/naming (a|the|each) skipped stor(y|ies) (only )?when there is one/i),
  'a merged PR is not a reason to ask': (t) => !/closed or merged meanwhile[^.]*takes no push: when a story[^.]*still ahead/i.test(t),
};

const RESUME_GOOD = [
  'First Mark what is merged.',
  'Then `node "<skill-dir>/bin/feature-state.js" resume --feature <fid>`.',
  'With `shipping`: with no `event=pr-opened` line that counts, The Feature\'s PR from step 1.',
  'Nothing new after a merge. When every row has `merged=` or is skipped and `resume` prints no `ci-owed:` line, print `event=run-finished` and say nothing was pushed, naming a skipped story when there is one.',
  'When the Feature\'s PR is merged and stories are still to be built, they go out in a new PR.',
  'A PR closed without a merge takes no push: ask.',
].join(' ');

test('a resume of a merged Feature with stories left (AC5)', () => {
  rejectsPlants(RESUME, RESUME_GOOD, {
    'merged rows are marked': ['Mark what is merged', 'Read the state'],
    'merged rows are marked before the state is resumed': ['First Mark what is merged.', 'First `feature-state.js" resume --feature`, then Mark what is merged.'],
    'a PR that was never logged is opened or logged': ["The Feature's PR from step 1", 'Following CI'],
    'only skipped stories after a merge finish the run': ['print `event=run-finished`', 'ask the person'],
    'what is left or added goes out in a new PR': ['they go out in a new PR', 'the person is asked'],
    'an open ci-owed line is not nothing new': ['and `resume` prints no `ci-owed:` line', 'whatever CI still owes'],
    'a skipped story is named only when there is one': ['naming a skipped story when there is one', 'naming the story that was skipped'],
    'a merged PR is not a reason to ask': ['A PR closed without a merge takes no push: ask.', 'A PR closed or merged meanwhile takes no push: when a story is still ahead, ask.'],
  });
  assert.deepStrictEqual(missing(RESUME, part('Resume a Feature')), []);
});
