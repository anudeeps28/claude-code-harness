'use strict';
// The renamed role agents' own `name:` field. Moved out of
// skills/implement/__tests__/trustworthy-builds.probe.test.js (story #6j2mgpH6529FcgJ2, check 5): an agent's own
// text is asserted in agents/__tests__, under the same test name and messages.

const test = require('node:test');
const assert = require('node:assert/strict');

const { readAgent, mustMatch } = require('./helpers.js');


test('Names_RoleAgentsAreRenamed', () => {
  mustMatch(readAgent('build-session.md'), /^name: build-session$/m, 'build-session.md name: field');
  mustMatch(readAgent('review-session.md'), /^name: review-session$/m, 'review-session.md name: field');
});

test('BuildSession_SaysImplementOpensThePrWhoeverLaunchedIt', () => {
  const text = readAgent('build-session.md');
  mustMatch(text, /`\/implement` opens the PR, whoever launched the session; it never merges it/, 'build-session.md Never breaks: who opens the PR');
  assert.doesNotMatch(text, /leave opening the PR to it|leaves that to the orchestrator/, 'build-session.md must not leave the PR to an orchestrator');
});
