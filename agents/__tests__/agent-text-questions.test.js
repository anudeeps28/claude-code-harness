'use strict';
// The agents' own text for the questions-file story (D11.1, D11.2): no agent /implement owns names Claude Code's
// built-in ask tool (AC2, agents half), and the planner writes each open question with options and their detail
// (AC6). Reads the agents/*.md files only. The SKILL.md half of AC2 lives in skills/implement/__tests__/.

const test = require('node:test');
const assert = require('node:assert');
const { readAgent, agentFiles, ownerOf } = require('./helpers.js');

test('NoBuiltInAskTool_AgentFiles (AC2)', () => {
  const owned = agentFiles().filter((f) => {
    const fm = readAgent(f).match(/^---\n([\s\S]*?)\n---/);
    return fm && ownerOf(fm[1]) === 'implement';
  });
  assert.ok(owned.length >= 10, `expected the implement agents, found ${owned.length}`);
  for (const f of owned) {
    assert.ok(!readAgent(f).includes('AskUserQuestion'), `agents/${f} names AskUserQuestion`);
  }
});

test('PlannerFormat_OpenQuestionsCarryOptions (AC6)', () => {
  const PLANNER = readAgent('implement-planner-agent.md');
  const format = PLANNER.slice(PLANNER.indexOf('\n## Plan format'), PLANNER.indexOf('\n## Planner authority limits'));
  assert.ok(format.length > 100, 'the planner has no Plan format block');
  const at = format.search(/\*\*Open questions:\*\*\n1\./);
  assert.ok(at !== -1, 'the Plan format has no **Open questions:** block with a numbered question');
  const block = format.slice(at, format.indexOf('```', at) === -1 ? undefined : format.indexOf('```', at));
  assert.match(block, /— Recommended:/, 'the question line lost "— Recommended:"');
  for (const piece of ['- Option <oid>:', '(recommended)', '- Means:', '- Pros:', '- Cons:', '- Pick if:', '- Skip if:']) {
    assert.ok(block.includes(piece), `the Plan format's Open questions block has no "${piece}"`);
  }
});
