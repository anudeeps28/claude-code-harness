'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { walk } = require('../../hooks/lib/walk.js');
const { isLink, throughLink } = require('./substitution.js');

const IS_WINDOWS = process.platform === 'win32';

// A linked file is replaced, never written through.
function unlinkIfLink(dest) {
  if (isLink(dest)) fs.unlinkSync(dest);
}

// Copies a source folder into `dest`, leaving every linked folder below `root` as it is.
function copyFolder(src, dest, root) {
  // A folder of the source whose place here is a link.
  const linkedPlace = (from, to) => isLink(to) && fs.statSync(from).isDirectory();
  if (linkedPlace(src, dest)) return;
  for (const f of walk(src, { match: () => true })) {
    const to = path.join(dest, path.relative(src, f));
    if (!throughLink(root, to)) unlinkIfLink(to);
  }
  fs.cpSync(src, dest, { recursive: true, force: true, filter: (from, to) => !linkedPlace(from, to) });
}

function copyDirsWithLog(srcRoot, destRoot, label, skipSet = null) {
  const installed = [];
  if (!fs.existsSync(srcRoot)) return installed;
  for (const entry of fs.readdirSync(srcRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (skipSet && skipSet.has(entry.name)) {
      console.log(`    Skipped:   ${label}/${entry.name} (enterprise-only)`);
      continue;
    }
    const destPath = path.join(destRoot, entry.name);
    const existed = fs.existsSync(destPath);
    console.log(`    ${existed ? 'Updating:  ' : 'Installing:'} ${label}/${entry.name}`);
    copyFolder(path.join(srcRoot, entry.name), destPath, destRoot);
    const files = walk(destPath, { match: () => true }).filter((f) => !throughLink(destRoot, f));
    for (const f of files) installed.push(`${label}/${path.relative(destRoot, f).split(path.sep).join('/')}`);
  }
  return installed;
}

function copyFilesWithLog(srcRoot, destRoot, nameRegex, label, filesOnly = false, skipSet = null) {
  const installed = [];
  if (!fs.existsSync(srcRoot)) return installed;
  for (const entry of fs.readdirSync(srcRoot, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (nameRegex && !nameRegex.test(entry.name)) continue;
    if (filesOnly && entry.isDirectory()) continue;
    if (skipSet && skipSet.has(entry.name)) {
      console.log(`    Skipped:   ${label}/${entry.name} (enterprise-only)`);
      continue;
    }
    const destPath = path.join(destRoot, entry.name);
    const existed = fs.existsSync(destPath);
    console.log(`    ${existed ? 'Updating:  ' : 'Installing:'} ${label}/${entry.name}`);
    unlinkIfLink(destPath);
    fs.copyFileSync(path.join(srcRoot, entry.name), destPath);
    installed.push(`${label}/${entry.name}`);
  }
  return installed;
}

function copyGlob(srcDir, destDir, regex, label) {
  const installed = [];
  if (!fs.existsSync(srcDir)) return installed;
  for (const name of fs.readdirSync(srcDir)) {
    if (!regex.test(name)) continue;
    const dest = path.join(destDir, name);
    unlinkIfLink(dest);
    fs.copyFileSync(path.join(srcDir, name), dest);
    if (label) installed.push(`${label}/${name}`);
  }
  return installed;
}

function copyTemplatesNoClobber(srcDir, destDir, label) {
  if (!fs.existsSync(srcDir)) return;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const destPath = path.join(destDir, entry.name);
    if (fs.existsSync(destPath)) {
      console.log(`    Skipped (exists): ${label}/${entry.name}`);
    } else {
      fs.copyFileSync(path.join(srcDir, entry.name), destPath);
      console.log(`    Created: ${label}/${entry.name}`);
    }
  }
}

// docs/self-check.md belongs to the project once it is there: it is written from the harness's seed only when
// nothing is at that path, and is never listed in the manifest, so no update or uninstall touches it. A source
// without the seed (an older pinned version) adds nothing.
function seedSelfCheck(projectDir, sourceDir) {
  const seed = path.join(sourceDir, 'skills', 'implement', 'templates', 'self-check.md');
  const dest = path.join(projectDir, 'docs', 'self-check.md');
  if (!fs.existsSync(seed)) return;
  if (hasSelfCheck(projectDir)) {
    const isFolder = fs.existsSync(dest) && fs.statSync(dest).isDirectory();
    console.log(isFolder
      ? '    Warning: docs/self-check.md is a folder, not a file; no self-check list was written.'
      : '    Skipped (exists): docs/self-check.md');
    return;
  }
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(seed, dest, fs.constants.COPYFILE_EXCL);
  } catch (e) {
    console.log(`    Warning: could not write docs/self-check.md: ${e.message}`);
    return;
  }
  const ignored = spawnSync('git', ['-C', projectDir, 'check-ignore', '-q', 'docs/self-check.md']).status === 0;
  console.log(ignored
    ? '    Created: docs/self-check.md (ignored by git, not committed)'
    : '    Created: docs/self-check.md (commit docs/self-check.md with your project)');
}

// Anything at that path counts, a dangling link included.
function hasSelfCheck(projectDir) {
  try { fs.lstatSync(path.join(projectDir, 'docs', 'self-check.md')); return true; } catch { return false; }
}

function chmodExecutables(dir) {
  if (IS_WINDOWS) return;
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.sh')) {
      try { fs.chmodSync(path.join(dir, name), 0o755); } catch { /* ignore */ }
    }
  }
}

// The harness's scripts are CommonJS. In an app whose package.json says "type": "module", Node reads every
// .js below it as an ES module and they crash on `require`. A package.json in the .claude folder with
// "type": "commonjs" is the nearest one to every harness script, so it wins. A file already there keeps
// its other keys; only "type" is set. A file that cannot be parsed is left alone and reported.
function ensureCommonJs(target) {
  const file = path.join(target, 'package.json');
  let pkg = {};
  if (fs.existsSync(file)) {
    try { pkg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
      console.log(`    Warning: ${file} is not valid JSON; harness scripts may not run in an ES-module app.`);
      return;
    }
    if (pkg && pkg.type === 'commonjs') return;
  }
  fs.writeFileSync(file, JSON.stringify({ ...pkg, type: 'commonjs' }, null, 2) + '\n', 'utf8');
  console.log('    Installed: package.json ("type": "commonjs", so harness scripts run in ES-module apps)');
}

module.exports = {
  copyDirsWithLog, copyFilesWithLog, copyGlob, copyTemplatesNoClobber, chmodExecutables, ensureCommonJs,
  seedSelfCheck, hasSelfCheck,
};
