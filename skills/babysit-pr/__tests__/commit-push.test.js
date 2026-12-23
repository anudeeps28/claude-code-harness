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
const GATE = section('## GATE 2', '### 2D.');
const STEP = section('### 2D.', '## Phase 3');

// A `git add`, `git commit` or `git push` run directly. `worktree.js git -- add` does not match.
const PLAIN_WRITE = /\bgit\s+(?:-C\s+("[^"]*"|\S+)\s+)?(add|commit|push)\b/;
const WRAPPER = /^node\s+\S*worktree\.js"?\s+git\s+--\s+(?:-C\s+(?:"[^"]*"|\S+)\s+)?(add|commit|push|restore)\s+(.*)$/;

const wrapped = () => commandsIn(STEP).map((l) => l.match(WRAPPER)).filter(Boolean)
  .map((m) => ({ sub: m[1], args: m[2], line: m[0] }));
const one = (sub) => {
  const found = wrapped().filter((c) => c.sub === sub);
  assert.equal(found.length, 1, `step 2D gives one wrapper call for git ${sub}`);
  return found[0];
};

test('no command stages everything', () => {
  const sweeping = commandsIn(SKILL).filter((l) => /\badd\b[^&;|]*\s(-A|--all|-u|\.)(\s|$)/.test(l));
  assert.deepEqual(sweeping, []);
});

test('no command runs git add, commit or push directly', () => {
  assert.deepEqual(commandsIn(SKILL).filter((l) => PLAIN_WRITE.test(l)), []);
});

test('add, commit and push each go through the wrapper, in that order, one per call', () => {
  const calls = wrapped().filter((c) => c.sub !== 'restore');
  assert.deepEqual(calls.map((c) => c.sub), ['add', 'commit', 'push']);
  for (const c of calls) assert.doesNotMatch(c.line, /&&|;|\|/, `one git command in: ${c.line}`);
});

test('the wrapper calls take named files, a message file and a plain push', () => {
  assert.match(one('add').args, /^-- </);
  assert.match(one('commit').args, /^-F\s+\S/);
  assert.match(one('push').args, /^-u origin "?<[^>]+>"?$/);
});

test('both install places of the wrapper are named', () => {
  assert.match(STEP, /node \.claude\/\S*worktree\.js/);
  assert.match(STEP, /~\/\.claude\//);
});

test('a staged file that is not a fix file can be unstaged through the wrapper', () => {
  assert.match(one('restore').args, /^--staged -- </);
});

test('Gate 2 shows staged changes as well as unstaged ones', () => {
  const commands = commandsIn(GATE);
  assert.ok(commands.some((l) => /\bgit status --porcelain\b/.test(l)), 'the changed files are listed');
  assert.ok(commands.some((l) => /\bgit diff HEAD\b/.test(l)), 'the diff includes what is already staged');
});

test('Gate 2 shows the commits the push would send that are not on origin yet', () => {
  assert.ok(commandsIn(GATE).some((l) => /\bgit log\b.*--not --remotes=origin\b/.test(l)));
});

test('a find by the scan stops the run', () => {
  const find = STEP.split('\n').find((l) => /exit 8/.test(l));
  assert.ok(find, 'step 2D says what a find (exit 8) does');
  assert.match(find, /\bstop\b/i);
  assert.match(find, /never\b[^.]*\bvalue\b/i);
});

test('a scan that did not happen is told to the person', () => {
  const skipped = STEP.split('\n').find((l) => /not scanned/.test(l));
  assert.ok(skipped, 'step 2D says what a "not scanned" line does');
  assert.match(skipped, /\btell\b/i);
});
