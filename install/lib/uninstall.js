'use strict';

// --uninstall: the installed folders go to a backup folder in the project, and the harness's own files in
// code-platform/ with them. A script of the person's own there stays.

const fs = require('node:fs');
const path = require('node:path');
const { entryAt, isLink } = require('./substitution.js');
const { recordIn } = require('./record.js');
const { filesBelow } = require('./payload.js');

const WHOLE = ['skills', 'agents', 'hooks', 'rules', 'trackers'];
const PLATFORM_DIRS = ['active', 'lib'];
const NAMED = 10;

const isFolder = (file) => Boolean(entryAt(file, fs.statSync)?.isDirectory());
const isInstalled = (target) => ['skills', 'hooks', 'agents'].some((d) => fs.existsSync(path.join(target, d)));

function printPlan(target) {
  console.log('  This will remove:');
  for (const d of WHOLE) console.log(`    - ${target}/${d}/`);
  console.log(`    - the harness's own files in ${target}/code-platform/`);
  console.log('\n  This will NOT remove:');
  console.log('    - settings.json (your hook configuration)');
  console.log('    - tasks/ files (your project data)\n');
}

// The names of every script the harness ships for a code platform, for an install with no record of its files.
function shippedNames(sourceDir) {
  const root = path.join(sourceDir, 'code-platform');
  return new Set(isFolder(root) ? filesBelow(root).map((file) => path.basename(file)) : []);
}

function removePlatformFiles(target, sourceDir, record) {
  const shipped = record.doubtful ? shippedNames(sourceDir) : new Set();
  for (const name of PLATFORM_DIRS) {
    const dir = path.join(target, 'code-platform', name);
    if (isLink(dir)) { fs.unlinkSync(dir); continue; }
    if (!isFolder(dir)) continue;
    const files = filesBelow(dir);
    const ours = files.filter((file) => record.lists(`code-platform/${name}/${file}`) || shipped.has(file));
    for (const file of ours) fs.unlinkSync(path.join(dir, ...file.split('/')));
    for (const file of files.filter((f) => !ours.includes(f))) console.log(`  Left in place: code-platform/${name}/${file} (not the harness's own)`);
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  }
  const root = path.join(target, 'code-platform');
  if (fs.readdirSync(root).length === 0) fs.rmdirSync(root);
}

// The files the backup takes away that the person made or edited, or null when nobody can tell.
function ownFiles(target, record) {
  if (record.doubtful) return null;
  return [...WHOLE, 'code-platform'].filter((d) => fs.existsSync(path.join(target, d)) && !isLink(path.join(target, d)))
    // A file where the harness has a folder is the person's.
    .flatMap((d) => (isFolder(path.join(target, d)) ? filesBelow(path.join(target, d)).map((file) => `${d}/${file}`) : WHOLE.includes(d) ? [d] : []))
    .filter((rel) => record.lists(rel) || !rel.startsWith('code-platform/')) // a script of their own there stays
    .filter((rel) => ['own', 'edited'].includes(record.stateOf(rel, fs.readFileSync(path.join(target, ...rel.split('/'))))));
}

function printBackup(backupDir, own, record) {
  console.log('');
  console.log(`  Backup saved to: ${backupDir}`);
  if (own === null) console.log('  This install has no record of who wrote its files: look in the backup for any of your own.');
  else if (own.length) {
    const more = own.length > NAMED ? ` and ${own.length - NAMED} more` : '';
    console.log(`  ${own.length} file${own.length === 1 ? '' : 's'} of your own or edited by you ${own.length === 1 ? 'is' : 'are'} in ${backupDir}: ${own.slice(0, NAMED).join(', ')}${more}`);
  }
  if (own !== null && [...record.files].some((rel) => rel !== 'settings.json' && !record.prints.has(rel))) console.log('  The manifest is from an older installer, so an edited harness file in there cannot be told from an unedited one.');
}

// Copies everything to the backup folder first and says where that is and what of the person's own is in there,
// before it removes anything.
function removeInstall(target, sourceDir) {
  const record = recordIn(target);
  const own = ownFiles(target, record);
  const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 15);
  const backupDir = path.join(path.dirname(target), `claude-code-harness-backup-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  const there = [...WHOLE, 'code-platform'].filter((d) => fs.existsSync(path.join(target, d)));
  for (const d of there) fs.cpSync(path.join(target, d), path.join(backupDir, d), { recursive: true });
  printBackup(backupDir, own, record);
  for (const d of there) {
    const src = path.join(target, d);
    if (WHOLE.includes(d) || isLink(src)) fs.rmSync(src, { recursive: true, force: true });
    else if (isFolder(src)) removePlatformFiles(target, sourceDir, record);
    else { console.log(`  Left in place: ${d} (a file, not the harness's folder)`); continue; }
    console.log(`  Removed: ${d}/${fs.existsSync(src) ? ' (the harness\'s own files)' : ''}`);
  }
  return backupDir;
}

module.exports = { isInstalled, printPlan, removeInstall };
