'use strict';

// Where the installer keeps things under ~/.claude: a snapshot of the install before each update
// (.harness-backups/, the newest few of each project) and the person's files it had to replace or remove
// (.harness-kept/, never cleaned up by the installer).

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SNAPSHOTS_PER_PROJECT = 3;
// Names the install a snapshot belongs to. A snapshot without it is from an older installer: never deleted,
// since nobody can tell whose it is.
const MARKER = '.harness-snapshot.json';

const homeFolder = (name) => path.join(os.homedir(), '.claude', name);
const timestamp = () => new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 15);

// One name for one install folder, however its path is typed.
function realTarget(target) {
  try { return fs.realpathSync.native(target); } catch { return path.resolve(target); }
}

// A folder name for the install: its project folder's name, and a hash that tells two of the same name apart.
function projectKey(target) {
  const real = realTarget(target);
  const name = path.basename(path.dirname(real)).replace(/[^\w.-]+/g, '-').slice(0, 40);
  return `${name || 'install'}-${crypto.createHash('sha256').update(real).digest('hex').slice(0, 8)}`;
}

// Makes a new folder named after the time, never one that is already there. What is kept can hold secrets, so the
// folder and those of ours above it are open to their owner only.
function newRunFolder(parent) {
  fs.mkdirSync(parent, { recursive: true });
  for (let dir = parent; path.basename(dir) !== '.claude' && path.dirname(dir) !== dir; dir = path.dirname(dir)) fs.chmodSync(dir, 0o700);
  const stamp = timestamp();
  for (let n = 1; ; n++) {
    const dir = path.join(parent, n === 1 ? stamp : `${stamp}-${n}`);
    try { fs.mkdirSync(dir, { mode: 0o700 }); return dir; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

function snapshotTarget(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8')).target; } catch { return null; }
}

function removeOldSnapshots(backups, target) {
  const mine = fs.readdirSync(backups, { withFileTypes: true })
    .filter((e) => e.isDirectory() && snapshotTarget(path.join(backups, e.name)) === target)
    .map((e) => e.name).sort();
  for (const name of mine.slice(0, -SNAPSHOTS_PER_PROJECT)) fs.rmSync(path.join(backups, name), { recursive: true, force: true });
}

// Copies the install's managed folders and settings, and the manifest given, before an update changes them.
function takeSnapshot({ target, roots, manifest }) {
  const backups = homeFolder('.harness-backups');
  const dir = newRunFolder(backups);
  for (const rel of roots) {
    fs.cpSync(path.join(target, ...rel.split('/')), path.join(dir, ...rel.split('/')), { recursive: true });
  }
  for (const file of ['settings.json', 'harness-roles.json']) {
    if (fs.existsSync(path.join(target, file))) fs.copyFileSync(path.join(target, file), path.join(dir, file));
  }
  fs.writeFileSync(path.join(dir, '.harness-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(dir, MARKER), JSON.stringify({ target: realTarget(target) }) + '\n', 'utf8');
  removeOldSnapshots(backups, realTarget(target));
  return dir;
}

// The command that puts a snapshot back. `/.` takes the manifest along, whose name starts with a dot.
const restoreCommand = (dir, target) => `cp -R "${dir}/." "${target}/" && rm "${target}/${MARKER}"`;

module.exports = { takeSnapshot, restoreCommand, newRunFolder, projectKey, homeFolder };
