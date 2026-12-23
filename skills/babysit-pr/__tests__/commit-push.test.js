'use strict';
// Checks that every commit and push /babysit-pr makes goes through /implement's scanning wrapper,
// by named file and one git command per call. A text test cannot prove the prose is followed; it
// checks the commands the skill gives and what it says to do when the wrapper does not simply succeed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SKILL = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');

// The command lines of every fenced block, in order.
const commandsIn = (text) => [...text.matchAll(/^[ \t]*```[a-z]*\n([\s\S]*?)^[ \t]*```/gm)]
  .flatMap((m) => m[1].split('\n'))
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'));

const section = (from, to) => SKILL.slice(SKILL.indexOf(from), SKILL.indexOf(to));
const BEFORE = section('## Before you start', '## Loop');
const FIXER = section('### 2B.', '### 2C.');
const GATE = section('## GATE 2', '### 2D.');
const STEP = section('### 2D.', '## Phase 3');

// A `git add`, `git commit` or `git push`, whatever options come before the word, in a command or in
// prose. `worktree.js" git -- ... add` does not match: a bare `--` is not an option here.
const PLAIN_WRITE = /\bgit(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--[a-z][\w-]*(?:=\S+)?|-[a-zA-Z]))*\s+(?:add|commit|push)\b/g;
const WRAPPER = /^node\s+\S*worktree\.js"?\s+git\s+--\s+(?:-C\s+(?:"[^"]*"|\S+)\s+)?(\S+)\s+(.*)$/;

const wrapped = (text) => commandsIn(text).map((l) => l.match(WRAPPER)).filter(Boolean)
  .map((m) => ({ sub: m[1], args: m[2], line: m[0] }));
const one = (sub) => {
  const found = wrapped(STEP).filter((c) => c.sub === sub);
  assert.equal(found.length, 1, `step 2D gives one wrapper call for git ${sub}`);
  return found[0];
};
const at = (commands, re, what) => {
  const i = commands.findIndex((l) => re.test(l));
  assert.notEqual(i, -1, what);
  return i;
};

test('the check for a plain write sees one behind other options', () => {
  for (const planted of ['git -c user.name=x commit', 'git -C "a b" --no-pager push', 'git -p add -A', 'Then run git commit.']) {
    assert.equal((planted.match(PLAIN_WRITE) || []).length, 1, planted);
  }
  assert.equal('node "x/worktree.js" git -- -C "r" add -- \'f\''.match(PLAIN_WRITE), null);
});

test('no command or prose runs git add, commit or push directly', () => {
  assert.deepEqual(SKILL.match(PLAIN_WRITE) || [], []);
});

test('no command stages everything', () => {
  const sweeping = commandsIn(SKILL).filter((l) => /\badd\b[^&;|]*\s(-A|--all|-u|\.)(\s|$)/.test(l));
  assert.deepEqual(sweeping, []);
});

test('the wrapper only adds, commits and pushes, in that order, one per call', () => {
  const calls = wrapped(SKILL);
  assert.deepEqual(calls.map((c) => c.sub), ['add', 'commit', 'push']);
  for (const c of calls) assert.doesNotMatch(c.line, /&&|;|\|/, `one git command in: ${c.line}`);
});

test('the wrapper calls take quoted named files, a message file and a plain push', () => {
  assert.match(one('add').args, /^-- '<[^>']+>'$/);
  assert.match(one('commit').args, /^-F '<[^>']+>'$/);
  assert.match(one('push').args, /^-u origin '<[^>]+>'$/);
});

test('the wrapper is found from any folder, in both install places', () => {
  for (const c of wrapped(STEP)) assert.match(c.line, /^node "YOUR_PROJECT_ROOT\/\.claude\//);
  assert.match(STEP, /~\/\.claude\//);
});

test('the staged list is checked between add and commit', () => {
  const commands = commandsIn(STEP);
  const add = at(commands, /\sadd -- /, 'add');
  const list = commands.findLastIndex((l) => /\bdiff --cached --name-only --no-renames$/.test(l));
  const commit = at(commands, /\scommit -F /, 'commit');
  assert.ok(add < list && list < commit, 'add, then the staged list, then commit');
  assert.match(STEP, /commit or unstage/i, 'anything else staged is the person\'s to deal with');
});

// Staging the fix files first would leave them beside the person's staged work, to go out unscanned with it.
test('other staged work stops the run before anything is added, and again after', () => {
  const commands = commandsIn(STEP);
  const lists = commands.flatMap((l, i) => (/\bdiff --cached --name-only --no-renames$/.test(l) ? [i] : []));
  const add = at(commands, /\sadd -- /, 'add');
  assert.equal(lists.length, 2);
  assert.ok(lists[0] < add && add < lists[1], 'the staged list, add, the staged list again');
  assert.match(STEP, /before `add`[^.]*after it[^.]*fix files only/i);
});

test('the already-changed list is taken once per loop, not again on a retry', () => {
  assert.match(FIXER, /once per loop[^.]*before the first fixer run[^.]*not again on a retry/i);
});

test('a moved branch says what the person can do with the uncommitted fixes', () => {
  assert.match(GATE, /fixes stay uncommitted[^.]*git stash/i);
});

// After the fixes are put back the fixer has nothing left to change, so it reports no fix files.
test('a rerun after a moved branch takes the put-back fixes from the person', () => {
  assert.match(GATE, /git stash pop --index[^.]*conflict[^.]*stash is kept[^.]*YOUR_NAME resolves/i);
  assert.match(GATE, /on that rerun[^.]*YOUR_NAME names them as fix files at Gate 2/i, 'the person names the fix files');
});

test('a name holding a single quote is quoted', () => {
  assert.ok(GATE.includes("`'\\''`"), "says to write ' as '\\''");
});

test('the changed files are listed before the fixer runs', () => {
  assert.ok(commandsIn(FIXER).some((l) => /\bstatus --porcelain --untracked-files=all$/.test(l)));
  assert.match(GATE, /already had changes/i, 'Gate 2 names fix files that were changed before');
});

test('Gate 2 looks for a moved PR branch before anything is committed', () => {
  const commands = commandsIn(GATE);
  const fetch = at(commands, /\bfetch origin$/, 'fetch');
  const behind = at(commands, /\brev-list --count 'HEAD\.\.@\{upstream\}'$/, 'compare');
  assert.ok(fetch < behind);
  assert.match(GATE, /never force/i);
});

test('Gate 2 shows the changed files, the diff of the fix files only, and the unpushed commits', () => {
  const commands = commandsIn(GATE);
  at(commands, /\bstatus --porcelain --untracked-files=all$/, 'the changed files are listed');
  const diffs = commands.filter((l) => /\bdiff\b/.test(l));
  assert.equal(diffs.length, 1);
  assert.match(diffs[0], /\bdiff HEAD -- '<[^>']+>'$/);
  assert.match(diffs[0], /--literal-pathspecs/);
  at(commands, /\blog\b.*--not --remotes=origin\b/, 'unpushed commits are listed');
  assert.match(GATE, /the push sends it too/);
});

test('the reading commands give file names as they are, from the project folder', () => {
  const reads = commandsIn(FIXER + GATE + STEP).filter((l) => /^git\b.*\s(status|diff)\s/.test(l));
  assert.equal(reads.length, 5);
  for (const l of reads) {
    assert.match(l, /-C "YOUR_PROJECT_ROOT"/, l);
    assert.match(l, /-c core\.quotePath=false/, l);
  }
});

test('a rename is two fix files and a deletion is one', () => {
  assert.match(GATE, /rename is two fix files[^.]*old[^.]*new/i);
  assert.match(GATE, /deletion is a fix file/i);
});

test('the local branch has to carry the PR branch name', () => {
  assert.ok(commandsIn(BEFORE).some((l) => /@\{upstream\}/.test(l)));
  assert.match(BEFORE, /same name/i);
});

test('a find by the scan stops the run', () => {
  const find = STEP.split('\n').find((l) => /exit 8/.test(l));
  assert.ok(find, 'step 2D says what a find (exit 8) does');
  assert.match(find, /\bstop\b/i);
  assert.match(find, /never\b[^.]*\bvalue\b/i);
});

test('a find at the push is not cleared by another commit, and the ways out need the person', () => {
  const push = STEP.split('\n').find((l) => /At the push/.test(l));
  assert.ok(push, 'step 2D says what a find at the push means');
  assert.match(push, /new commit on top does not clear it/i);
  for (const word of ['ignore line:', '--scan-exempt', "YOUR_NAME's word"]) assert.ok(push.includes(word), word);
});

test('a scan that did not happen is told to the person', () => {
  const skipped = STEP.split('\n').find((l) => /not scanned/.test(l));
  assert.ok(skipped, 'step 2D says what a "not scanned" line does');
  assert.match(skipped, /\btell\b/i);
});

test('a missing wrapper never falls back to plain git', () => {
  assert.match(STEP, /never use plain git/i);
});
