'use strict';

// The files one version of the harness installs, and putting them in place.

const fs = require('node:fs');
const path = require('node:path');
const { isLink, isSubstituted, substituteText } = require('./substitution.js');

// Agents only the enterprise pack's skills spawn. The story-understand / -pr
// agents are NOT here: /implement (in both packs) spawns them by name, so
// skipping them in solo left it pointing at agents that were never installed.
const ENTERPRISE_ONLY_AGENTS = new Set([
  'sprint-plan-gap-analyzer.md',
  'sprint-plan-docs-reader.md',
  'sprint-plan-tracker-reader.md',
]);

// Skills that only exist in the enterprise pack: /sprint-plan spawns the
// enterprise-only agents above and cannot work in a solo install.
const ENTERPRISE_ONLY_SKILLS = new Set([
  'sprint-plan',
]);

const ROSTER = 'harness-roles.json';
const NEW_ROSTER = 'harness-roles.new.json';
const NOTHING_SKIPPED = new Set();

// Every file below a folder, as paths with forward slashes. An unreadable folder throws: a list cut short
// would make the files missing from it look retired.
function filesBelow(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return filesBelow(dir, child);
    return e.isFile() ? [child] : [];
  }).sort();
}

// The files directly in `from` that match, to be installed in `to`. `shown` is the name a run prints for them.
function flatFolder(sourceDir, from, to, regex, { mode, shown = true } = {}) {
  const dir = path.join(sourceDir, ...from.split('/'));
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && regex.test(e.name))
    .map((e) => ({ rel: `${to}/${e.name}`, src: path.join(dir, e.name), mode, shown: shown ? `${to}/${e.name}` : null }));
}

function skillFiles(sourceDir) {
  const dir = path.join(sourceDir, 'skills');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory())
    .flatMap((e) => filesBelow(path.join(dir, e.name)).map((file) => ({
      rel: `skills/${e.name}/${file}`, src: path.join(dir, e.name, ...file.split('/')), shown: `skills/${e.name}`,
    })));
}

// The chosen adapter's scripts, runnable, and what they share.
const adapterFiles = (sourceDir, kind, name) => [
  ...flatFolder(sourceDir, `${kind}/${name}`, `${kind}/active`, /\.sh$/, { mode: 0o755, shown: false }),
  ...flatFolder(sourceDir, `${kind}/lib`, `${kind}/lib`, /\.sh$/, { shown: false }),
];

// Every file these choices install from `sourceDir`, but for the role roster (placeRoster).
function harnessFiles({ sourceDir, workflowPack, tracker, codePlatform }) {
  const solo = workflowPack === 'solo';
  const skip = solo ? new Set([...ENTERPRISE_ONLY_SKILLS].map((s) => `skills/${s}`)
    .concat([...ENTERPRISE_ONLY_AGENTS].map((a) => `agents/${a}`))) : NOTHING_SKIPPED;
  const all = [
    ...skillFiles(sourceDir),
    ...adapterFiles(sourceDir, 'trackers', tracker || 'github'),
    ...adapterFiles(sourceDir, 'code-platform', codePlatform || 'none'),
    ...flatFolder(sourceDir, 'agents', 'agents', /\.md$/),
    ...flatFolder(sourceDir, 'hooks', 'hooks', /./),
    ...flatFolder(sourceDir, 'hooks/lib', 'hooks/lib', /\.js$/, { shown: false }),
    ...flatFolder(sourceDir, 'rules', 'rules', /\.md$/),
  ];
  return { files: all.filter((f) => !skip.has(f.shown)), skipped: [...new Set(all.map((f) => f.shown))].filter((s) => skip.has(s)) };
}

// The bytes the installer writes for a source file: its placeholders filled in when it is a file that has them.
function filledContent(src, subs) {
  const raw = fs.readFileSync(src);
  if (!isSubstituted(src)) return raw;
  const text = raw.toString('utf8');
  const filled = substituteText(src, text, subs);
  return filled === text ? raw : Buffer.from(filled, 'utf8');
}

// Whether both paths lead to one file: a linked install, or a name that differs only in case.
function sameFile(a, b) {
  try {
    const [x, y] = [fs.statSync(a, { bigint: true }), fs.statSync(b, { bigint: true })];
    return x.dev === y.dev && x.ino === y.ino;
  } catch { return false; }
}

// Writes the files, but for those `blocked` names. Returns the paths written.
function placeFiles({ target, files, skipped = [], subs, keeper, blocked }) {
  const at = (rel) => path.join(target, ...rel.split('/'));
  const going = files.filter(({ rel }) => !blocked(rel));
  if (!keeper.dryRun) {
    for (const name of skipped) console.log(`    Skipped:   ${name} (enterprise-only)`);
    for (const name of new Set(going.map((f) => f.shown).filter(Boolean))) {
      console.log(`    ${fs.existsSync(at(name)) ? 'Updating:  ' : 'Installing:'} ${name}`);
    }
  }
  for (const { rel, src, mode } of going) keeper.write(rel, filledContent(src, subs), mode ?? fs.statSync(src).mode & 0o777);
  return going.map((f) => f.rel);
}

const formatOf = (text) => { try { return JSON.parse(text).schemaVersion; } catch { return null; } };

/**
 * The role roster is there to be edited. An edited one (or a link in its place) stays, with the new one beside it,
 * unless this version cannot read its format. Returns the paths written, and the fingerprint to keep on record for
 * an edited one, so the next update still knows it was edited.
 */
function placeRoster({ target, sourceDir, workflowPack, keeper }) {
  const src = path.join(sourceDir, 'templates', `harness-roles.${workflowPack}.json`);
  if (!fs.existsSync(src)) return { files: [], kept: null };
  const content = fs.readFileSync(src);
  const file = path.join(target, ROSTER);
  if (!isTheirs(file, content, keeper.record)) {
    keeper.write(ROSTER, content);
    if (!keeper.dryRun) console.log(`    Installed: ${ROSTER}`);
    return { files: [ROSTER], kept: null };
  }
  keeper.write(NEW_ROSTER, content);
  console.log(`    ${keeper.dryRun ? 'Would keep' : 'Kept'} your ${ROSTER}, and ${keeper.dryRun ? 'write' : 'wrote'} the new one beside it: ${NEW_ROSTER}`);
  return { files: [ROSTER, NEW_ROSTER], kept: keeper.record.prints.get(ROSTER) || null };
}

function isTheirs(file, content, record) {
  if (isLink(file)) return true;
  if (!fs.existsSync(file)) return false;
  const now = fs.readFileSync(file);
  if (now.equals(content) || record.stateOf(ROSTER, now) !== 'edited') return false;
  const format = formatOf(now);
  return format === null || format === formatOf(content);
}

module.exports = {
  ENTERPRISE_ONLY_AGENTS, ENTERPRISE_ONLY_SKILLS, ROSTER, NEW_ROSTER,
  harnessFiles, adapterFiles, filesBelow, sameFile, placeFiles, placeRoster, filledContent,
};
