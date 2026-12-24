'use strict';

// The one way the installer overwrites or removes a file in an install. A file the person made or edited is
// copied to ~/.claude/.harness-kept/ first, and named; when that copy fails, the file is not touched.

const fs = require('node:fs');
const path = require('node:path');
const { fingerprint } = require('./record.js');
const { sameFile } = require('./payload.js');
const { homeFolder, newRunFolder, projectKey } = require('./snapshots.js');
const { entryAt, isLink } = require('./substitution.js');

const IS_WINDOWS = process.platform === 'win32';

/**
 * `record` says who wrote a file (record.js). With `dryRun` nothing is written, and the lines say what would be.
 * Returns the operations; `written` holds the fingerprint of every file written, by path.
 */
function createKeeper({ target, record, dryRun = false }) {
  const parent = path.join(homeFolder('.harness-kept'), projectKey(target));
  const written = new Map();
  const removed = new Set();
  const doubt = { copied: [], left: 0 };
  let folder = null;
  const at = (rel) => path.join(target, ...rel.split('/'));

  function copyAway(rel) {
    if (dryRun) return parent;
    try {
      folder = folder || newRunFolder(parent);
      const safe = path.join(folder, ...rel.split('/'));
      fs.mkdirSync(path.dirname(safe), { recursive: true });
      fs.copyFileSync(at(rel), safe, fs.constants.COPYFILE_EXCL);
      return safe;
    } catch (e) {
      throw new Error(`Could not keep a copy of ${rel} in ${parent}, so it was left as it is: ${e.message}`);
    }
  }

  // Copies a file to the safe place. A file nobody can place is counted for the one line of report().
  function keep(rel, state) {
    const safe = copyAway(rel);
    if (state === 'doubt') doubt.copied.push(rel);
    else console.log(dryRun ? `    Would keep your copy of ${rel} in ${safe}` : `    Kept your copy of ${rel}: ${safe}`);
  }

  // Keeps a file of the person's that is about to lose something, always by name.
  const keepCopy = (rel) => keep(rel, 'edited');

  function dropLink(rel, [would, did]) {
    console.log(`    ${dryRun ? would : did} a link: ${rel} (it points to ${fs.readlinkSync(at(rel))}, which is left as it is)`);
    if (!dryRun) fs.unlinkSync(at(rel));
  }

  // The recorded name of the file at `rel`: on a disk that ignores case, its name may differ in case.
  function recordedName(rel) {
    if (record.lists(rel)) return rel;
    return [...record.files].find((f) => f.toLowerCase() === rel.toLowerCase() && sameFile(at(f), at(rel))) || rel;
  }

  // Keeps what is at `rel` when the person made or edited it and it differs from `content`.
  function keepIfTheirs(rel, content) {
    const print = fingerprint(content);
    const now = fs.readFileSync(at(rel));
    if (fingerprint(now) === print) return;
    const state = record.stateOf(recordedName(rel), now);
    if (state !== 'unchanged') keep(rel, state);
  }

  function write(rel, content, mode) {
    const stat = entryAt(at(rel));
    if (stat?.isDirectory()) throw new Error(`${at(rel)} is a folder, and the harness has a file there. Move it, then run again.`);
    if (isLink(at(rel))) dropLink(rel, ['Would replace', 'Replaced']);
    else if (stat) keepIfTheirs(rel, content);
    written.set(rel, fingerprint(content));
    if (dryRun) return;
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), content);
    if (mode !== undefined && !IS_WINDOWS) fs.chmodSync(at(rel), mode);
  }

  // Removes a file the harness wrote, and the folders that leaves empty. Returns whether it was there.
  function remove(rel) {
    const stat = entryAt(at(rel));
    if (!stat || stat.isDirectory() || removed.has(rel)) return false;
    removed.add(rel);
    if (stat.isSymbolicLink()) { dropLink(rel, ['Would remove', 'Removed']); return true; }
    const state = record.stateOf(rel, fs.readFileSync(at(rel)));
    if (state !== 'unchanged') keep(rel, state === 'own' ? 'doubt' : state);
    if (dryRun) return true;
    fs.unlinkSync(at(rel));
    removeEmptyAbove(rel);
    return true;
  }

  function removeEmptyAbove(rel) {
    const parts = rel.split('/').slice(0, -1);
    for (; parts.length > 1; parts.pop()) {
      if (fs.readdirSync(at(parts.join('/'))).length > 0) return;
      fs.rmdirSync(at(parts.join('/')));
    }
  }

  // The one line about the files whose writer is not known. Says it once.
  function report() {
    const { copied, left } = doubt;
    if (!copied.length && !left) return;
    const roster = copied.includes('harness-roles.json') ? ', harness-roles.json among them' : '';
    console.log(`  This install has no record of who wrote some of its files.${copied.length
      ? ` ${dryRun ? 'Would first copy' : 'Copied'} ${copied.length} of them${roster} to ${folder || parent}${dryRun ? '' : ' before replacing or removing them'}.` : ''}${left
      ? ` Left in place: ${left} inside installed skills.` : ''}`);
    doubt.copied = [];
    doubt.left = 0;
  }

  return { record, dryRun, written, keepCopy, keepIfTheirs, write, remove, report, leaveInPlace: () => { doubt.left += 1; } };
}

module.exports = { createKeeper };
