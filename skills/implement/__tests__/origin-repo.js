'use strict';
// A home repo with a bare origin, the Feature worktree of Feature 1, and a second clone that moves
// origin's main, so the home repo's own main and origin/main stay old until something fetches
// (not a test file itself). Used by the catch-up and PR gate tests.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BRANCH = 'feature/1-x';

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}${r.stdout}`);
  return r.stdout.trim();
}

const identify = (dir) => {
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'core.autocrlf', 'false');
  git(dir, 'config', 'commit.gpgsign', 'false');
};

// Writes each file (a null content deletes it) and commits them as one commit.
function commit(dir, files, message = 'change') {
  for (const [file, content] of Object.entries(files)) {
    if (content === null) fs.rmSync(path.join(dir, file));
    else fs.writeFileSync(path.join(dir, file), content);
    git(dir, 'add', '-A', '--', file);
  }
  git(dir, 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
}

// `files` are on main before the Feature branch starts.
function originRepo(files = { 'app.txt': 'line 1\n' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catch-up-'));
  const home = path.join(root, 'shop');
  const bare = path.join(root, 'origin.git');
  const other = path.join(root, 'other');
  const wt = path.join(root, 'shop-f1');
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(root, 'init', '-q', '-b', 'main', home);
  identify(home);
  const start = commit(home, files, 'start');
  git(home, 'remote', 'add', 'origin', bare);
  git(home, 'push', '-q', 'origin', 'main');
  git(home, 'worktree', 'add', '-q', wt, '-b', BRANCH, 'main');
  git(root, 'clone', '-q', '-c', 'core.autocrlf=false', bare, other);
  identify(other);
  const state = path.join(home, 'tasks', 'features', '1');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'feature-state.md'), `# Feature state — 1\n\nfeature: 1\nbase: main\nfeature-branch: ${BRANCH}\n\n## Stories\n`);
  return { root, home, bare, other, wt, start };
}

// A commit on origin's main that the home repo has not fetched.
function advanceMain(r, files, message = 'main moved') {
  const sha = commit(r.other, files, message);
  git(r.other, 'push', '-q', 'origin', 'main');
  return sha;
}

module.exports = { BRANCH, git, commit, originRepo, advanceMain };
