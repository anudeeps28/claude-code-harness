'use strict';

// --switch-tracker: another tracker's scripts in trackers/active/, and the project's task files moved along.

const fs = require('node:fs');
const path = require('node:path');
const { answersWithScriptValues } = require('./adapters.js');
const { createKeeper } = require('./keeper.js');
const { linkedDirs, blockedForUpdate } = require('./links.js');
const { fail, readManifestOrExit, writeManifest } = require('./manifest.js');
const { noteMissingAdoValues } = require('./notices.js');
const { adapterFiles, placeFiles } = require('./payload.js');
const { fingerprint, readRecord, withFiles } = require('./record.js');
const { normalizeUpdateConfig, resolveSource } = require('./source.js');
const { isLink, subsFromManifest, substituteText } = require('./substitution.js');

// Fills the values into the PR scripts, which a tracker switch leaves in place. Only the harness's own are touched.
// An edited one keeps its old fingerprint, so it still counts as edited. Returns the new fingerprints.
function fillPlatformScripts({ target, m, sourceDir, keeper, blocked }) {
  const { record } = keeper;
  const prints = new Map();
  if (m.codePlatform === null) return prints;
  const subs = subsFromManifest(m, target);
  for (const { rel } of adapterFiles(sourceDir, 'code-platform', m.codePlatform || 'none')) {
    const file = path.join(target, ...rel.split('/'));
    if (!rel.startsWith('code-platform/active/') || !(record.doubtful || record.lists(rel)) || blocked(rel)) continue;
    if (isLink(file) || !fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const filled = substituteText(file, text, subs);
    if (filled === text) continue;
    const untouched = record.stateOf(rel, text) === 'unchanged';
    keeper.write(rel, filled);
    if (untouched) prints.set(rel, fingerprint(filled));
  }
  return prints;
}

// Replaces the harness's scripts in trackers/active/ (and refreshes trackers/lib/) with those of another tracker.
// Returns the manifest with the files it now has.
function switchAdapter({ target, tracker, m, sourceDir, keeper }) {
  const { record } = keeper;
  const linked = linkedDirs(target);
  const blocked = blockedForUpdate(target, linked);
  const files = adapterFiles(sourceDir, 'trackers', tracker);
  const placed = placeFiles({ target, files, subs: subsFromManifest(m, target), keeper, blocked });
  const inActive = (rel) => rel.startsWith('trackers/active/');
  // The PR scripts an old install has here are not the tracker's; the next update moves them.
  const old = [...record.files].filter((rel) => inActive(rel) && !/-pr-/.test(rel) && !placed.includes(rel) && !blocked(rel));
  for (const rel of old) keeper.remove(rel);
  console.log(`  ${keeper.dryRun ? 'Would copy' : 'Copied'} ${tracker} adapter scripts to trackers/active/`);
  const filled = fillPlatformScripts({ target, m, sourceDir, keeper, blocked });
  // A list of what was found stays one: adding real entries to it would make the person's files look installed.
  if (record.doubtful) return m;
  const kept = [...record.files].filter((rel) => !old.includes(rel));
  const written = placed.map((rel) => [rel, keeper.written.get(rel)]);
  return withFiles(m, [...kept, ...placed], new Map([...record.prints, ...written, ...filled]), m.updatedAt);
}

function openSwitchSource(target, tracker, m) {
  // A linked trackers/active is the source: removing and writing its files would change the source.
  if (linkedDirs(target).has('trackers/active')) {
    fail(`${path.join(target, 'trackers', 'active')} is a link into the harness source, so it was left as it is. Remove the link (the link only, not what it points to), then switch again.`);
  }
  let src;
  try { src = resolveSource(normalizeUpdateConfig(m.update)); } catch (e) { fail(e.message); }
  const dir = path.join(src.dir, 'trackers', tracker);
  if (fs.existsSync(dir)) return src;
  src.cleanup();
  return fail(`Tracker adapter source not found at ${dir}`);
}

function switchFiles(target, tracker, m, record, dryRun) {
  const src = openSwitchSource(target, tracker, m);
  const keeper = createKeeper({ target, record, dryRun });
  try {
    return switchAdapter({ target, tracker, m, sourceDir: src.dir, keeper });
  } finally {
    keeper.report();
    src.cleanup();
  }
}

function runSwitchTracker(target, tracker, { adoValues = {}, dryRun = false } = {}) {
  const VALID_TRACKERS = new Set(['github', 'todoist', 'ado', 'local', 'none']);
  if (!VALID_TRACKERS.has(tracker)) fail(`Invalid tracker "${tracker}". Choose: github, todoist, ado, local, none`);
  const { raw, m } = readManifestOrExit(target, 'No .harness-manifest.json found. Run the installer first.', { dryRun });

  // Before the old scripts go: the values typed into them.
  const filled = { ...m, answers: answersWithScriptValues(m.answers, target, adoValues) };
  const switched = tracker === 'none' ? filled : switchFiles(target, tracker, filled, readRecord(raw), dryRun);
  if (dryRun) {
    console.log(`  Dry run: --switch-tracker would change the tracker from ${m.tracker || '(none)'} to ${tracker}. Nothing was written.`);
    return;
  }

  const updatedAt = new Date().toISOString();
  const result = {
    ...switched,
    tracker: tracker === 'none' ? null : tracker,
    // Switching to local clears mirror; switching to external preserves it
    ...(tracker === 'local' ? { trackerMirror: false } : {}),
    updatedAt,
    // The fingerprints hold for this version of the manifest, unless they did not hold before.
    ...(switched.fingerprints && switched.fingerprintsAt === switched.updatedAt ? { fingerprintsAt: updatedAt } : {}),
  };
  writeManifest(target, result);
  console.log(`  Tracker switched: ${m.tracker || '(none)'} → ${tracker}`);
  noteMissingAdoValues(result);
  moveTasksToTracker(path.dirname(target), tracker);
}

// D25: mode-switch reuses archive flow — archive old todo.md for assisted conversion
function moveTasksToTracker(projectRoot, tracker) {
  const todoPath = path.join(projectRoot, 'tasks', 'todo.md');
  const backupPath = path.join(projectRoot, 'tasks', 'todo-manual-backup.md');
  if (fs.existsSync(todoPath) && !fs.existsSync(backupPath)) {
    fs.renameSync(todoPath, backupPath);
    console.log('  Archived: tasks/todo.md → tasks/todo-manual-backup.md');
    console.log('  Use /sync-tracker --import-backup to convert items to the new tracker.');
  }

  // Create tasks/issues/ for local mode
  if (tracker === 'local') {
    fs.mkdirSync(path.join(projectRoot, 'tasks', 'issues'), { recursive: true });
    console.log('  Created: tasks/issues/');
  }

  const trackerConfigPath = path.join(projectRoot, 'tasks', 'tracker-config.md');
  if (!fs.existsSync(trackerConfigPath)) return;
  try {
    const label = tracker === 'todoist' ? 'Todoist' : tracker === 'ado' ? 'ADO' : tracker === 'local' ? 'Local' : 'GitHub';
    const content = fs.readFileSync(trackerConfigPath, 'utf8').replace(/\*\*Type:\*\*\s*\[?[^\]\n]*/i, `**Type:** ${label}`);
    fs.writeFileSync(trackerConfigPath, content, 'utf8');
    console.log('  Updated tasks/tracker-config.md');
  } catch { /* non-critical */ }
}

module.exports = { runSwitchTracker };
