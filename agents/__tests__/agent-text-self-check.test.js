'use strict';
// story-builder's own text for the self-check file and the neighbour tests (story #6j2VR2GQW5RG8M32). Every
// check reads the agent BELOW its approved `## Interface` block, so the block alone cannot satisfy it, and
// each is tried on planted opposite text first.

const test = require('node:test');
const assert = require('node:assert');

const { readAgent, flatPlain: flat, interfaceBlockOf } = require('./helpers.js');

const bodyOf = (name) => {
  const text = readAgent(name);
  return text.replace(interfaceBlockOf(text), '');
};
const sentences = (t) => flat(String(t).replace(/\n\s*\n|\n(?=\s*(?:[-|#*]|\d+\.) )/g, '. ')).split(/(?<=[.!?])\s+/);
const some = (t, ...res) => sentences(t).some((s) => res.every((re) => re.test(s)));
const none = (t, ...res) => !some(t, ...res);
const missing = (checks, text) => Object.keys(checks).filter((k) => !checks[k](text));

function rejectsPlants(checks, good, plants) {
  assert.deepStrictEqual(missing(checks, good), [], 'the planted correct text must pass, or the plants prove nothing');
  assert.deepStrictEqual(Object.keys(plants).sort(), Object.keys(checks).sort(), 'every check needs a planted opposite');
  for (const [name, [from, to]] of Object.entries(plants)) {
    const bad = good.replace(from, to);
    assert.notStrictEqual(bad, good, `the plant for "${name}" must change the text`);
    assert.ok(missing(checks, bad).includes(name), `planted opposite of "${name}" must be rejected`);
  }
}

const NOT_OPTIONAL = /\b(optional(ly)?|may skip|can skip|if (there is )?time|when you like|if you (want|wish))\b/i;

test('Builder_ChecksItsDiffAndReportsEachLine (AC2)', () => {
  const checks = {
    'checks its diff against each line before handing back': (t) =>
      some(t, /before (you )?hand(ing)? (it )?back/i, /\bdiff\b/i, /(each|every) line of the self-check file/i),
    'in every job but interface': (t) => some(t, /before (you )?hand(ing)? (it )?back/i, /\btests\b/, /\bcode\b/, /tests then code/, /\bfix\b/),
    'fixes what it finds and runs the tests again': (t) => some(t, /\bfix(es)? what (you|it) finds?\b/i, /runs? the tests again/i),
    'reports one entry per line': (t) =>
      some(t, /Self-check:/, /one entry (per|for each) line/i, /\bok\b/, /fixed: <what>/, /missing test: <criterion>/),
    'the check is not optional': (t) => none(t, /self-check/i, NOT_OPTIONAL),
  };
  const good = [
    'Before handing back (jobs tests, code, tests then code and fix), read your own diff against each line of the self-check file.',
    'Fix what you find and run the tests again.',
    'The report has a `Self-check:` line with one entry per line of the file: `ok`, `fixed: <what>` or `missing test: <criterion>`.',
  ].join(' ');
  rejectsPlants(checks, good, {
    'checks its diff against each line before handing back': ['Before handing back', 'After handing back'],
    'in every job but interface': ['tests, code, tests then code and fix', 'tests only'],
    'fixes what it finds and runs the tests again': ['Fix what you find', 'List what you find'],
    'reports one entry per line': ['one entry per line', 'one word for'],
    'the check is not optional': ['of the self-check file.', 'of the self-check file, if there is time.'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('story-builder.md')), [], 'agents/story-builder.md, below its Interface');
});

test('Builder_NamesAndRunsItsNeighbourTests (AC3)', () => {
  const checks = {
    'names them by file or folder for each touched module': (t) =>
      some(t, /Neighbour tests:/, /(each|every) module/i, /\bfile or folder\b/i, /\bnone\b/),
    'runs the nearest ones': (t) => some(t, /\bruns? (the )?(ones|neighbour tests|those) nearest\b/i)
      && none(t, /neighbour tests/i, /\b(do not|never|don't) run\b/i),
  };
  const good = 'The report has a `Neighbour tests:` line naming, for each module your change touches, its existing tests by file or folder (or `none`). Run the ones nearest your change as you work.';
  rejectsPlants(checks, good, {
    'names them by file or folder for each touched module': ['for each module', 'for one module'],
    'runs the nearest ones': ['Run the ones nearest', 'Skip the ones nearest'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('story-builder.md')), [], 'agents/story-builder.md, below its Interface');
});

test('Builder_ReportsAMissingTestInCodeAndFix_NeverWritesIt (AC6)', () => {
  const checks = {
    'code and fix report it, not write it': (t) =>
      some(t, /\bjobs? code (or|and) fix\b/i, /missing or wrong test/i, /reported as missing test: <criterion>/i, /\bnot written\b/i),
    'only a test the self-check finds and the brief did not ask for': (t) =>
      some(t, /missing or wrong test/i, /your self-check finds/i, /your brief did not ask for/i, /\bnot written\b/i),
    'a test asked for is still written and seen red': (t) =>
      some(t, /\b(findings|brief)\b.*\bask(s)? for you still write\b/i, /\bred\b/i),
    'nothing lets the code builder write it': (t) =>
      none(t, /missing (or wrong )?test/i, /\b(you (may )?(write|add)|write it yourself|add it yourself|(then|and) (write|add) (it|the test))\b/i),
  };
  const good = 'In job `code` or `fix`, a missing or wrong test that your self-check finds and your brief did not ask for is reported as `missing test: <criterion>`, not written. A test your findings or brief ask for you still write, and see red.';
  rejectsPlants(checks, good, {
    'code and fix report it, not write it': ['not written', 'written by you'],
    'nothing lets the code builder write it': ['see red.', 'see red. For a small missing test you may write it.'],
    'only a test the self-check finds and the brief did not ask for': [' that your self-check finds and your brief did not ask for', ''],
    'a test asked for is still written and seen red': ['you still write', 'you do not write'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('story-builder.md')), [], 'agents/story-builder.md, below its Interface');
});

test('Builder_ReportsAThrowawayCopyItWasAskedFor (AC6)', () => {
  const checks = {
    'the asked-for copy stays and is reported': (t) =>
      some(t, /\bbrief asks for\b/i, /\bstays there\b/i, /report its path and the broken line/i),
    'nobody is said to delete it': (t) => none(t, /brief asks/i, /\b(caller|session) deletes\b/i),
  };
  const good = 'A copy is deleted when done (one your brief asks for stays there, and you report its path and the broken line).';
  rejectsPlants(checks, good, {
    'the asked-for copy stays and is reported': ['you report its path', 'you keep its path'],
    'nobody is said to delete it': ['and you report', 'your caller deletes it, and you report'],
  });
  assert.deepStrictEqual(missing(checks, bodyOf('story-builder.md')), [], 'agents/story-builder.md, below its Interface');
});
