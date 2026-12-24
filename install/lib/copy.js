'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { walk } = require('../../hooks/lib/walk.js');

// Every file below the named folders of `root`, as paths from it with forward slashes.
function listFiles(root, dirs) {
  return dirs.flatMap((dir) => walk(path.join(root, dir)))
    .map((file) => path.relative(root, file).split(path.sep).join('/'));
}

// Copies each template that is not there yet. Returns the files that hold nothing but the template, new or not:
// the ones whose placeholders may be filled in.
function copyTemplatesNoClobber(srcDir, destDir, label) {
  if (!fs.existsSync(srcDir)) return [];
  return fs.readdirSync(srcDir, { withFileTypes: true }).filter((e) => e.isFile()).flatMap(({ name }) => {
    const src = path.join(srcDir, name);
    const dest = path.join(destDir, name);
    if (fs.existsSync(dest) && !fs.statSync(dest).isFile()) {
      console.log(`    Skipped (a folder is there): ${label}/${name}`);
      return [];
    }
    if (fs.existsSync(dest)) {
      console.log(`    Skipped (exists): ${label}/${name}`);
      return fs.readFileSync(src).equals(fs.readFileSync(dest)) ? [dest] : [];
    }
    fs.copyFileSync(src, dest);
    console.log(`    Created: ${label}/${name}`);
    return [dest];
  });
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

// The harness's scripts are CommonJS. In an app whose package.json says "type": "module", Node reads every
// .js below it as an ES module and they crash on `require`. A package.json in the .claude folder with
// "type": "commonjs" is the nearest one to every harness script, so it wins. A file already there keeps
// its other keys; only "type" is set, after a copy is kept when it had another. A file that holds no object is
// left alone and reported.
function ensureCommonJs(target, keeper) {
  const file = path.join(target, 'package.json');
  let pkg = {};
  if (fs.existsSync(file)) {
    try { pkg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { pkg = null; }
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
      console.log(`    Warning: ${file} does not hold a JSON object; harness scripts may not run in an ES-module app.`);
      return;
    }
    if (pkg.type === 'commonjs') return;
    if (pkg.type !== undefined) keeper.keepCopy('package.json');
  }
  if (keeper.dryRun) return;
  fs.writeFileSync(file, JSON.stringify({ ...pkg, type: 'commonjs' }, null, 2) + '\n', 'utf8');
  console.log('    Installed: package.json ("type": "commonjs", so harness scripts run in ES-module apps)');
}

module.exports = {
  listFiles, copyTemplatesNoClobber, ensureCommonJs, seedSelfCheck, hasSelfCheck,
};
