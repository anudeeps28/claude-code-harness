'use strict';

// The files the installer writes outside the folders it manages: at the top of .claude and in the project. One of
// them may be a link, and a link in somebody else's project may lead anywhere. In a project install, one that
// leads outside the project stops the run before anything changes; one that stays inside is written through.
// A tasks/ that is a link to another worktree of the same repository is fine: worktrees share one.
// A global install is the person's own home, where such a link is theirs (a dotfiles folder).

const fs = require('node:fs');
const path = require('node:path');
const { isLink } = require('./substitution.js');
const { hasGitPart, inSameRepository } = require('./worktrees.js');

const MAX_LINKS = 40;

// Where writing to `file` would really write, the file and its folders existing or not.
function realPath(file, links = MAX_LINKS) {
  try { return fs.realpathSync.native(file); } catch { /* not there, or a dangling link */ }
  const parent = path.dirname(file);
  if (parent === file) return file;
  const real = path.join(realPath(parent, links), path.basename(file));
  return links > 0 && isLink(real) ? realPath(path.resolve(path.dirname(real), fs.readlinkSync(real)), links - 1) : real;
}

// The .git folder of a project is not a place for the installer's files, so it does not count as inside.
function isInside(folder, file) {
  const rel = path.relative(folder, file);
  return !hasGitPart(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * The links that would put a write to one of these files outside the project, as [link, where it leads], each named
 * once. `top` are names in .claude and `inProject` paths in the project. A .claude folder that is itself a link is
 * where the person put it, so it counts as part of the project.
 */
function leadOutside({ projectDir, target, top, inProject }) {
  const project = realPath(projectDir);
  const tasks = path.join(projectDir, 'tasks');
  const others = [target, ...(isLink(tasks) && inSameRepository(project, realPath(tasks)) ? [tasks] : [])].map((dir) => realPath(dir));
  const roots = [project, ...others.filter((dir) => !hasGitPart(dir))];
  const isOutside = (file) => !roots.some((root) => isInside(root, realPath(file)));
  // The first part of the path that leads outside: the link itself, not each file below it.
  const topmost = (file) => {
    const parts = path.relative(projectDir, file).split(path.sep);
    return parts.map((_, i) => path.join(projectDir, ...parts.slice(0, i + 1))).find(isOutside);
  };
  const links = [...top.map((name) => path.join(target, name)), ...inProject.map((rel) => path.join(projectDir, ...rel.split('/')))]
    .map(topmost).filter(Boolean);
  return [...new Set(links)].map((file) => [file, realPath(file)]);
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
