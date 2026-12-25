#!/usr/bin/env node
// merged-worktrees.js — which worktrees may be offered for removal because their PR is merged. Read-only:
// it removes and changes nothing. The session-start cleanup in rules/git-worktrees.md runs it.
//
// Usage: merged-worktrees.js --home <dir> [--platform-dir <dir>]
//   --platform-dir holds get-merged-pr.sh (default: the installed code-platform/active).
//
// One line per worktree, none for the home folder:
//   offer: <path> on <branch>: PR #<n> merged
//   left: <path>: <why>
// Exit codes: 0 ok, 1 git could not list the worktrees, 2 usage error.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// ── the choice ───────────────────────────────────────────────────────

// facts = {path, branch, head, onOrigin, localOnly, feature: {fid, live, idleMinutes, prOpened}
// | null, lookup: {ok, prs, error}}, plus an optional behind: the merged heads that already hold `head`.
function decide(facts) {
  const left = (...why) => `left: ${facts.path}: ${why.join('; ')}`;
  const { feature, lookup, branch } = facts;
  if (feature && feature.live) return left(`Feature in progress (${feature.fid})`);
  if (!branch) return left('detached, with no Feature branch to follow');
  if (!lookup.ok) return left(`lookup failed: ${lookup.error}`);
  const behind = facts.behind || [];
  const pr = lookup.prs.find((p) => p.headSha === facts.head) || lookup.prs.find((p) => behind.includes(p.headSha));
  if (pr) return `offer: ${facts.path} on ${branch}: PR #${pr.number} merged`;
  if (lookup.prs.length) {
    return left(`PR #${lookup.prs[0].number} is merged, but there are commits made after the merged PR's head (or that head is not known here)`);
  }
  const why = ['no merged PR'];
  if (feature && !feature.prOpened) {
    why.push(`unfinished Feature, ${feature.idleMinutes === null ? 'no activity recorded' : `idle ${feature.idleMinutes}m`}`);
  }
  if (!facts.onOrigin && facts.localOnly > 0) why.push(`never pushed: ${facts.localOnly} commits are only on this computer`);
  return left(...why);
}

module.exports = { decide };

// ── gathering the facts ──────────────────────────────────────────────

const run = (command, args, cwd) => spawnSync(command, args, { cwd, encoding: 'utf8' });
const git = (cwd, args) => {
  const r = run('git', args, cwd);
  return { ok: r.status === 0, out: (r.stdout || '').trim() };
};

function samePath(a, b) {
  const norm = (x) => {
    let real = path.resolve(x);
    try { real = fs.realpathSync.native(real); } catch { /* gone from disk: compare as written */ }
    return process.platform === 'win32' ? real.toLowerCase() : real;
  };
  return norm(a) === norm(b);
}

function worktrees(home) {
  const r = git(home, ['worktree', 'list', '--porcelain']);
  if (!r.ok) return null;
  return r.out.split(/\r?\n\r?\n/).filter(Boolean).map((block) => {
    const value = (key) => (block.match(new RegExp(`^${key} (.*?)\\r?$`, 'm')) || [])[1];
    const ref = value('branch');
    return { path: value('worktree'), head: value('HEAD'), branch: ref ? ref.replace(/^refs\/heads\//, '') : null };
  });
}

// The Feature a worktree belongs to, and its branch. A Feature worktree is <repo>-f<fid> on
// feature/<fid>-...; a detached copy <repo>-f<fid>-<suffix> follows that Feature's branch.
function featureOf(tree, { repo, trees, home }) {
  const name = path.basename(tree.path);
  if (!name.startsWith(`${repo}-f`)) return { fid: null, branch: tree.branch };
  const rest = name.slice(repo.length + 2);
  if (tree.branch) return { fid: tree.branch.startsWith(`feature/${rest}-`) ? rest : null, branch: tree.branch };
  const branches = git(home, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/feature/']).out.split(/\r?\n/);
  const parts = rest.split('-');
  for (let n = parts.length - 1; n > 0; n--) {
    const fid = parts.slice(0, n).join('-');
    const own = branches.filter((b) => b.startsWith(`feature/${fid}-`));
    if (!own.length) continue;
    const main = trees.find((t) => path.basename(t.path) === `${repo}-f${fid}` && own.includes(t.branch));
    if (main) return { fid, branch: main.branch };
    return { fid, branch: own.length === 1 ? own[0] : null };
  }
  return { fid: null, branch: null };
}

function featureFacts(home, fid) {
  const script = path.join(__dirname, 'feature-state.js');
  const r = run(process.execPath, [script, 'live', '--feature', fid, '--root', home], home);
  const idle = (r.stdout || '').match(/(\d+)m\b/);
  let log = '';
  try { log = fs.readFileSync(path.join(home, 'tasks', 'features', fid, 'progress.log'), 'utf8'); } catch { /* none */ }
  // Only a clear "idle" (exit 1) counts as not live.
  return { fid, live: r.status !== 1, idleMinutes: idle ? Number(idle[1]) : null, prOpened: / event=pr-opened /.test(log) };
}

function defaultPlatformDir(home) {
  const installed = path.join(home, '.claude', 'code-platform', 'active');
  return fs.existsSync(installed) ? installed : path.join(__dirname, '..', '..', '..', 'code-platform', 'active');
}

// The merged PRs of a branch. Anything but a list of them is a failed lookup, never "none".
function lookupMerged(platformDir, home, branch) {
  const script = path.join(platformDir, 'get-merged-pr.sh').replace(/\\/g, '/');
  const r = run('bash', [script, branch], home);
  const failure = (text) => ({ ok: false, prs: [], error: String(text).replace(/\s+/g, ' ').trim().slice(0, 200) });
  if (r.error) return failure(r.error.message);
  if (r.status !== 0) {
    const lines = (r.stderr || '').split(/\r?\n/).filter(Boolean);
    return failure(lines.find((l) => l.includes('"error"')) || lines.pop() || `exit code ${r.status}`);
  }
  try {
    const prs = JSON.parse(r.stdout);
    return Array.isArray(prs) ? { ok: true, prs, error: '' } : failure('the answer is not a list');
  } catch {
    return failure('the answer is not JSON');
  }
}

function factsOf(tree, context) {
  const { home, platformDir } = context;
  const { fid, branch } = featureOf(tree, context);
  const feature = fid ? featureFacts(home, fid) : null;
  const detached = !tree.branch;
  // A scratch copy follows its Feature's branch; commits a tool made on the copy are thrown away with it.
  const head = detached && branch ? git(home, ['rev-parse', `refs/heads/${branch}`]).out : tree.head;
  const skip = !branch || (feature && feature.live);
  const lookup = skip ? { ok: true, prs: [], error: '' } : lookupMerged(platformDir, home, branch);
  const count = branch ? git(home, ['rev-list', '--count', `refs/heads/${branch}`, '--not', '--remotes=origin']).out : '';
  return {
    path: tree.path,
    branch,
    head,
    onOrigin: !!branch && git(home, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`]).ok,
    localOnly: Number(count) || 0,
    feature,
    lookup,
    behind: lookup.prs.map((p) => p.headSha).filter((sha) => git(home, ['merge-base', '--is-ancestor', head, sha]).ok),
  };
}

function usage() {
  process.stderr.write('usage: merged-worktrees.js --home <dir> [--platform-dir <dir>]\n');
  return 2;
}

function main(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--home', '--platform-dir'].includes(argv[i]) || argv[i + 1] === undefined) return usage();
    opts[argv[i].slice(2)] = argv[i + 1];
  }
  if (!opts.home) return usage();
  const home = path.resolve(opts.home);
  const trees = worktrees(home);
  if (!trees) {
    process.stderr.write(`cannot list the worktrees of ${home}\n`);
    return 1;
  }
  const context = {
    home,
    repo: path.basename(trees[0].path),
    trees,
    platformDir: path.resolve(opts['platform-dir'] || defaultPlatformDir(home)),
  };
  // git lists the main worktree first; neither it nor the folder --home names is ever offered.
  for (const tree of trees.slice(1).filter((t) => !samePath(t.path, home))) {
    process.stdout.write(`${decide(factsOf(tree, context))}\n`);
  }
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
