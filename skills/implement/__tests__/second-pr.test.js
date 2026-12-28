'use strict';
// Story #6jG5GQg448pJxmJ2: a story added or left over after a Feature's pull request was merged is built and
// gets a second pull request from the same branch. Real scripts on a real repository with a bare origin; the
// stand-ins are `gh` (with the code platform scripts that ask it) and the tracker adapter.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { BRANCH, git, advanceMain } = require('./origin-repo.js');
const { HAS_BASH, shipped } = require('./second-pr-repo.js');
const { node } = require('./wanted-repo.js');
const { endings } = require('../bin/build-over.js');

const skip = !HAS_BASH;
const REF = `refs/heads/${BRANCH}`;

// Every update of the branch origin took was a new branch, or one that holds what was there before.
function assertNoneForced(h) {
  const updates = h.pushes().filter(([, , ref]) => ref === REF);
  assert.ok(updates.length >= 2, `origin took the branch at least twice: ${JSON.stringify(updates)}`);
  for (const [from, to] of updates) {
    if (/^0+$/.test(from) || /^0+$/.test(to)) continue;
    const r = spawnSync('git', ['--git-dir', h.bare, 'merge-base', '--is-ancestor', from, to]);
    assert.equal(r.status, 0, `the push ${from} -> ${to} was forced`);
  }
}

test('add, approve, build, second pull request (AC1)', { skip }, (t) => {
  const h = shipped(t);
  h.merge();
  const sid = h.addApproved();
  h.build(sid);
  h.ship([sid]);

  const prs = h.gh.prs();
  assert.deepStrictEqual(prs.map((p) => [p.number, p.state, p.head]), [[1, 'merged', BRANCH], [2, 'open', BRANCH]]);
  git(h.home, 'fetch', '-q', 'origin');
  assert.equal(git(h.home, 'rev-parse', `origin/${BRANCH}`), prs[1].headSha, 'the second pull request holds the branch');
  assert.deepStrictEqual(h.storiesIn(`origin/main..origin/${BRANCH}`), [`#${sid}`], 'one commit, with its Story: line');
  assertNoneForced(h);
});

test('the second one shows only the new work (AC3)', { skip }, async (t) => {
  for (const squash of [false, true]) {
    for (const deleteBranch of [false, true]) {
      await t.test(`${squash ? 'a squash' : 'a merge commit'}, the branch ${deleteBranch ? 'deleted' : 'kept'} on origin`, (st) => {
        const h = shipped(st);
        h.merge({ squash, deleteBranch });
        // Main has moved since the merge.
        advanceMain(h, { 'other.txt': 'someone else\n' });
        const sid = h.addApproved();
        h.build(sid);
        h.ship([sid]);

        git(h.home, 'fetch', '-q', 'origin');
        const changed = git(h.home, 'diff', '--name-only', `origin/main...origin/${BRANCH}`);
        assert.equal(changed, `story-${sid}.txt`, 'its diff holds the added story and nothing of the first');
        assert.deepStrictEqual(h.gh.prs().map((p) => p.state), ['merged', 'open']);
        assertNoneForced(h);
      });
    }
  }
});

test('which pull request takes the push (AC4)', { skip }, async (t) => {
  const pr = (number, state) => ({
    number, state, headSha: 'a'.repeat(40), base: 'main', createdAt: `2026-12-0${number - 6}T12:00:00Z`,
    mergedAt: state === 'merged' ? `2026-12-0${number - 6}T13:00:00Z` : null, head: BRANCH,
  });
  // Stories 101-105 are on PR #7; 106 is committed and on none. The log says the same in every case.
  const setup = (st, { ahead = true } = {}) => {
    const h = shipped(st);
    for (const id of ['101', '102', '103', '104', '105']) h.cli('set', '--story', id, 'merged=7');
    if (ahead) {
      h.write('feature-state.md', `${h.read('feature-state.md')}story 106: status=committed title=More blockers= attempts=0\n`);
    }
    h.write('progress.log', '[harness] ts=2026-12-01T12:00:00Z feature=1 event=pr-opened phase=shipping detail="PR #7"\n');
    return h;
  };
  const says = (h) => {
    const before = h.gh.calls().length;
    const r = h.target();
    const asked = h.gh.calls().slice(before);
    assert.ok(asked.some((c) => c.startsWith(`pr list --head ${BRANCH} `)), `the platform was asked for the branch: ${JSON.stringify(asked)}; it printed: ${r.out}`);
    return r;
  };
  const cases = [
    ['the last one is open', [pr(7, 'open')], 'push #7'],
    ['the last one is merged and a story is ahead', [pr(7, 'merged')], 'new'],
    ['the last one was closed without a merge', [pr(7, 'closed')], 'ask: closed #7'],
    ['there is none yet', [], 'new'],
    ['a newer merged one after a closed one', [pr(8, 'merged'), pr(7, 'closed')], 'new'],
    ['a newer closed one after a merged one', [pr(9, 'closed'), pr(7, 'merged')], 'ask: closed #9'],
    ['a newer open one after a merged one', [pr(9, 'open'), pr(7, 'merged')], 'push #9'],
  ];
  for (const [name, list, answer] of cases) {
    await t.test(name, (st) => {
      const h = setup(st);
      h.gh.save(list);
      const r = says(h);
      assert.equal(r.out.trim(), answer);
      if (!answer.startsWith('ask')) assert.equal(r.code, 0, r.out);
    });
  }
  await t.test('the platform cannot be asked', (st) => {
    const h = setup(st);
    h.gh.fail('HTTP 502 Bad Gateway');
    assert.match(says(h).out.trim(), /^ask: .*HTTP 502/);
  });
  await t.test('the last one is merged and no story is ahead', (st) => {
    const h = setup(st, { ahead: false });
    h.gh.save([pr(7, 'merged')]);
    assert.match(says(h).out.trim(), /^ask: /, 'neither a push nor a new pull request');
  });
});

test('stories left over go out in a second one (AC5)', { skip }, (t) => {
  const h = shipped(t, { first: ['101', '102', '103'] });
  h.merge();

  // `/implement --resume 1`: what is merged is marked, and only what is left is handed out.
  h.cli('claim', '--session', 's-resume');
  h.markMerged();
  const resumed = h.cli('resume', '--feature-worktree', h.wt).out;
  assert.deepStrictEqual(resumed.split('\n').filter((l) => l.includes('merged in PR')),
    ['101', '102', '103'].map((id) => `skip ${id}: merged in PR #1`));
  h.catchUp();
  const built = [];
  for (let next = h.cli('next').out.trim(); next.startsWith('story '); next = h.cli('next').out.trim()) {
    const sid = next.split(' ')[1];
    assert.ok(!built.includes(sid), `story ${sid} is handed out twice`);
    built.push(sid);
    h.build(sid);
  }
  assert.deepStrictEqual(built, ['104', '105']);
  h.ship(built);

  git(h.home, 'fetch', '-q', 'origin');
  const prs = h.gh.prs();
  assert.deepStrictEqual(prs.map((p) => p.state), ['merged', 'open']);
  assert.deepStrictEqual(h.storiesIn(`origin/main..${prs[1].headSha}`), ['#104', '#105'], 'the second pull request');
  assert.deepStrictEqual(h.storiesIn(`${h.start}..origin/${BRANCH}`), ['#101', '#102', '#103', '#104', '#105'], 'no story was built again');
});

// The cases the worker keeps too (worker/__tests__/added-after-merge.test.ts): the same rows and log, the same answer.
const OVER_CASES = [
  ['an added story that was skipped cancels nothing', [['901', 'committed', '7'], ['902', 'skipped']],
    ['pr-opened PR #7', 'run-finished x', 'story-added:902 x'], ['pr-opened', 'run-finished']],
  ['a skipped added story beside one still to build', [['901', 'committed', '7'], ['902', 'skipped'], ['903', 'pending']],
    ['pr-opened PR #7', 'story-added:903 x', 'story-added:902 x'], []],
  ['a PR written without the # is read, so an earlier one is known', [['901', 'committed', '97'], ['902', 'pending']],
    ['pr-opened PR 97', 'run-finished x'], []],
  ['a later one written without the # ends it', [['901', 'committed', '97'], ['902', 'pending']],
    ['pr-opened PR 97', 'pr-opened PR 98'], ['pr-opened']],
];

test('the rule for "this build is over" (C3 C4)', async (t) => {
  for (const [name, rows, log, left] of OVER_CASES) {
    await t.test(name, () => {
      const stories = rows.map(([id, status, merged]) => ({ id, status, ...(merged ? { merged } : {}) }));
      const lines = log.map((entry) => {
        const [head, ...detail] = entry.split(' ');
        const [event, story = '-'] = head.split(':');
        return `[harness] ts=2026-12-01T12:00:00Z feature=1 story=${story} event=${event} phase=shipping detail="${detail.join(' ')}"`;
      });
      assert.deepStrictEqual(endings(lines.join('\n'), stories), left);
    });
  }
});

test('a global install finds the code platform scripts beside the skill', { skip }, (t) => {
  const h = shipped(t);
  // The skill and the platform scripts are installed in the person's own folder; the project has none.
  const global = path.join(h.root, 'global', '.claude');
  const bin = path.join(global, 'skills', 'implement', 'bin');
  fs.cpSync(path.join(__dirname, '..', 'bin'), bin, { recursive: true });
  fs.cpSync(h.gh.active, path.join(global, 'code-platform', 'active'), { recursive: true });
  fs.rmSync(path.join(h.home, '.claude', 'code-platform'), { recursive: true });
  const r = node(path.join(bin, 'pr-target.js'), '--feature', '1', '--root', h.home);
  assert.equal(r.out.trim(), 'push #1');
});
