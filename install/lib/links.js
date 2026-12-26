'use strict';

// Which parts of an install are links: into the harness source (`npm run dogfood`) or to a folder of the
// person's own. Nothing is copied, removed or snapshotted through one.

const fs = require('node:fs');
const path = require('node:path');
const { isLink, throughLink } = require('./substitution.js');

// The dirs an install manages that a linked install (`npm run dogfood`, scripts/dogfood-links.js)
// may point back into the harness source.
const LINKABLE_DIRS = [
  'skills', 'agents', 'hooks', 'rules',
  'trackers/active', 'trackers/lib', 'code-platform/active', 'code-platform/lib',
];
const COPY_ROOTS = ['skills', 'agents', 'hooks', 'rules', 'trackers', 'code-platform'];

const inside = (target, rel) => path.join(target, ...rel.split('/'));

/**
 * The managed dirs of `target` reached through a symlink or junction, as relative paths. A linked dir
 * IS the source, so an update must never copy, prune or snapshot through it: that would rewrite or
 * delete the harness's own source files. Resolved by realpath, so a linked parent counts too.
 */
function linkedDirs(target) {
  const linked = new Set();
  let realTarget;
  try { realTarget = fs.realpathSync(target); } catch { return linked; }
  for (const rel of LINKABLE_DIRS) {
    let real;
    try { real = fs.realpathSync(inside(target, rel)); } catch { continue; }
    if (real !== inside(realTarget, rel)) linked.add(rel);
  }
  return linked;
}

function isUnderLinked(rel, linked) {
  for (const d of linked) if (rel === d || rel.startsWith(`${d}/`)) return true;
  return false;
}

// A link to a folder, or a dangling one with no file extension.
function isFolderLink(file) {
  if (!isLink(file)) return false;
  try { return fs.statSync(file).isDirectory(); } catch { return !path.extname(file); }
}

// The linked folders at any depth inside the roots that hold real copies, as relative paths. They are the
// person's own and are left as they are; the links of a dogfood install, in `linked`, are not among them.
function linkedInside(target, linked) {
  const below = (rel) => fs.readdirSync(inside(target, rel), { withFileTypes: true }).flatMap((e) => {
    const child = `${rel}/${e.name}`;
    if (linked.has(child)) return [];
    if (e.isDirectory()) return below(child);
    return isFolderLink(inside(target, child)) ? [child] : [];
  });
  return copiedRoots(target, linked).flatMap(below);
}

/**
 * The relative dirs of `target` that hold real copies: each copy root, or, when some of its children
 * are linked, only its children that are not. These are what an update may snapshot and scan.
 */
function copiedRoots(target, linked) {
  const roots = [];
  for (const top of COPY_ROOTS) {
    if (linked.has(top)) continue;
    const kids = LINKABLE_DIRS.filter((d) => d.startsWith(`${top}/`));
    if (kids.some((k) => linked.has(k))) roots.push(...kids.filter((k) => !linked.has(k)));
    else roots.push(top);
  }
  return roots.filter((rel) => fs.existsSync(inside(target, rel)));
}

// Whether an update leaves this path alone: it lies in a linked managed dir, or behind any other link.
const blockedForUpdate = (target, linked) => (rel) => isUnderLinked(rel, linked) || throughLink(target, inside(target, rel));

// The same for an install, which may write into a managed root that is itself a link (a ~/.claude/skills kept
// in a dotfiles folder), but never through a link below it.
function blockedForInstall(target) {
  return (rel) => {
    const depth = /^(trackers|code-platform)\//.test(rel) ? 2 : 1;
    const root = path.join(target, ...rel.split('/').slice(0, depth));
    return throughLink(root, inside(target, rel));
  };
}

module.exports = {
  LINKABLE_DIRS, linkedDirs, isUnderLinked, isFolderLink, linkedInside, copiedRoots, blockedForUpdate, blockedForInstall,
};
