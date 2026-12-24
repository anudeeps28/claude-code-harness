'use strict';

// What the manifest says about who wrote a file. `installedFiles` lists the files the harness wrote and
// `fingerprints` holds the sha256 of each as it was written, so an edited one can be told from an untouched one.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MANIFEST = '.harness-manifest.json';
// The copy of settings.json made before it is written. The installer's own, so it has a fingerprint, but it is not
// one of the installed files.
const BACKUP = 'settings.json.bak';

// Line endings do not count: git may turn LF into CRLF in a committed install.
function fingerprint(content) {
  const text = Buffer.from(content).toString('latin1').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(text, 'latin1').digest('hex');
}

// A recorded path with forward slashes, or null when it is not a path inside the install.
function cleanPath(rel) {
  if (typeof rel !== 'string' || !rel) return null;
  const clean = rel.split('\\').join('/');
  return /^(\/|[a-z]:)/i.test(clean) || clean.split('/').some((part) => part === '..' || part === '') ? null : clean;
}

// The paths a manifest lists, whatever else it holds.
const listedFiles = (manifest) => (Array.isArray(manifest?.installedFiles) ? manifest.installedFiles : []).map(cleanPath).filter(Boolean);

// Whether a path lies in a folder the installer manages, or is a role roster. Nothing else is ever removed on the
// word of a manifest, which may come from somebody else.
const isManaged = (rel) => /^(skills|agents|hooks|rules|trackers|code-platform)\/./.test(rel) || /^harness-roles(\.new)?\.json$/.test(rel);

// The manifest's fingerprints by path, or null when it has none that hold: an older installer keeps the key
// but not its values up to date, which shows in `updatedAt`.
function fingerprintsOf(manifest) {
  const prints = manifest.fingerprints;
  if (!prints || typeof prints !== 'object' || manifest.fingerprintsAt !== manifest.updatedAt) return null;
  return new Map(Object.entries(prints).map(([rel, print]) => [cleanPath(rel), print]).filter(([rel]) => rel));
}

/**
 * Reads the record of a manifest, or of an install without one (null). `doubtful` means nothing it lists says who
 * wrote a file: a backfilled manifest lists what was found, and an install from before manifests has no list.
 */
function readRecord(manifest, { installed = false } = {}) {
  const prints = manifest ? fingerprintsOf(manifest) : null;
  const doubtful = manifest ? manifest.backfilled === true && !prints : installed;
  const files = new Set(doubtful ? [] : listedFiles(manifest));

  // own: the harness did not write it. doubt: nobody can tell, or whether it was edited.
  function stateOf(rel, content) {
    if (doubtful || (rel === BACKUP && manifest && !prints)) return 'doubt';
    if (rel === BACKUP) return prints?.get(BACKUP) === fingerprint(content) ? 'unchanged' : 'own';
    // An older --switch-tracker did not record the scripts it wrote.
    if (!files.has(rel)) return manifest && !prints && rel.startsWith('trackers/active/') ? 'doubt' : 'own';
    // An older installer listed it, and a tracker switch since recorded only its own scripts. Its settings.json holds
    // the person's settings too.
    if (!prints?.has(rel)) return prints && rel === 'settings.json' ? 'edited' : 'doubt';
    return fingerprint(content) === prints.get(rel) ? 'unchanged' : 'edited';
  }
  return { doubtful, files, prints: prints || new Map(), lists: (rel) => files.has(rel), stateOf };
}

// The record of the install in `target`, from the manifest on disk.
function recordIn(target) {
  let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(path.join(target, MANIFEST), 'utf8')); } catch { /* none, or unreadable */ }
  const installed = fs.existsSync(path.join(target, 'hooks', 'safety-check.js'));
  return readRecord(manifest && typeof manifest === 'object' ? manifest : null, { installed });
}

// The manifest with this list of files, and the fingerprints of those that have one.
function withFiles(manifest, files, prints, updatedAt) {
  const installedFiles = [...new Set(files)].sort();
  const fingerprints = Object.fromEntries([...installedFiles, BACKUP].filter((f) => prints.has(f)).map((f) => [f, prints.get(f)]));
  return { ...manifest, installedFiles, updatedAt, fingerprints, fingerprintsAt: updatedAt };
}

module.exports = { BACKUP, fingerprint, cleanPath, listedFiles, isManaged, readRecord, recordIn, withFiles };
