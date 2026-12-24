'use strict';
// The planner's own text for story #6jFMG2cWmqMpqv92 (a bigger repair becomes a story of the Feature).
// It is read BELOW the approved `## Interface` block, so the block alone cannot satisfy it, and each check is
// tried on planted opposite text. What /implement says is in skills/implement/__tests__/added-story.probe.test.js.

const test = require('node:test');
const assert = require('node:assert');

const { readAgent, flat, interfaceBlockOf } = require('./helpers.js');

const bodyOf = (name) => {
  const text = readAgent(name);
  return text.replace(interfaceBlockOf(text), '');
};

// From the "Added story" heading to the next heading of the same or a higher level.
function addedSection(text) {
  const head = text.match(/^(#{2,4}) .*Added story.*$/m);
  if (!head) return '';
  const rest = text.slice(head.index + head[0].length);
  // A heading inside a code fence is an example, not the end of the section.
  const masked = rest.replace(/```[\s\S]*?```/g, (block) => block.replace(/#/g, ' '));
  const next = masked.search(new RegExp(`^#{1,${head[1].length}} `, 'm'));
  return next === -1 ? rest : rest.slice(0, next);
}

const CHECKS = {
  'starts from the Added story block': /`Added story:`/,
  'only one section, to the named file': /only (that )?one [^.]*section[^.]*\bfile\b/i,
  'the approved plan is never changed': /never (changes?|edits?) the approved plan/i,
  'the heading the script fills in': /## Story #new\b/,
  'its points and why': /\bpoints\b[^.]*\bwhy\b/i,
  'the point scale': /\b1, 2(,| or| and) 3\b/,
  'the broken test is the first test, red already': /broken test is the story's first test[^.]*(red already|already red)/i,
  'only the story that turns it green has it': /only the story that turns (it|the broken test) green[\s\S]{0,300}?earlier[^.]*base-branch failure[^.]*not counted/i,
};

test('Planner_AddedStoryIsANewSectionWithPoints (AC3)', () => {
  const good = [
    'With an `Added story:` block, write only that one story section to the file it names.',
    'You never change the approved plan.',
    'Its heading is `## Story #new — <title>`.',
    'Give its points and why.',
    'The scale is 1, 2, 3, and 5 when it cannot be split.',
    "The broken test is the story's first test: it is red already.",
    'With several stories, only the story that turns it green has it. For an earlier one it stays a base-branch failure, not counted.',
  ].join(' ');
  const plants = {
    'starts from the Added story block': ['`Added story:`', 'a'],
    'only one section, to the named file': ['only that one story section', 'every story section again'],
    'the approved plan is never changed': ['never change', 'may change'],
    'the heading the script fills in': ['## Story #new', '## Story #<last id + 1>'],
    'its points and why': ['points and why', 'title'],
    'the point scale': ['1, 2, 3', 'any number'],
    'the broken test is the first test, red already': ["the story's first test", 'fixed last'],
    'only the story that turns it green has it': ['only the story that turns it green', 'every story'],
  };
  const missing = (text) => Object.keys(CHECKS).filter((k) => !CHECKS[k].test(flat(text)));
  assert.deepStrictEqual(missing(good), [], 'the planted correct text must pass, or the plants prove nothing');
  assert.deepStrictEqual(Object.keys(plants).sort(), Object.keys(CHECKS).sort(), 'every check needs a planted opposite');
  for (const [name, [from, to]] of Object.entries(plants)) {
    const bad = good.replace(from, to);
    assert.notStrictEqual(bad, good, `the plant for "${name}" must change the text`);
    assert.ok(missing(bad).includes(name), `planted opposite of "${name}" must be rejected`);
  }
  assert.deepStrictEqual(missing(addedSection(bodyOf('implement-planner-agent.md'))), [], 'agents/implement-planner-agent.md, "Added story"');
});
