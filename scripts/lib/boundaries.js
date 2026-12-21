'use strict';
// Private to the scripts module: the checks behind scripts/__tests__/boundaries-*.test.js.
// Each takes a repo root and returns a list of problem strings naming the module.
// The owner and rules-table checks live here; the Interface-block checks are in ./interface.js and
// the file-pointer checks in ./pointers.js. The public part of each family module is re-exported from
// here; context.js's cell helpers and common.js stay private.

const fs = require('node:fs');
const path = require('node:path');
const iface = require('./interface.js');
const { mdFiles, checkOptions } = require('./common.js');
const pointers = require('./pointers.js');
const bins = require('./bins.js');
const headings = require('./headings.js');
const readmes = require('./readmes.js');
const adrs = require('./adrs.js');
const context = require('./context.js');
const agents = require('./agents.js');
const shape = require('./shape.js');
const depends = require('./depends.js');
const tests = require('./tests.js');

function checkOwners(root, options = {}) {
  checkOptions(options);
  const problems = [];
  for (const { name, owner } of iface.agentOwners(root)) {
    const file = `agents/${name}.md`;
    if (!owner) {
      problems.push(`${file}: no owner:`);
      continue;
    }
    const known = owner === 'shared' || owner === 'person' ||
      (/^[a-z0-9-]+$/.test(owner) && fs.existsSync(path.join(root, 'skills', owner, 'SKILL.md')));
    if (!known) problems.push(`${file}: owner "${owner}" is not a skill, shared or person`);
  }
  return problems;
}

function rulesSection(readme) {
  const start = readme.search(/^## Rules\s*$/m);
  if (start === -1) return '';
  const afterHeading = readme.indexOf('\n', start);
  const rest = afterHeading === -1 ? '' : readme.slice(afterHeading);
  const end = rest.search(/\n(?:## |---\s*(?:\n|$))/);
  return end === -1 ? rest : rest.slice(0, end);
}

function checkRulesTable(root, options = {}) {
  checkOptions(options);
  const readmePath = path.join(root, 'README.md');
  const section = fs.existsSync(readmePath) ? rulesSection(fs.readFileSync(readmePath, 'utf8')) : '';
  return mdFiles(path.join(root, 'rules'))
    .filter((rule) => !section.includes(`\`${rule}\``))
    .map((rule) => `README.md: rules section does not list rules/${rule}`);
}

// Each family module exports what other modules may use; the context family's cell helpers (bare,
// linkTarget, cellNames) stay in ./context.js.
module.exports = {
  checkOwners,
  checkRulesTable,
  ...iface,
  ...pointers,
  checkRunnableBins: bins.checkRunnableBins,
  ...headings,
  CODE_MODULES: readmes.CODE_MODULES,
  checkReadmes: readmes.checkReadmes,
  requiredExports: readmes.requiredExports,
  checkReadmeCallable: readmes.checkReadmeCallable,
  ...adrs,
  ...agents,
  ...shape,
  checkDependsOn: depends.checkDependsOn,
  checkTestReads: tests.checkTestReads,
  interfaceOf: tests.interfaceOf,
  readArchitectureMap: context.readArchitectureMap,
  checkContextMap: context.checkContextMap,
};
