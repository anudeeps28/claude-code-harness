'use strict';

// Whether two folders lie in worktrees of one git repository, read from .git without running git. Nothing a
// repository has committed can make it say yes: git never tracks a path named .git, and a worktree counts only when
// the repository itself points back at it.

const fs = require('node:fs');
const path = require('node:path');

const real = (file) => fs.realpathSync.native(file);
const hasGitPart = (file) => file.split(path.sep).some((part) => part.toLowerCase() === '.git');

// The nearest .git at or above a folder, or null.
function gitEntry(folder) {
  const entry = path.join(folder, '.git');
  if (fs.existsSync(entry)) return entry;
  const parent = path.dirname(folder);
  return parent === folder ? null : gitEntry(parent);
}

const readPath = (file, base) => path.resolve(base, fs.readFileSync(file, 'utf8').trim().replace(/^gitdir:\s*/, ''));

// The folder a repository's worktrees share, or null when there is none that both sides agree on.
function commonGitDir(folder) {
  const entry = gitEntry(folder);
  if (!entry) return null;
  if (fs.statSync(entry).isDirectory()) return real(entry);
  const own = real(readPath(entry, path.dirname(entry)));
  const common = real(readPath(path.join(own, 'commondir'), own));
  const pointsBack = real(readPath(path.join(own, 'gitdir'), own)) === real(entry);
  return pointsBack && path.dirname(own) === path.join(common, 'worktrees') ? common : null;
}

// Both paths are real ones. A folder in a .git folder is in no worktree, and what cannot be read is no proof.
function inSameRepository(a, b) {
  if (hasGitPart(a) || hasGitPart(b)) return false;
  try {
    const common = commonGitDir(a);
    return common !== null && common === commonGitDir(b);
  } catch { return false; }
}

module.exports = { hasGitPart, inSameRepository };
