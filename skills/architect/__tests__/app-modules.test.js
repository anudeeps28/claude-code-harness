// /architect proposes an app's module list and writes it as the CONTEXT.md map (rules/app-modules.md,
// "Who decides the list"). These checks read only this skill's own SKILL.md.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const skill = fs.readFileSync(path.join(__dirname, '..', 'SKILL.md'), 'utf8');
const interfaceBlock = skill.slice(skill.indexOf('## Interface'), skill.indexOf('\n---', skill.indexOf('## Interface')));

test('the Interface names the map in CONTEXT.md as an output and the app-modules rule as an input', () => {
  assert.ok(/\*\*Outputs:\*\*[^\n]*CONTEXT\.md/.test(interfaceBlock), 'Outputs names CONTEXT.md');
  assert.ok(/\*\*Inputs:\*\*[^\n]*rules\/app-modules\.md/.test(interfaceBlock), 'Inputs names rules/app-modules.md');
  assert.ok(/\*\*Never breaks:\*\*[^\n]*map/i.test(interfaceBlock), 'Never breaks covers the map');
});

test('Section 1 proposes the module list with the four map columns and waits for approval', () => {
  const s1 = skill.slice(skill.indexOf('### Section 1'), skill.indexOf('### Section 2'));
  assert.ok(s1.includes('rules/app-modules.md'), 'Section 1 points at rules/app-modules.md');
  for (const col of ['Module', 'Owns', 'May depend on', 'Way in']) assert.ok(s1.includes(col), `Section 1 names the ${col} column`);
  assert.ok(/business area/i.test(s1), 'a module is a business area');
  assert.ok(/shared/.test(s1), 'it proposes the shared module');
});

test('a step writes the approved map into CONTEXT.md and never overwrites a map silently', () => {
  const step = skill.slice(skill.indexOf('## Step 4b'), skill.indexOf('## Step 5'));
  assert.ok(step.length > 100, 'companion: Step 4b was found');
  assert.ok(/## Architecture map/.test(step), 'it writes the ## Architecture map table');
  assert.ok(/exactly[^.]*four columns[^.]*no other/i.test(step), 'exactly the four columns, no others (a live run added Kind)');
  assert.ok(/No `CONTEXT\.md`[\s\S]{0,200}## Domain glossary/.test(step), 'it creates CONTEXT.md when missing');
  assert.ok(/existing map[\s\S]{0,200}diff/i.test(step), 'an existing map is shown as a diff before any change');
});
