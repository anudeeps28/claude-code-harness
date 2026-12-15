'use strict';
// The planner's own text for the coverage table (D17.2, AC1, agents half): its Plan format shows a
// `## Coverage` section with `| Id | Requirement | Mapped to |`. The SKILL.md half (the check runs before the
// gate) lives in skills/implement/__tests__/saved-facts.probe.test.js. Reads agents/implement-planner-agent.md only.

const test = require('node:test');
const assert = require('node:assert');
const { readAgent } = require('./helpers.js');

// The Plan format's fenced example, where the table must be shown.
function formatOf(text) {
  const start = text.indexOf('\n## Plan format');
  const end = text.indexOf('\n## Planner authority limits');
  return start === -1 ? '' : text.slice(start, end === -1 ? undefined : end);
}
const showsCoverage = (format) => /^## Coverage\s*$/m.test(format) && format.includes('| Id | Requirement | Mapped to |');

test('PlannerFormat_HasCoverageTable (AC1)', () => {
  const planted = '## Plan format\n```markdown\n## Probes\n- x\n```\nThere is no Coverage section and no Mapped to column.\n';
  assert.ok(!showsCoverage(planted), 'planted text without the table must be rejected');

  const format = formatOf(readAgent('implement-planner-agent.md'));
  assert.ok(format.length > 500, 'companion: the Plan format block was found');
  assert.ok(showsCoverage(format), 'the Plan format has no "## Coverage" section with "| Id | Requirement | Mapped to |"');
  assert.ok(format.indexOf('## Probes') < format.indexOf('## Coverage'), '## Coverage comes after ## Probes');
});
