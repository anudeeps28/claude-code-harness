#!/usr/bin/env node
// self-check.js — which docs/self-check.md a run uses, and creates it when there is none.
//
// Usage: node self-check.js --work <dir> --home <dir>
//
// Prints one line (exit 0):
//   self-check: <path>                        the work folder's file, or a committed one in the home folder
//   self-check: <path> (not committed)        the file is not in its folder's HEAD
//   self-check: <path> (ignored by git, not committed)
//                                             git ignores docs/self-check.md: the home folder's file is used,
//                                             created there when there was none
//   created: <path>                           there was none: the seed, templates/self-check.md, copied into
//                                             the work folder
// Exit 1: the file could not be written, or a folder is at that path. Exit 2: usage error.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REL = path.join('docs', 'self-check.md');
const SEED = path.join(__dirname, '..', 'templates', 'self-check.md');
const USAGE = 'usage: self-check.js --work <dir> --home <dir>';

// The work folder's file wins, then the home folder's; with neither, one is created in the work folder.
function choose({ workPath, inWork, homePath, inHome }) {
  if (inWork) return { kind: 'work', path: workPath };
  if (inHome) return { kind: 'home', path: homePath };
  return { kind: 'create', path: workPath };
}

// `./` reads the path from `dir`, which may be a subfolder of its repository.
const isCommitted = (dir) => spawnSync('git', ['-C', dir, 'cat-file', '-e', 'HEAD:./docs/self-check.md']).status === 0;
const isIgnored = (dir) => spawnSync('git', ['-C', dir, 'check-ignore', '-q', './docs/self-check.md']).status === 0;

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !['work', 'home'].includes(name) || !argv[i + 1]) return null;
    flags[name] = argv[i + 1];
  }
  return flags.work && flags.home ? flags : null;
}

function isFolder(dir) {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}

function fail(code, message) {
  process.stderr.write(message + '\n');
  process.exit(code);
}

function create(target) {
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(SEED, target, fs.constants.COPYFILE_EXCL);
  } catch (e) {
    fail(1, `cannot create ${target}: ${e.message}`);
  }
}

function main(argv) {
  const flags = parseArgs(argv);
  if (!flags) fail(2, USAGE);
  for (const dir of [flags.work, flags.home]) if (!isFolder(dir)) fail(2, `not a folder: ${dir}`);
  const workPath = path.resolve(flags.work, REL);
  const homePath = path.resolve(flags.home, REL);
  for (const file of [workPath, homePath]) if (isFolder(file)) fail(1, `${file} is a folder, not a file`);
  const chosen = choose({ workPath, inWork: fs.existsSync(workPath), homePath, inHome: fs.existsSync(homePath) });
  const dir = chosen.kind === 'home' ? flags.home : flags.work;
  // An ignored file is never committed, and a work folder (a Feature's worktree) may be removed: keep it at home.
  if (!isCommitted(dir) && isIgnored(dir)) {
    if (!fs.existsSync(homePath)) create(homePath);
    process.stdout.write(`self-check: ${homePath} (ignored by git, not committed)\n`);
    return;
  }
  if (chosen.kind === 'create') {
    create(chosen.path);
    process.stdout.write(`created: ${chosen.path}\n`);
    return;
  }
  process.stdout.write(`self-check: ${chosen.path}${isCommitted(dir) ? '' : ' (not committed)'}\n`);
}

module.exports = { choose };

if (require.main === module) main(process.argv.slice(2));
