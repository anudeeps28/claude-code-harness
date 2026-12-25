'use strict';

// Reading and writing the manifest of an install, for the commands that change one.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listedFiles } = require('./record.js');
const { DEFAULT_REPO_URL, NO_LOGIN_HELP, readUpdateLogin } = require('./repo-url.js');
const { migrateUpdateConfig } = require('./source.js');
const { isFile, isLink, throughLink } = require('./substitution.js');

const TRACKERS = ['github', 'ado', 'todoist', 'local'];
const CODE_PLATFORMS = ['github', 'azure-repos', 'none'];
const PACKS = ['solo', 'enterprise'];

function fail(message) {
  console.error(`  Error: ${message}`);
  process.exit(1);
}

/**
 * Why a manifest cannot be used, or null. Its values are used as folder names, and a project's manifest may come
 * from somebody else. The tracker and code platform may be missing or null (not known), and an old manifest may
 * have no pack.
 */
function manifestProblem(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return '.harness-manifest.json is not a manifest.';
  const known = [['tracker', TRACKERS, null], ['codePlatform', CODE_PLATFORMS, null], ['workflowPack', PACKS, undefined]];
  const bad = known.find(([key, values, unknown]) => ![...values, undefined, unknown].includes(manifest[key]));
  return bad ? `.harness-manifest.json: ${bad[0]} must be one of: ${bad[1].join(', ')}.` : null;
}

const unclearLogin = (target) => 'The repo URL in .harness-manifest.json may hold a login, and it is not clear which part, so it is not used or shown. '
  + `Set a new one in the harness folder: node install/install.js --update ${target === path.join(os.homedir(), '.claude') ? '--global' : `--project "${path.dirname(target)}"`} --repo-url <url>. ${NO_LOGIN_HELP}`;

// The files that hold the repo URL as an old installer wrote it (YOUR_HARNESS_REPO_PATH, in a skill): of those the
// harness installed, never through a link.
function filesHolding(target, manifest, text) {
  return [...new Set(listedFiles(manifest))]
    .map((rel) => path.join(target, ...rel.split('/')))
    .filter((file) => /\.md$/i.test(file) && !isLink(file) && !throughLink(target, file)
      && isFile(file) && fs.readFileSync(file, 'utf8').includes(text));
}

// Puts the clean text in place of the old one in the installed files, before anything copies them.
function takeLoginOut(target, manifest, replaced, dryRun) {
  for (const [old, clean] of replaced) {
    for (const file of filesHolding(target, manifest, old)) {
      if (!dryRun) fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split(old).join(clean), 'utf8');
      console.log(`  ${dryRun ? 'Would take' : 'Took'} the login out of ${path.relative(target, file).split(path.sep).join('/')}.`);
    }
  }
}

function sayManifestLogin({ dryRun, leaveManifest }) {
  console.log(`  ${leaveManifest ? 'The repo URL in .harness-manifest.json still holds a login: the file is a link or read-only, so take it out yourself.'
    : `${dryRun ? 'Would take' : 'Took'} the login out of the repo URL in .harness-manifest.json.`} If that file was ever committed, replace the token: it is still in the git history. Older snapshots in ~/.claude/.harness-backups may still hold it.`);
}

/**
 * The manifest of an install, in today's shape and with no login in it; `changed` when it had the older shape. A
 * login is taken out of the files at once, so it goes even when the run then fails. `newUrl` is a repo URL the
 * person gave now: it takes the place of one whose login is not clear.
 */
function readManifestOrExit(target, missing, { dryRun = false, newUrl = null } = {}) {
  const file = path.join(target, '.harness-manifest.json');
  if (!fs.existsSync(file)) fail(missing);
  let onDisk;
  try { onDisk = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail(`Cannot parse .harness-manifest.json: ${e.message}`); }
  const problem = manifestProblem(onDisk);
  if (problem) fail(problem);
  return withoutLogin(target, onDisk, { dryRun, newUrl });
}

function withoutLogin(target, onDisk, { dryRun, newUrl, leaveManifest = false }) {
  const { manifest, changed } = migrateUpdateConfig(onDisk);
  const login = readUpdateLogin(manifest.update);
  if (login.unclear && !newUrl) fail(unclearLogin(target));
  const replaced = login.unclear ? [[manifest.update.repoUrl, newUrl], ...login.replaced] : login.replaced;
  const update = login.unclear ? { ...login.update, repoUrl: newUrl } : login.update;
  const m = replaced.length ? { ...manifest, update } : manifest;
  const raw = replaced.length && !changed ? { ...onDisk, update } : onDisk;
  if (raw !== onDisk) {
    // The manifest last: it alone says what the login is, so a run that fails before this can be run again.
    takeLoginOut(target, onDisk, replaced, dryRun);
    if (!dryRun && !leaveManifest) writeManifest(target, raw);
    sayManifestLogin({ dryRun, leaveManifest });
  }
  return { raw, changed, m };
}

/**
 * Takes the login an old installer wrote out of an install, before its files are copied anywhere. Whatever else is
 * wrong with the manifest is no reason to stop. A manifest that is a link or read-only is left as it is with `careful`.
 */
function takeOldLogin(target, { dryRun = false, newUrl = DEFAULT_REPO_URL, careful = false } = {}) {
  const file = path.join(target, '.harness-manifest.json');
  let onDisk;
  try { onDisk = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return; }
  if (!onDisk || typeof onDisk !== 'object' || Array.isArray(onDisk)) return;
  withoutLogin(target, onDisk, { dryRun, newUrl, leaveManifest: careful && (isLink(file) || !isWritable(file)) });
}

const isWritable = (file) => {
  try { fs.accessSync(file, fs.constants.W_OK); return true; } catch { return false; }
};

const writeManifest = (target, manifest) => fs
  .writeFileSync(path.join(target, '.harness-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

module.exports = {
  TRACKERS, CODE_PLATFORMS, PACKS, fail, manifestProblem, unclearLogin, readManifestOrExit, takeOldLogin, isWritable, writeManifest,
};
