'use strict';

// What a run prints about values that were not given, and the summary of an install's dry run.

const fs = require('node:fs');
const path = require('node:path');
const { ADO_VALUES, adoValuesUsed, usableAdoValue } = require('./substitution.js');

const TEAM_FLAGS = {
  orgName: '--org', leadDev: '--lead-dev', infraPerson: '--infra-person', devopsPerson: '--devops-person',
  qaPerson: '--qa-person',
};

// The flags of the values this install uses and was not given.
function unfilledFlags({ workflowPack, tracker, codePlatform, answers = {} }) {
  const used = adoValuesUsed(tracker, codePlatform);
  const flags = {
    userName: '--name',
    projectName: '--project-name',
    ...(workflowPack === 'enterprise' ? TEAM_FLAGS : {}),
  };
  const filled = (key) => answers[key] && !answers[key].startsWith('YOUR_');
  return [
    ...ADO_VALUES.filter((v) => used.has(v.key) && !usableAdoValue(answers[v.key])).map((v) => v.flag),
    ...Object.entries(flags).filter(([key]) => !filled(key)).map(([, flag]) => flag),
  ];
}

// No recorded value or URL is printed: one could hold a token.
function reportUnfilled(manifest) {
  noteMissingAdoValues(manifest);
  const missing = unfilledFlags(manifest).filter((flag) => !flag.startsWith('--ado-'));
  if (!missing.length) return;

  console.log(`  Note: Some values were left at their defaults: ${missing.join(' ')}`);
  console.log('  Running the installer again to set them needs every flag you used this time as well.');
  console.log('  Or edit the files manually — see CONFIGURE.md.\n');
}

// Says which ADO values the installed scripts use and lack, with the one command that sets them.
function noteMissingAdoValues(manifest) {
  const missing = unfilledFlags(manifest).filter((flag) => flag.startsWith('--ado-'));
  if (!missing.length) return;
  const where = manifest.installMode === 'global' ? '--global' : '--project "<project folder>"';
  console.log(`  Note: the ADO scripts will say "not configured" until ${missing.join(' ')} are set. In the harness folder, run:`);
  console.log(`    node install/install.js --update ${where} ${missing.map((flag) => `${flag} "..."`).join(' ')}`);
}

function printDryRun(ctx, repoDir) {
  console.log('  ── DRY RUN (no files will be modified) ──\n');
  console.log(`  Mode:          ${ctx.mode}`);
  console.log(`  Target:        ${ctx.target}`);
  console.log(`  Workflow pack: ${ctx.workflowPack}`);
  console.log(`  Tracker:       ${ctx.tracker}`);
  console.log(`  User:          ${ctx.userName}`);
  console.log(`  Project name:  ${ctx.projectName}`);
  const used = adoValuesUsed(ctx.tracker, ctx.codePlatform);
  if (used.has('adoProject')) console.log(`  ADO project:   ${ctx.adoProject}`);
  if (used.has('adoRepo')) console.log(`  ADO repo:      ${ctx.adoRepo}`);
  if (used.has('adoOrgPath')) console.log(`  ADO org path:  ${ctx.adoOrgPath}`);
  if (ctx.mode === 'global') console.log(`  Work root:     ${ctx.workRoot}`);
  console.log('');
  const count = (p, m = () => true) => {
    if (!fs.existsSync(p)) return 0;
    return fs.readdirSync(p, { withFileTypes: true }).filter(m).length;
  };
  const skillCount   = count(path.join(repoDir, 'skills'),  (e) => e.isDirectory());
  const agentCount   = count(path.join(repoDir, 'agents'),  (e) => e.isFile() && e.name.endsWith('.md'));
  const hookCount    = count(path.join(repoDir, 'hooks'),   (e) => e.isFile());
  const ruleCount    = count(path.join(repoDir, 'rules'),   (e) => e.isFile() && e.name.endsWith('.md'));
  const trackerCount = count(path.join(repoDir, 'trackers', ctx.tracker), (e) => e.isFile() && e.name.endsWith('.sh'));
  console.log('  Would copy:');
  console.log(`    ${skillCount} skills → ${ctx.target}/skills/`);
  console.log(`    ${agentCount} agents → ${ctx.target}/agents/`);
  console.log(`    ${hookCount} hooks → ${ctx.target}/hooks/`);
  console.log(`    ${ruleCount} rules → ${ctx.target}/rules/`);
  console.log(`    ${trackerCount} tracker scripts (${ctx.tracker}) → ${ctx.target}/trackers/active/`);
  if (ctx.mode === 'project') console.log(`    task templates → ${ctx.projectDir}/tasks/`);
  if (ctx.mode === 'project') console.log(`    self-check list → ${ctx.projectDir}/docs/self-check.md (only when absent)`);
  console.log('');
  console.log(`  Would generate: ${ctx.target}/settings.json`);
  console.log('  Would replace placeholders: YOUR_NAME, YOUR_PROJECT_NAME, YOUR_ADO_*\n');
  console.log('  Run without --dry-run to install.');
}

module.exports = { reportUnfilled, noteMissingAdoValues, printDryRun };
