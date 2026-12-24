'use strict';

// What is checked before a run changes anything: that no file it writes outside the managed folders is a link that
// leads out of the project, and that there is no folder where it writes a file, no file where it needs a
// folder, and no read-only file it has to write.

const fs = require('node:fs');
const path = require('node:path');
const { hasSelfCheck } = require('./copy.js');
const { fail, isWritable } = require('./manifest.js');
const { LINKABLE_DIRS } = require('./links.js');
const { entryAt, isLink } = require('./substitution.js');
const { leadOutside } = require('./top-files.js');

const TOP = ['settings.json', 'settings.json.bak', 'package.json', '.harness-manifest.json', 'harness-roles.json', 'harness-roles.new.json'];
// The files written through a link in their place, so what the link leads to has to be writable.
const WRITTEN_THROUGH = new Set(['settings.json', 'package.json', '.harness-manifest.json', '.gitignore']);
const TASK_FOLDERS = ['tasks', 'tasks/issues'];

// Whether the manifest says how the task list is kept. Until it does, an update moves tasks/todo.md aside.
function recordsMirror(target) {
  try { return 'trackerMirror' in JSON.parse(fs.readFileSync(path.join(target, '.harness-manifest.json'), 'utf8')); } catch { return true; }
}

const taskTemplates = (sourceDir) => ['templates/tasks', 'templates/tasks-solo']
  .flatMap((d) => fs.readdirSync(path.join(sourceDir, d), { withFileTypes: true }))
  .filter((e) => e.isFile()).map((e) => `tasks/${e.name}`);

/**
 * What a run of this kind (`install`, `update`, `switch` or `backfill`) writes outside the managed folders: `top` in
 * .claude, `files` and `folders` in the project.
 */
function writesOf(kind, { target, projectDir, sourceDir, interactive }) {
  if (kind === 'backfill') return { top: ['.harness-manifest.json'], files: [], folders: [] };
  if (kind === 'switch') return { top: ['.harness-manifest.json'], files: ['tasks/tracker-config.md'], folders: TASK_FOLDERS };
  const files = ['.gitignore', ...(hasSelfCheck(projectDir) ? [] : ['docs/self-check.md'])];
  if (kind === 'update') {
    const movesTodo = !recordsMirror(target) && fs.existsSync(path.join(projectDir, 'tasks', 'todo.md'));
    return { top: TOP, files, folders: movesTodo ? ['tasks'] : [] };
  }
  return {
    top: TOP,
    files: [...files, ...taskTemplates(sourceDir), ...(interactive ? ['CONTEXT.md', 'docs/adr'] : [])],
    folders: [...TASK_FOLDERS, 'tasks/stories', '.claude/learnings'],
  };
}

// The first thing of the wrong kind at or above `file`, below `root`, as a message; null when there is none.
function wrongKind(root, file, isFolder) {
  const parts = path.relative(root, file).split(path.sep);
  for (let n = 1; n <= parts.length; n++) {
    const at = path.join(root, ...parts.slice(0, n));
    const stat = entryAt(at, fs.statSync);
    if (!stat) return null;
    const wantsFolder = n < parts.length || isFolder;
    if (wantsFolder && !stat.isDirectory()) return `${at} is a file, and the harness has a folder there. Move it, then run again.`;
    if (!wantsFolder && stat.isDirectory()) return `${at} is a folder, and the harness has a file there. Move it, then run again.`;
    if (!wantsFolder && (!isLink(at) || WRITTEN_THROUGH.has(path.relative(root, at).replace(/^\.claude[\\/]/, ''))) && !isWritable(at)) return `${at} cannot be written: it is read-only. Change that, then run again.`;
  }
  return null;
}

// The problem with the first of these files of the managed folders that cannot be put in place, or null.
function misplaced(target, rels) {
  for (const rel of rels) {
    const problem = wrongKind(path.dirname(target), path.join(target, ...rel.split('/')), false);
    if (problem) return problem;
  }
  return null;
}

// Stops the run, with nothing changed, on the first problem outside the managed folders.
function checkBeforeRun(kind, { mode, target, projectDir, sourceDir, interactive }) {
  const inProject = mode === 'project';
  const writes = inProject ? writesOf(kind, { target, projectDir, sourceDir, interactive })
    : { top: kind === 'install' || kind === 'update' ? TOP : ['.harness-manifest.json'], files: [], folders: [] };
  const problem = misplaced(target, writes.top)
    || LINKABLE_DIRS.map((d) => wrongKind(path.dirname(target), path.join(target, ...d.split('/')), true)).find(Boolean) || (inProject ? [
    // A folder where a task file or the self-check list belongs is skipped and said, as is docs/ being a file.
    ...writes.files.filter((f) => f === '.gitignore').map((f) => wrongKind(projectDir, path.join(projectDir, f), false)),
    ...writes.folders.map((f) => wrongKind(projectDir, path.join(projectDir, ...f.split('/')), true)),
  ].find(Boolean) : null);
  if (problem) fail(problem);
  if (!inProject) return;

  // settings.json.bak is the installer's own: a link there is replaced, never written through.
  const outside = leadOutside({
    projectDir, target, top: writes.top.filter((name) => name !== 'settings.json.bak'), inProject: [...writes.files, ...writes.folders],
  });
  if (!outside.length) return;
  const tasks = outside.some(([file]) => file === path.join(projectDir, 'tasks'))
    ? '\n  A tasks/ link may lead only to the tasks/ folder of another worktree of this repository.' : '';
  fail(`these are links that lead outside the project, so nothing was changed:\n${outside
    .map(([file, to]) => `    ${file} -> ${to}`).join('\n')}\n  Replace each with a real file or folder, or remove it, then run again.${tasks}`);
}

module.exports = { checkBeforeRun, misplaced };
