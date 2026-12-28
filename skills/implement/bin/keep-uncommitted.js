// keep-uncommitted.js — private helper of catch-up.js: `catch-up --keep-uncommitted` brings origin's base into
// a Feature folder that holds uncommitted work, which stays staged, unstaged or untracked as it was.
//
// Why no work can be lost: nothing is stashed or reset. The index and the folder are each first saved as a
// commit under refs/harness/kept/<branch>/, and the merges with the new base are worked out in a throwaway detached
// worktree (any git version does that), which touches neither; a clash stops there. Only then are the changes written: the folder (read-tree refuses to
// write over a file that changed meanwhile), the index (one atomic update), the branch ref last.
// If the process dies half-way, HEAD has not moved, the saved commits are still there, and running the same
// command again finishes: what was already written merges as the same change on both sides.
// On a failure, only what this run wrote is put back, and the saved commits are kept and named.
// The run that finishes removes the saved commits of this branch: one whose work is not all in the folder
// any more is moved to refs/harness/left/ and named, never thrown away.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const MAX_OUTPUT = 256 * 1024 * 1024;

// git, with a failure thrown; `ok` lists the other exit codes the caller reads itself.
function run(cwd, args, { index, input, ok = [] } = {}) {
  const env = index ? { ...process.env, GIT_INDEX_FILE: index } : process.env;
  const r = spawnSync('git', args, { cwd, env, input, encoding: 'utf8', maxBuffer: MAX_OUTPUT });
  if (r.status !== 0 && !ok.includes(r.status)) throw new Error(`git ${args[0]} failed: ${(r.stderr || '').trim()}`);
  return { code: r.status, out: r.stdout || '' };
}
const text = (cwd, args, options) => run(cwd, args, options).out.trim();
const zList = (cwd, args) => run(cwd, args).out.split('\0').filter(Boolean);

// git's own merge of two commits, in the throwaway worktree `work`: {tree, clashes: [file]}. No hook and no
// recorded resolution of this computer takes part.
const PLAIN = ['-c', 'core.hooksPath=/dev/null', '-c', 'rerere.enabled=false', '-c', 'merge.conflictStyle=merge'];
function mergeTree(work, ours, theirs) {
  empty(work, ours);
  const r = run(work, [...PLAIN, 'merge', '--no-ff', '--no-commit', '--no-stat', theirs], { ok: [1] });
  if (r.code === 0) return { tree: text(work, ['write-tree']), clashes: [] };
  const files = zList(work, ['diff', '--name-only', '-z', '--diff-filter=U']);
  if (!files.length) throw new Error('git merge failed in the scratch copy');
  return { tree: null, clashes: files };
}

// The scratch copy holds nothing of anyone's, so it is reset and cleaned freely.
function empty(work, commit) {
  run(work, [...PLAIN, 'reset', '-q', '--hard', commit]);
  run(work, ['clean', '-q', '-f', '-d', '-x']);
}

// Runs `use` with a scratch worktree at `head`, and takes it away again.
function withScratch(dir, temp, head, use) {
  const work = path.join(temp, 'merge');
  run(dir, [...PLAIN, 'worktree', 'add', '-q', '--detach', work, head]);
  try {
    return use(work);
  } finally {
    empty(work, head);
    run(dir, ['worktree', 'remove', work]);
  }
}

function commitTree(dir, tree, parents, message) {
  const sign = text(dir, ['config', '--bool', 'commit.gpgsign'], { ok: [1] }) === 'true' ? ['-S'] : [];
  return text(dir, ['commit-tree', ...sign, tree, ...parents.flatMap((p) => ['-p', p]), '-m', message]);
}

// {path: {mode, id} or null} of each side for every path that differs between two trees.
function changes(dir, from, to) {
  const list = zList(dir, ['diff-tree', '-r', '-z', '--no-renames', from, to]);
  const side = (mode, id) => (/^0+$/.test(mode) ? null : { mode, id });
  return list.filter((_, i) => i % 2 === 0).map((meta, i) => {
    const [oldMode, newMode, oldId, newId] = meta.slice(1).split(' ');
    return { file: list[i * 2 + 1], was: side(oldMode, oldId), made: side(newMode, newId) };
  });
}

const onDisk = (dir, file) => {
  try { return fs.lstatSync(path.join(dir, file)); } catch { return null; } // nothing there
};

// Files git does not track (ignored ones) that the incoming files would write over.
function inTheWay(dir, folderTree, added) {
  const tracked = (file) => text(dir, ['--literal-pathspecs', 'ls-tree', folderTree, '--', file]) !== '';
  return added.filter((file) => {
    const parts = file.split('/');
    return parts.some((_, i) => {
      const at = parts.slice(0, i + 1).join('/');
      const stat = onDisk(dir, at);
      return Boolean(stat) && (i === parts.length - 1 || !stat.isDirectory()) && !tracked(at);
    });
  });
}

// The index and the folder as trees and commits. `temp` is an index of their own, left matching the folder.
function snapshot(dir, head, temp) {
  if (zList(dir, ['ls-files', '-u', '-z']).length) throw new Error('the folder holds unresolved files; resolve them first');
  const real = path.resolve(dir, text(dir, ['rev-parse', '--git-path', 'index']));
  const saved = path.join(temp, 'index-before');
  const index = path.join(temp, 'index');
  fs.copyFileSync(real, saved);
  fs.copyFileSync(real, index);
  const staged = text(dir, ['write-tree']);
  run(dir, ['add', '-A'], { index });
  const folder = text(dir, ['write-tree'], { index });
  const commit = (tree, what) => commitTree(dir, tree, [head], `harness: uncommitted work, ${what}`);
  return { real, saved, index, staged, folder, stagedCommit: commit(staged, 'staged'), folderCommit: commit(folder, 'folder') };
}

const keptRefs = (branch) => `refs/harness/kept/${branch}`;

// The commits earlier runs of this branch saved: [{ref, name: 'staged' | 'folder', commit}].
function earlier(dir, branch) {
  return text(dir, ['for-each-ref', '--format=%(refname) %(objectname)', keptRefs(branch)]).split('\n').filter(Boolean)
    .map((line) => {
      const [ref, commit] = line.split(' ');
      return { ref, name: ref.slice(ref.lastIndexOf('/') + 1), commit };
    });
}

// Which of those hold work that `now` ({staged, folder}: {tree, parent}) does not: merging one into it
// would change it, or clash. Nothing is touched.
function notIn(dir, work, saved, now) {
  return saved.filter(({ name, commit }) => {
    const { tree, parent } = now[name];
    return mergeTree(work, commitTree(dir, tree, [parent], 'harness: the folder now'), commit).tree !== tree;
  });
}

// Takes the earlier saved commits away, once the job they were saved for is finished.
function clearKept(dir, out, saved, left) {
  for (const s of saved) {
    if (left.includes(s)) {
      const to = s.ref.replace('refs/harness/kept/', 'refs/harness/left/');
      run(dir, ['update-ref', to, s.commit]);
      out(`saved work that is not all in the folder any more stays: git show ${to} (to remove it once it is not needed: git update-ref -d ${to})`);
    }
    run(dir, ['update-ref', '-d', s.ref]);
  }
}

// Clearing comes after the job is done, so a failure is a warning and never says the job was not done.
function cleared(out, clear) {
  try {
    clear();
  } catch (error) {
    out(`warn: the saved copy could not be cleared, the next run clears it: ${error.message}`);
  }
}

// What the merge would give, or the files that clash. Nothing is touched.
function plan(dir, o, { head, theirs }, before, work) {
  const branch = mergeTree(work, head, theirs);
  if (branch.clashes.length) return { clashes: branch.clashes };
  const merged = commitTree(dir, branch.tree, [head, theirs], `chore: merge origin/${o.base} into ${o.branch}`);
  const staged = mergeTree(work, merged, before.stagedCommit);
  const folder = mergeTree(work, merged, before.folderCommit);
  const clashes = [...staged.clashes, ...folder.clashes];
  if (clashes.length) return { clashes };
  const written = changes(dir, before.folder, folder.tree);
  const hidden = inTheWay(dir, before.folder, written.filter((c) => !c.was).map((c) => c.file));
  if (hidden.length) return { clashes: hidden };
  const saved = earlier(dir, o.branch);
  const now = { staged: { tree: staged.tree, parent: merged }, folder: { tree: folder.tree, parent: merged } };
  return { clashes: [], merged, staged: staged.tree, folder: folder.tree, written, saved, left: notIn(dir, work, saved, now) };
}

function writeIndex(dir, from, to) {
  const lines = changes(dir, from, to)
    .sort((a, b) => Number(Boolean(a.made)) - Number(Boolean(b.made)))
    .map((c) => `${c.made ? `${c.made.mode} ${c.made.id}` : `0 ${'0'.repeat(c.was.id.length)}`}\t${c.file}\0`);
  if (lines.length) run(dir, ['update-index', '-z', '--index-info'], { input: lines.join('') });
}

// Puts back what this run wrote, and nothing it did not: returns the files that hold something else.
function putBack(dir, before, written) {
  const holds = (file) => (onDisk(dir, file) ? text(dir, ['hash-object', '--', file], { ok: [128] }) : null);
  const left = [];
  const restore = [];
  for (const { file, was, made } of written) {
    const now = holds(file);
    if (now === (was ? was.id : null)) continue;
    if (now !== null && (!made || now !== made.id)) left.push(file);
    else if (was) restore.push(file);
    else fs.rmSync(path.join(dir, file), { force: true });
  }
  run(dir, ['read-tree', before.folder], { index: before.index });
  if (restore.length) run(dir, ['checkout-index', '-f', '-z', '--stdin'], { index: before.index, input: restore.map((f) => `${f}\0`).join('') });
  return left;
}

// Why git would not write over a file it was told not to look at, and the way out; '' when none is.
function markedHint(dir, written) {
  const files = new Set(written.map((c) => c.file));
  return zList(dir, ['ls-files', '-v', '-z']).map((entry) => [entry[0], entry.slice(2)])
    .filter(([tag, file]) => files.has(file) && (tag === 'S' || tag !== tag.toUpperCase()))
    .map(([tag, file]) => {
      const mark = tag.toUpperCase() === 'S' ? 'skip-worktree' : 'assume-unchanged';
      return `\n${file} is marked ${mark}, so git cannot merge it: run \`git update-index --no-${mark} -- "${file}"\` in the folder, then run this again`;
    }).join('');
}

function write(dir, o, { head }, before, got) {
  try {
    run(dir, ['read-tree', '-m', '-u', before.folder, got.folder], { index: before.index });
    writeIndex(dir, before.staged, got.staged);
    run(dir, ['update-ref', '-m', `catch-up: merge origin/${o.base}`, `refs/heads/${o.branch}`, got.merged, head]);
  } catch (error) {
    fs.copyFileSync(before.saved, before.real);
    const hint = markedHint(dir, got.written);
    const left = putBack(dir, before, got.written);
    throw new Error(`${error.message}${hint}${left.length ? `\nnot put back, changed by someone else or half-written: ${left.join(', ')}` : ''}`);
  }
}

// The merge itself, with the work saved first; returns the exit code. `state.where` names the saved commits.
function merge({ out, printable, recheckDue }, { dir, o, commits, temp, state }) {
  const before = snapshot(dir, commits.head, temp);
  const got = withScratch(dir, temp, commits.head, (work) => plan(dir, o, commits, before, work));
  if (got.clashes.length) {
    for (const file of new Set(got.clashes)) out(`clash: ${printable(file)}`);
    out(`nothing was changed: origin/${o.base} clashes with this branch or its uncommitted work`);
    return 7;
  }
  const kept = `${keptRefs(o.branch)}/${Date.now()}-${process.pid}`;
  run(dir, ['update-ref', `${kept}/staged`, before.stagedCommit]);
  run(dir, ['update-ref', `${kept}/folder`, before.folderCommit]);
  state.where = `\nthe uncommitted work as it was: git show ${kept}/staged and ${kept}/folder`;
  recheckDue(o);
  write(dir, o, commits, before, got);
  out(`merged ${got.merged}: ${commits.incoming} commits came in; the uncommitted work is as it was`);
  cleared(out, () => {
    for (const name of ['staged', 'folder']) run(dir, ['update-ref', '-d', `${kept}/${name}`]);
    clearKept(dir, out, got.saved, got.left);
  });
  return 0;
}

// Runs `use` with a temp folder that is gone afterwards, also when `fail` ends the process.
function withTemp(use) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'catch-up-keep-'));
  // die ends the process, which skips every `finally`.
  const drop = () => fs.rmSync(temp, { recursive: true, force: true });
  try {
    return use(temp, drop);
  } finally {
    drop();
  }
}

// Returns mergeBase(dir, o, commits): the exit code.
function keepingMerge(helpers) {
  return (dir, o, commits) => withTemp((temp, drop) => {
    const state = { where: '' };
    try {
      return merge(helpers, { dir, o, commits, temp, state });
    } catch (error) {
      drop();
      return helpers.die(1, `nothing was merged: ${error.message}${state.where}`);
    }
  });
}

// Nothing is left to merge, but an earlier run may have died, or failed to clear, after it moved the branch.
function finishKept({ out }, dir, o) {
  const saved = earlier(dir, o.branch);
  if (!saved.length) return;
  withTemp((temp) => cleared(out, () => {
    const head = text(dir, ['rev-parse', 'HEAD']);
    const before = snapshot(dir, head, temp);
    const now = { staged: { tree: before.staged, parent: head }, folder: { tree: before.folder, parent: head } };
    clearKept(dir, out, saved, withScratch(dir, temp, head, (work) => notIn(dir, work, saved, now)));
  }));
}

module.exports = { keepingMerge, finishKept };
