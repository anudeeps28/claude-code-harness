'use strict';

// The files the installer writes outside the folders it manages: at the top of .claude and in the project. One of
// them may be a link, and a link in somebody else's project may lead anywhere. In a project install, one that
// leads outside the project stops the run before anything changes; one that stays inside is written through.
// A global install is the person's own home, where such a link is theirs (a dotfiles folder).

const fs = require('node:fs');
const path = require('node:path');
const { isLink } = require('./substitution.js');

const MAX_LINKS = 40;

// Where writing to `file` would really write, the file and its folders existing or not.
function realPath(file, links = MAX_LINKS) {
  try { return fs.realpathSync.native(file); } catch { /* not there, or a dangling link */ }
  const parent = path.dirname(file);
  if (parent === file) return file;
  const real = path.join(realPath(parent, links), path.basename(file));
  return links > 0 && isLink(real) ? realPath(path.resolve(path.dirname(real), fs.readlinkSync(real)), links - 1) : real;
}

function isInside(folder, file) {
  const rel = path.relative(folder, file);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * The files among these that a write would put outside the project, as [file, where it leads]. `top` are names in
 * .claude and `inProject` paths in the project. A .claude folder that
 * is itself a link is where the person put it, so it counts as part of the project.
 */
function leadOutside({ projectDir, target, top, inProject }) {
  const roots = [realPath(projectDir), realPath(target)];
  return [...top.map((name) => path.join(target, name)), ...inProject.map((rel) => path.join(projectDir, ...rel.split('/')))]
    .map((file) => [file, realPath(file)])
    .filter(([, real]) => !roots.some((root) => isInside(root, real)));
}

// Writes a file of the installer's own making: a link in its place goes, and what it points to is left as it is.
function writeOwn(file, content) {
  if (isLink(file)) {
    fs.unlinkSync(file);
    console.log(`  Replaced a link: ${path.basename(file)} (what it pointed to is left as it is)`);
  }
  fs.writeFileSync(file, content);
}

module.exports = { leadOutside, writeOwn };
