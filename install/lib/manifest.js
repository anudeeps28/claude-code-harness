'use strict';

// Reading and writing the manifest of an install, for the commands that change one.

const fs = require('node:fs');
const path = require('node:path');
const { migrateUpdateConfig, withoutLogin } = require('./source.js');

function fail(message) {
  console.error(`  Error: ${message}`);
  process.exit(1);
}

// The manifest of an install, in today's shape and with no login in its repo URL; `changed` when it had the
// older shape. A login is taken out of the file at once, so it goes even when the run then fails.
function readManifestOrExit(target, missing, { dryRun = false } = {}) {
  const file = path.join(target, '.harness-manifest.json');
  if (!fs.existsSync(file)) fail(missing);
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail(`Cannot parse .harness-manifest.json: ${e.message}`); }
  const { manifest, changed } = migrateUpdateConfig(raw);
  if (withoutLogin(raw) !== raw) {
    if (!dryRun) writeManifest(target, withoutLogin(raw));
    console.log(`  ${dryRun ? 'Would take' : 'Took'} the login out of the repo URL in .harness-manifest.json. If that file was ever committed, replace the token: it is still in the git history.`);
  }
  return { raw, changed, m: withoutLogin(manifest) };
}

const writeManifest = (target, manifest) => fs
  .writeFileSync(path.join(target, '.harness-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

module.exports = { fail, readManifestOrExit, writeManifest };
