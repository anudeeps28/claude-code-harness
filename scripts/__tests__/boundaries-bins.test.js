'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { repoRoot, EXEMPT_SKILLS, withBlock, inFixture } = require('./helpers.js');
const { checkRunnableBins } = require('../lib/boundaries.js');

test('runnable bin script not in Callable parts fails, naming the script and its SKILL.md (AC1)', () => {
  inFixture({
    'skills/s/SKILL.md': withBlock({ 'Callable parts': '`bin/listed.js`' }),
    'skills/s/bin/listed.js': '#!/usr/bin/env node\n',
    'skills/s/bin/run.js': '#!/usr/bin/env node\n',
  }, (root) => {
    const problems = checkRunnableBins(root, { exempt: [] });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.ok(problems[0].includes('skills/s/bin/run.js'), problems[0]);
    assert.ok(problems[0].includes('skills/s/SKILL.md Callable parts'), problems[0]);
  });
});

test('a script read through process.argv with no shebang is runnable (AC1)', () => {
  inFixture({
    'skills/s/SKILL.md': withBlock({ 'Callable parts': 'none' }),
    'skills/s/bin/argv.js': 'const a = process.argv.slice(2);\nmodule.exports = a;\n',
  }, (root) => {
    const problems = checkRunnableBins(root, { exempt: [] });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.ok(problems[0].includes('skills/s/bin/argv.js'), problems[0]);
  });
});

test('a non-JS file in bin/ is runnable (AC1)', () => {
  inFixture({
    'skills/s/SKILL.md': withBlock({ 'Callable parts': 'none' }),
    'skills/s/bin/go.sh': 'echo hi\n',
  }, (root) => {
    const problems = checkRunnableBins(root, { exempt: [] });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.ok(problems[0].includes('skills/s/bin/go.sh'), problems[0]);
  });
});

test('a private helper with no command line stays unlisted and passes (AC2)', () => {
  inFixture({
    'skills/s/SKILL.md': withBlock({ 'Callable parts': 'none' }),
    'skills/s/bin/helper.js': '// Private: process.argv is read by the caller\n/* process.argv */\nmodule.exports = {};\n',
  }, (root) => {
    assert.deepEqual(checkRunnableBins(root, { exempt: [] }), []);
  });
});

test('a listed runnable script passes, an exempt skill is skipped, a skill with no bin/ passes (AC3)', () => {
  inFixture({
    'skills/listed/SKILL.md': withBlock({ 'Callable parts': '`bin/go.js`, `bin/go.sh`' }),
    'skills/listed/bin/go.js': '#!/usr/bin/env node\n',
    'skills/listed/bin/go.sh': 'echo ok\n',
    'skills/ex/SKILL.md': withBlock({ 'Callable parts': 'none' }),
    'skills/ex/bin/unlisted.js': '#!/usr/bin/env node\n',
    'skills/nobin/SKILL.md': withBlock({ 'Callable parts': 'none' }),
  }, (root) => {
    assert.deepEqual(checkRunnableBins(root, { exempt: ['ex'] }), []);
  });
});

test('every skill\'s runnable bin scripts are listed (real repo) (AC4)', () => {
  assert.deepEqual(checkRunnableBins(repoRoot, { exempt: EXEMPT_SKILLS }), []);
});

test('rules/modules.md names the runnable-bin check (AC6)', () => {
  const rule = fs.readFileSync(path.join(repoRoot, 'rules', 'modules.md'), 'utf8');
  assert.ok(rule.includes('checkRunnableBins'), 'rules/modules.md should name checkRunnableBins');
});
