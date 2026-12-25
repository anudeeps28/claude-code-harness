'use strict';

// Reads the tracker and code-platform scripts of an install: which adapter they are, and the ADO values a
// person typed into them.

const fs = require('node:fs');
const path = require('node:path');
const { ADO_VALUES, adoValueProblem, usableAdoValue } = require('./substitution.js');

// The text of a script, or null when the entry is not a readable regular file (a folder, a dangling link).
function readScript(file) {
  try { return fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null; } catch { return null; }
}

// The .sh scripts of an installed adapter folder.
function installedScripts(target, dir) {
  const abs = path.join(target, ...dir.split('/'));
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs).filter((f) => f.endsWith('.sh')).sort()
    .map((name) => ({ file: `${dir}/${name}`, text: readScript(path.join(abs, name)) }))
    .filter((script) => script.text !== null);
}

// The marks only one tracker's adapter scripts carry.
const TRACKER_MARKS = {
  ado: /\baz boards\b/,
  github: /\bcheck_auth_github\b|\bgh issue\b/,
  todoist: /\bcheck_auth_todoist\b|\btd task\b/,
  local: /\bcheck_auth_local\b|\bLOCAL_ISSUES_DIR\b/,
};

// The tracker of the adapter scripts in place, or null when they do not show exactly one.
function installedTracker(target) {
  // The PR scripts an old install has here belong to the code platform.
  const text = installedScripts(target, 'trackers/active').filter((s) => !/-pr-/.test(s.file)).map((s) => s.text).join('\n');
  const found = Object.keys(TRACKER_MARKS).filter((name) => TRACKER_MARKS[name].test(text));
  return found.length === 1 ? found[0] : null;
}

// The code platform of the PR scripts in place (an install from before code-platform/ had them in
// trackers/active/): null when there are scripts it cannot name.
function installedCodePlatform(target) {
  let scripts = installedScripts(target, 'code-platform/active');
  if (!scripts.length) scripts = installedScripts(target, 'trackers/active').filter((s) => /-pr-/.test(s.file));
  const text = scripts.map((s) => s.text).join('\n');
  if (/\baz (repos|devops)\b/.test(text)) return 'azure-repos';
  if (/\bgh (pr|api)\b/.test(text)) return 'github';
  return !scripts.length || text.includes('No code platform configured') ? 'none' : null;
}

// The adapter folders whose scripts --backfill could not name (null): left as they are, never replaced by a guess.
function leftUnnamed(m) {
  const adapters = [
    ['trackers/active', m.backfilled && m.tracker === null, 'tracker', 'Set it with --switch-tracker.'],
    ['code-platform/active', m.codePlatform === null, 'code platform', 'Set "codePlatform" in .harness-manifest.json to github, azure-repos or none.'],
  ];
  return adapters.filter(([, unnamed]) => unnamed).map(([dir, , what, how]) => {
    console.log(`  [WARN] The ${what} of this install is not recorded, so ${dir}/ was left as it is. ${how}`);
    return dir;
  });
}

// What a script line NAME=... holds: the text of one quoted string, on its own or before a comment.
function typedValue(text, name) {
  const line = new RegExp(`^${name}=(.*?)\\r?$`, 'm').exec(text)?.[1];
  if (line === undefined) return null;
  const quoted = /^(?:"((?:\\.|[^"\\])*)"|'([^']*)')(?:[ \t]*|[ \t]+#.*)$/.exec(line);
  return quoted ? { value: quoted[1] ?? quoted[2] } : { problem: 'is not a quoted value on its own' };
}

// What the installed scripts hold for one ADO value: each usable value, and each reason a line cannot be
// kept, with the first script that has it. Empty values and the placeholder are not values.
function typedValues(scripts, name) {
  const usable = new Map();
  const refused = new Map();
  for (const { file, text } of scripts) {
    const typed = typedValue(text, name);
    if (!typed || typed.value === '' || typed.value === `YOUR_${name}`) continue;
    const problem = typed.problem || adoValueProblem(typed.value);
    const [seen, entry] = problem ? [refused, problem] : [usable, typed.value];
    if (!seen.has(entry)) seen.set(entry, file);
  }
  return { usable, refused };
}

// ADO values a person typed into the installed scripts, kept when the scripts are replaced. A value given
// by flag wins, then a usable recorded one; scripts that disagree are not guessed between. A typed value
// that is not kept, typed or recorded, is named with the reason. Returns the answers with the kept and given
// values.
function answersWithScriptValues(answers = {}, target, given = {}) {
  warnRefusedValues(answers);
  const scripts = [...installedScripts(target, 'code-platform/active'), ...installedScripts(target, 'trackers/active')];
  const found = {};
  for (const { key, flag, name } of ADO_VALUES) {
    const winner = given[key] || (usableAdoValue(answers[key]) ? answers[key] : null);
    const { usable, refused } = typedValues(scripts, name);
    const notKept = (file, why) => console.log(`  [WARN] The ${flag} value in ${file} was not kept: ${why}.`);
    for (const [problem, file] of refused) notKept(file, `it ${problem}`);
    if (winner) {
      for (const [value, file] of usable) if (value !== winner && value !== answers[key]) notKept(file, 'the recorded or given value wins');
    } else if (usable.size === 1) {
      [found[key]] = usable.keys();
    } else if (usable.size > 1) {
      const both = [...usable].map(([value, file]) => `"${value}" in ${file}`).join(', ');
      console.log(`  [WARN] The scripts disagree on ${flag}: ${both}. None was recorded: give ${flag}.`);
    }
  }
  return { ...answers, ...found, ...given };
}

// Says which recorded values are refused, so they are not written into the scripts.
function warnRefusedValues(answers = {}) {
  for (const { key, flag, name } of ADO_VALUES) {
    const problem = answers[key] && answers[key] !== `YOUR_${name}` && adoValueProblem(answers[key]);
    if (problem) console.log(`  [WARN] The recorded value of ${flag} ${problem}. It was left out of the scripts.`);
  }
}

module.exports = { installedTracker, installedCodePlatform, leftUnnamed, answersWithScriptValues };
