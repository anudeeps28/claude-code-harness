'use strict';
// The planner's own text for story #6jG5GQXGgM2jvqH2 (a story the person adds). It is read BELOW the approved
// `## Interface` block, so the block alone cannot satisfy it, and each check is tried on planted opposite
// text. What /implement says is in skills/implement/__tests__/wanted-story.probe.test.js.

const test = require('node:test');
const assert = require('node:assert');

const { readAgent, flat, interfaceBlockOf } = require('./helpers.js');

// The "Added story" section of the planner's body, up to the next "## " heading outside a code fence.
function addedSection() {
  const text = readAgent('implement-planner-agent.md');
  const body = text.replace(interfaceBlockOf(text), '').replace(/\r\n/g, '\n');
  const head = body.match(/^## Added story.*$/m);
  if (!head) return '';
  const rest = body.slice(head.index + head[0].length);
  const next = rest.replace(/```[\s\S]*?```/g, (block) => block.replace(/#/g, ' ')).search(/^#{1,2} /m);
  return next === -1 ? rest : rest.slice(0, next);
}

const CHECKS = {
  'the block may hold the person\'s own words': /person's own words/i,
  'the words are a criterion, word for word': /words[^.]*\bcriterion\b[^.]*(word for word|verbatim|unchanged)/i,
  'with a wish, the first test is the first criterion\'s': /\b(wish|words)\b[^.]*first test is the first criterion's/i,
  'with a wish, the points are not held to 3': /\b(wish|words)\b[\s\S]{0,200}?points are not held to 3/i,
};
const missing = (text) => Object.keys(CHECKS).filter((k) => !CHECKS[k].test(flat(text).replace(/\*\*/g, '')));

const GOOD = [
  "The block holds a broken test, or the person's own words for what to add.",
  'Those words are the first criterion of the section, word for word.',
  "With a wish, the first test is the first criterion's.",
  'With a wish, the points are not held to 3.',
].join(' ');

const PLANTS = {
  'the block may hold the person\'s own words': ["the person's own words", 'a summary'],
  'the words are a criterion, word for word': ['word for word', 'summed up'],
  'with a wish, the first test is the first criterion\'s': ["first test is the first criterion's", 'first test is the broken test'],
  'with a wish, the points are not held to 3': ['are not held to 3', 'are held to 3'],
};

test('Planner_TheChecksForAWantedStory_RejectTheOpposite (AC2)', () => {
  assert.deepStrictEqual(missing(GOOD), [], 'the planted correct text passes');
  assert.deepStrictEqual(Object.keys(PLANTS).sort(), Object.keys(CHECKS).sort());
  for (const [name, [from, to]] of Object.entries(PLANTS)) {
    const bad = GOOD.replace(from, to);
    assert.notStrictEqual(bad, GOOD, name);
    assert.ok(missing(bad).includes(name), `planted opposite of "${name}" is rejected`);
  }
});

test('Planner_AnAddedStoryCanBeThePersonsWish (AC1, AC2)', () => {
  const own = addedSection();
  assert.match(own, /`Added story:`/, 'companion: the section was found');
  assert.deepStrictEqual(missing(own), []);
});
