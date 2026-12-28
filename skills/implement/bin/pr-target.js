#!/usr/bin/env node
// pr-target.js — which pull request takes the Feature's next push. It asks the code platform every time
// (get-branch-prs.sh) and never goes by the log. Read-only.
//
// Usage: node pr-target.js --feature <fid> [--root <home>] [--platform-dir <dir>]
//   --platform-dir holds get-branch-prs.sh (default: the installed code-platform/active).
//
// Prints one line:
//   push #<n>          that PR is open: push to it
//   new                there is none, or the last one is merged and a story is ahead: open a new PR
//   ask: closed #<n>   the last one was closed without a merge: nothing is pushed
//   ask: <why>         nothing is pushed: the platform cannot be asked, or nothing is left for a new PR
// Exit codes: 0 answered, 2 usage error.

const path = require('node:path');
const { readState } = require('./feature-state.js');
const { validId } = require('./questions.js');
const { ahead } = require('./build-over.js');
const { defaultPlatformDir, lookupPrs } = require('./platform-prs.js');

const newest = (prs) => [...prs].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.number - a.number)[0];

// An open PR wins, else the newest one counts.
function choose(prs, stories) {
  const open = newest(prs.filter((p) => p.state === 'open'));
  if (open) return `push #${open.number}`;
  const last = newest(prs);
  if (!last) return 'new';
  if (last.state !== 'merged') return `ask: closed #${last.number}`;
  return ahead(stories).length ? 'new' : `ask: PR #${last.number} is merged and no story is ahead of it`;
}

function answer(root, fid, platformDir) {
  const state = readState(root, fid);
  const branch = state && state.header['feature-branch'];
  if (!branch) return `ask: no feature branch is saved for Feature ${fid}`;
  const lookup = lookupPrs(platformDir, 'get-branch-prs.sh', root, branch);
  return lookup.ok ? choose(lookup.prs, state.stories) : `ask: the code platform could not be asked: ${lookup.error}`;
}

function main(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--feature', '--root', '--platform-dir'].includes(argv[i]) || argv[i + 1] === undefined) return usage();
    opts[argv[i].slice(2)] = argv[i + 1];
  }
  if (!validId(opts.feature)) return usage();
  const root = path.resolve(opts.root || '.');
  const platformDir = path.resolve(opts['platform-dir'] || defaultPlatformDir(root));
  try {
    process.stdout.write(`${answer(root, opts.feature, platformDir)}\n`);
  } catch (error) {
    process.stdout.write(`ask: ${error.message.replace(/\s+/g, ' ')}\n`);
  }
  return 0;
}

function usage() {
  process.stderr.write('usage: pr-target.js --feature <fid> [--root <home>] [--platform-dir <dir>]\n');
  return 2;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
