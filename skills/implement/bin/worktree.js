#!/usr/bin/env node
// worktree.js — the git side of a run, Feature or single story (F4 #45, #46; F72 #79). Only the orchestrator runs
// it. Its own commands (feature, scratch, ...) never force, delete a branch or reset. The `git`
// command runs a small fixed set of the run's own git commands (add, commit -F, restore, push -u
// origin <branch>) and refuses everything else; the safety hook judges it as the git command it runs.// Stories are built one after another on the Feature branch, so there is no story worktree, story
// merge or story removal.
//
// Usage:
//   feature --home <dir> --path <p> --branch <b> [--base main] [--carry-on]
//       Feature worktree: a sibling folder on a new branch from the base, so home stays on main.
//       Already there on that branch (a resumed run): reused. --carry-on (a story added to a Feature): with no
//       folder, the branch here, else the one on origin, else a new one of the same name from origin's base.
//   check-branch --path <p> --expect <b>
//   scratch --home <dir> --path <p> --from <ref>
//       A scratch copy (Prove it's, or the base branch's for a red test): a detached worktree at <ref> (no
//       branch). Refuses an existing path.
//   remove-scratch --home <dir> --path <p>
//       Removes it only when it is detached and clean: a broken line not put back is refused (exit 1).
//   catch-up --path <p> --branch <b> --base <base> --feature <fid> --root <home> [--answered] [--keep-uncommitted]
//       Fetches origin/<base> and merges it into the branch (--no-ff; never a rebase). Refuses a dirty tree.
//       `up-to-date`, or `merged <sha>: <n> commits came in`. A merge that brings something in saves
//       `recheck: due` in feature-state.md first; the run clears it once its checks pass. On a clash: one `clash: <place>` line per spot,
//       the common ancestor's, the branch's and the base's commit, and the merge is undone (exit 7). With
//       --answered, when an answered question of the Feature lists every place, the merge is left open (exit 6).
//       A merge of origin/<base> left open by a stopped run is undone and started again; any other is refused.
//       --keep-uncommitted (a paused build): a dirty tree is not refused; the base comes in and what was staged,
//       unstaged and untracked stays so (keep-uncommitted.js). Where the base clashes with the branch or with
//       that work, one `clash: <file>` line each and nothing changes (exit 7).
//       New, uncommitted lines in .gitleaksignore (staged too) are set aside for the merge and put back.
//   catch-up-finish --path <p> --branch <b> --base <base> --feature <fid> --root <home>
//       Commits the open merge once its clashes are resolved. Refuses a marker left in, any other changed or
//       staged file, an unresolved submodule and a clashing file left as git left it (stage it to keep it). Scans the merge; lines main already has are not reported (exit 8 a find, 9 a failed scan).
//   behind --path <p> --branch <b> --base <base>
//       Fetches and prints `behind: <n>`, counted on <b>; exit 0 only at 0, exit 1 when behind, when the fetch
//       fails or when there is no <b>, exit 5 when <b> is not the branch checked out.
//   git -- [-C <dir>] add [-N] -- <paths> | commit -F <file> | restore [--staged] [--worktree]
//        [--source=HEAD] -- <paths> | push -u origin <branch> [--scan-exempt <commit:file:kind:line>]...
//       One of those git commands (the story commit and staging, the restore, the push), retried when
//       another session holds a lock file. add and restore take named files only (no `.`, `..`, `:`
//       pathspec or folder, a tracked folder missing from disk included) and git reads each name literally,
//       so `[`, `*` and `?` are part of the name, never a pattern; push takes only the branch
//       checked out in the folder git runs in, never main, master, HEAD or a ref (so a feature/, implement/,
//       fix/ or chore/ branch of the run, or a --rework head). Any other command or flag: exit 2, "refused", git not run.
//       A push never takes submodule commits with it: only this repository is scanned.
//       A git failure exits 1 with git's message; a sign-in inside a remote's address is blanked in it.
//       commit and push are scanned with gitleaks first, when this computer has it (gitleaks.js): commit the
//       staged changes and the message file, push every commit origin does not have. A push also stops
//       (exit 8, each `place: '<commit>:<file>:<kind>:<line>'`, gitleaks' ignore line, quoted to paste) on
//       what only the branch's own `gitleaks:allow` comment, .gitleaksignore line or .gitleaks.toml hides
//       from the settings of origin's default branch, named in the message; each --scan-exempt names one such
//       find the person approved, and is printed back as a `not scanned for passwords:` line. A find prints commit, file, line and kind,
//       never the value, and nothing is committed or pushed (exit 8). A failed scan lets a commit through,
//       saying why, but not a push (exit 9). Without gitleaks both go through and say "not scanned ...".
//
// Output and exit codes:
//   0 ok
//   1 a git command failed (git's message printed)
//   2 usage error, or a git command refused
//   5 "branch-moved: ..." (contradiction: the run stops)
//   6 catch-up --answered: the merge is open, ready for the answered clashes to be carried out
//   7 catch-up: there is a clash without an answer; the merge was undone
//   8 the scan found a password or key; nothing was committed or pushed
//   9 the scan before a push, or of a merge being finished, failed; nothing was pushed or committed

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const gitleaks = require('./gitleaks.js');
const catchUp = require('./catch-up.js');

const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

// Another session's git command may hold a lock file for a moment (F73 #82): a lock-file failure is
// retried 3 times, 2 seconds apart. Only this machine's own `Unable to create '<path>.lock': File
// exists` counts; a line the remote printed (`remote: ...`) or any other "cannot lock ref" failure
// does not. Still locked: say which lock; this script never deletes one.
const LOCK_MESSAGE = /Unable to create '([^']*\.lock)': File exists/;
const RETRIES = 3;
const RETRY_WAIT_MS = 2000;

function lockHeld(stderr) {
  for (const line of (stderr || '').split(/\r?\n/)) {
    if (/^\s*remote:/.test(line)) continue;
    const m = line.match(LOCK_MESSAGE);
    if (m) return m[1];
  }
  return null;
}

function git(cwd, args) {
  let r;
  for (let attempt = 0; ; attempt++) {
    r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    const lock = r.status === 0 ? null : lockHeld(r.stderr);
    if (!lock) break;
    if (attempt === RETRIES) {
      die(1, `${lock} is held: another git command is running, or one stopped and left it; check that no other git process is running`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_WAIT_MS);
  }
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

function out(line) { process.stdout.write(line + '\n'); }
function die(code, message) {
  if (message) process.stderr.write(message + '\n');
  process.exit(code);
}
function must(r, what) {
  if (r.code !== 0) die(1, `${what} failed: ${r.err || r.out}`);
  return r;
}

function currentBranch(p) { return git(p, ['branch', '--show-current']).out; }

function branchMoved(p, expect) {
  const found = currentBranch(p);
  if (found === expect) return false;
  out(`branch-moved: ${p}: expected ${expect}, found ${found || '(detached)'}. Another session may be using this folder; the run stops.`);
  return true;
}

// True when `p` is itself the top of a git worktree, not merely a folder (perhaps inside another repo).
function isWorktreeRoot(p) {
  const top = git(p, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return false;
  const norm = (x) => { const r = fs.realpathSync.native(path.resolve(x)); return process.platform === 'win32' ? r.toLowerCase() : r; };
  try { return norm(top.out) === norm(p); } catch { return false; }
}

// A path that already exists is reused only when it is a worktree on the expected branch (a resumed
// run). Anything else is refused, never overwritten.
function existing(p, branch) {
  if (!isWorktreeRoot(p)) die(1, `${p} exists and is not a git worktree; move it away (nothing was changed), then run again`);
  if (currentBranch(p) !== branch) die(5, `branch-moved: ${p} exists but is not on ${branch}`);
  out(`reusing ${p} on ${branch}`);
  return 0;
}

const hasRef = (home, ref) => git(home, ['rev-parse', '-q', '--verify', ref]).code === 0;

// Asked of origin itself: this computer's copy of its branches may be old.
function onOrigin(home, branch) {
  const r = git(home, ['ls-remote', '--exit-code', 'origin', `refs/heads/${branch}`]);
  if (r.code !== 0 && r.code !== 2) die(1, `cannot ask origin for ${branch}: ${hideSignIn(r.err)}`);
  return r.code === 0;
}

function fetched(home, branch) {
  const ref = `refs/remotes/origin/${branch}`;
  const r = git(home, ['fetch', '-q', 'origin', `+refs/heads/${branch}:${ref}`]);
  if (r.code !== 0) die(1, `cannot fetch ${branch} from origin: ${hideSignIn(r.err)}`);
  return ref;
}

// A Feature that gets another story: the same branch name, from wherever the branch still is.
function carryOn(o) {
  // A folder deleted by hand is still registered, and git would refuse the add. This forgets that one entry;
  // where there is none, git refuses and nothing changes, so the result is not needed.
  git(o.home, ['worktree', 'remove', o.path]);
  let from = [o.path, o.branch];
  if (!hasRef(o.home, `refs/heads/${o.branch}`)) {
    const source = fetched(o.home, onOrigin(o.home, o.branch) ? o.branch : o.base || 'main');
    from = ['--no-track', '-b', o.branch, o.path, source];
  }
  must(git(o.home, ['worktree', 'add', ...from]), 'git worktree add');
  out(`created ${o.path} on ${o.branch}`);
  return 0;
}

function cmdFeature(o) {
  if (fs.existsSync(o.path)) return existing(o.path, o.branch);
  if (o.carryOn) return carryOn(o);
  must(git(o.home, ['worktree', 'add', o.path, '-b', o.branch, o.base || 'main']), 'git worktree add');
  out(`created ${o.path} on ${o.branch}`);
  return 0;
}

// A scratch copy: a detached worktree at <from>, so no branch is created. Prove it's (F6 #60) is at the
// Feature branch's commit, so a broken line or a tool's output never touches the Feature worktree; a red
// test's is at the base branch's.
function cmdScratch(o) {
  if (fs.existsSync(o.path)) die(1, `${o.path} already exists; remove it with remove-scratch first (nothing was changed)`);
  must(git(o.home, ['worktree', 'add', '--detach', o.path, o.from]), 'git worktree add --detach');
  out(`created scratch ${o.path} at ${git(o.path, ['rev-parse', 'HEAD']).out}`);
  return 0;
}

// Removed only when it is clean, which is the check that every broken line was put back. Output a
// tool made is committed on the detached HEAD first (never pushed, no branch: git collects it later).
function cmdRemoveScratch(o) {
  if (!isWorktreeRoot(o.path)) die(1, `${o.path} is not a git worktree; nothing was changed`);
  if (currentBranch(o.path) !== '') die(1, `${o.path} is on a branch, so it is not a scratch copy; nothing was changed`);
  const dirty = git(o.path, ['status', '--porcelain']).out;
  if (dirty) {
    out('not-clean: the scratch copy still has changes; put each broken line back (or commit tool output there) first:');
    for (const l of dirty.split('\n')) out(`  ${l}`);
    return 1;
  }
  must(git(o.home, ['worktree', 'remove', o.path]), 'git worktree remove');
  out(`removed scratch ${o.path}`);
  return 0;
}

const NEEDS = {
  feature: ['home', 'path', 'branch'],
  'check-branch': ['path', 'expect'],
  scratch: ['home', 'path', 'from'],
  'remove-scratch': ['home', 'path'],
  'catch-up': ['path', 'branch', 'base', 'feature', 'root'],
  'catch-up-finish': ['path', 'branch', 'base', 'feature', 'root'],
  behind: ['path', 'branch', 'base'],
};

// `git -- <args...>` runs only the run's own fixed shapes, each optionally preceded by `-C <dir>`:
//   add [-N] -- <paths>            commit -F <file>
//   restore [--staged] [--worktree] [--source=HEAD] -- <paths>
//   push -u origin <branch> [--scan-exempt <commit:file:kind:line>]...   (the checked-out branch; see pushableBranch)
// Everything else is refused (exit 2) before git runs, so this wrapper cannot carry a force push, a
// config override or any other command past the safety hook, which judges it as the git command it runs.
const REFUSED_FLAG = /^(--force(-with-lease|-if-includes)?(=.*)?|-f|\+.*|--mirror|--delete|-d|-c|--upload-pack(=.*)?|--receive-pack(=.*)?|--exec(=.*)?)$/;
const RESTORE_OPTS = new Set(['--staged', '--worktree', '--source=HEAD']);
// The script's own flag of a push, never handed to git.
const EXEMPT = '--scan-exempt';
// What --scan-exempt names: one find, by gitleaks' own ignore line, <commit>:<file>:<kind>:<line>.
const PLACE = /^[0-9a-f]{7,64}:[\s\S]+:[^:]+:[0-9]+$/;

// add and restore, and the look-up below, run with this: a name such as `app/[id]/page.tsx` or `*.txt`
// means that file, never every file the pattern would match.
const LITERAL = '--literal-pathspecs';

// A path for add/restore must name a file: not a pathspec that sweeps (`.`, `..`, `:/`, `:(magic)`)
// and not a folder, which would stage or restore everything under it. `base` is where git runs.
function broadPath(p, base) {
  if (p === '.' || p === '..' || p === ':/' || p.startsWith(':')) return `${p} is a pathspec that names more than a file`;
  try {
    if (fs.statSync(path.resolve(base, p)).isDirectory()) return `${p} is a folder; name the files in it`;
  } catch {
    // Not on disk: a deleted or new file, which git judges itself, unless git tracks files under it (a moved-away folder).
    const dir = p.replace(/\/+$/, '');
    if (git(base, [LITERAL, 'ls-files', '--', `${dir}/`]).out) return `${p} is a tracked folder; name the files in it`;
  }
  return null;
}

// A branch may be pushed only when it is the one checked out in the folder git runs in, and is not
// main, master, HEAD, a full ref, or a refspec (`:`, `@{`, `..`).
function pushableBranch(b, base) {
  if (!BRANCH_RE.test(b)) return `${b} is not a plain branch name`;
  if (['main', 'master', 'HEAD'].includes(b) || b.startsWith('refs/') || b.includes(':') || b.includes('@{') || b.includes('..')) {
    return `${b} is never pushed through this command`;
  }
  const here = currentBranch(base);
  if (here !== b) return `${b} is not the branch checked out in ${base} (${here || 'detached'}); only the checked-out branch is pushed`;
  return null;
}

function refusal(args) {
  let rest = args;
  let base = process.cwd();
  if (rest[0] === '-C') {
    if (!rest[1] || rest[1].startsWith('-')) return '-C needs a folder';
    base = path.resolve(base, rest[1]);
    rest = rest.slice(2);
  }
  const sub = rest[0];
  const dd = rest.indexOf('--');
  // Flags are looked for before `--` (after it everything is a path), and in every argument of a push.
  const scanned = sub === 'add' || sub === 'restore' ? rest.slice(0, dd === -1 ? rest.length : dd) : rest;
  const flag = scanned.find((a) => REFUSED_FLAG.test(a));
  if (flag) return `${flag} is never run through this command`;
  const shape = `git ${sub || '(nothing)'}${rest.slice(1, 2).length ? ' ' + rest[1] : ''} is not one of the run's own shapes (add [-N] -- <paths>, commit -F <file>, restore [--staged] [--worktree] [--source=HEAD] -- <paths>, push -u origin <branch> [--scan-exempt <commit:file:kind:line>])`;
  if (sub === 'add') {
    const opts = rest.slice(1, dd);
    if (!(dd !== -1 && rest.length > dd + 1 && opts.every((o) => o === '-N') && opts.length <= 1)) return shape;
    return rest.slice(dd + 1).map((p) => broadPath(p, base)).find(Boolean) || null;
  }
  if (sub === 'restore') {
    const opts = rest.slice(1, dd);
    if (!(dd !== -1 && rest.length > dd + 1 && opts.every((o) => RESTORE_OPTS.has(o)))) return shape;
    return rest.slice(dd + 1).map((p) => broadPath(p, base)).find(Boolean) || null;
  }
  if (sub === 'commit') return rest.length === 3 && rest[1] === '-F' && !rest[2].startsWith('-') ? null : shape;
  if (sub === 'push') {
    const tail = rest.slice(4);
    const exempted = tail.length % 2 === 0 && tail.every((a, i) => (i % 2 ? PLACE.test(a) : a === EXEMPT));
    if (!(rest[1] === '-u' && rest[2] === 'origin' && BRANCH_RE.test(rest[3] || '') && exempted)) return shape;
    return pushableBranch(rest[3], base);
  }
  return shape;
}

// The folder git runs in: the one -C names, else this one.
const folderOf = (args) => (args[0] === '-C' ? path.resolve(args[1]) : process.cwd());

// A sign-in inside a remote's address (scheme://user:token@host) is never printed.
const hideSignIn = (text) => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s'"]*@/gi, '$1***@');

// Control characters in a file name or a kind could rewrite what the person reads, so they are taken out.
const printable = (text) => String(text).replace(/[\x00-\x1f\x7f]+/g, ' '); // eslint-disable-line no-control-regex
// A value the person pastes into a command: one shell word whatever a file in the branch is called.
const shellWord = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;

function printFind(f) {
  out(`  find: commit ${f.commit || '(not committed yet)'}, file ${printable(f.file)} line ${f.line}, kind ${printable(f.kind)}`);
  if (f.ignore) out(`    ignore line: ${printable(f.ignore)}`);
}

function stopOnFind(result, what) {
  out(`password-found: ${what}`);
  for (const f of result.finds) printFind(f);
  process.exit(8);
}

function stopOnSwitchedOff(finds, settingsOf) {
  out('password-found: nothing was pushed');
  const settings = settingsOf ? `the gitleaks settings of ${settingsOf}` : 'gitleaks\' own default rules (origin has no default branch here)';
  out(`Reported under ${settings}; this branch's own gitleaks:allow comment, .gitleaksignore line or .gitleaks.toml hides them:`);
  for (const f of finds) {
    printFind(f);
    // With no ignore line a find cannot be named, so it cannot be exempted either.
    if (f.ignore) out(`    place: ${shellWord(printable(f.ignore))}`);
  }
  process.exit(8);
}

// The message file's finds. A message has no ignore line: the text is changed instead.
function messageScan(file) {
  if (!fs.existsSync(file)) return '';
  const result = gitleaks.scanText(file);
  if (result.state === 'found') {
    const finds = result.finds.map((f) => ({ line: f.line, kind: f.kind, file: 'commit message' }));
    stopOnFind({ ...result, finds }, 'nothing was committed');
  }
  return result.note;
}

// The scan before a commit or a push. Returns the lines to print once git has done its part.
function scanFirst(sub, rest, base) {
  const top = git(base, ['rev-parse', '--show-toplevel']);
  const dir = top.code === 0 ? path.resolve(top.out) : base;
  if (sub === 'commit') {
    const result = gitleaks.scanStaged(dir);
    if (result.state === 'found') stopOnFind(result, 'nothing was committed');
    const notes = [result.note, messageScan(path.resolve(base, rest[2]))];
    return [...new Set(notes.filter(Boolean))];
  }
  const branch = rest[3];
  const approved = new Set(rest.filter((_, i) => rest[i - 1] === EXEMPT));
  const count = git(dir, ['rev-list', '--count', branch, '--not', '--remotes=origin', '--']);
  const result = gitleaks.scanUnpushed(dir, branch);
  if (result.state === 'found') stopOnFind(result, 'nothing was pushed');
  if (result.state === 'failed') die(9, `${result.note}\nnothing was pushed`);
  const switchedOff = result.switchedOff || [];
  const unapproved = switchedOff.filter((f) => !approved.has(f.ignore));
  if (unapproved.length) stopOnSwitchedOff(unapproved, result.settingsOf);
  const scanned = count.code === 0 ? `${count.out} commits scanned, ` : '';
  const exempted = switchedOff.map((f) => `not scanned for passwords: ${printable(f.file)}:${f.line} in commit ${f.commit.slice(0, 7)} (kind ${printable(f.kind)}), switched off on this branch and approved by the person`);
  // Only a `clean` state means the commits were read; its note then says what part was left out.
  const counted = result.state === 'clean' ? `scanned for passwords: ${scanned}0 found` : '';
  return [counted, result.note, ...exempted].filter(Boolean);
}

// Arguments go to git as an array, never as shell text.
function cmdGit(args) {
  if (args.length === 0) die(2, 'usage: worktree.js git -- <git arguments...>');
  const why = refusal(args);
  if (why) die(2, `refused: ${why}`);
  const at = args[0] === '-C' ? 2 : 0;
  const rest = args.slice(at);
  const sub = rest[0];
  const notes = sub === 'commit' || sub === 'push' ? scanFirst(sub, rest, folderOf(args)) : [];
  // Submodule commits are in another repository, which no scan here reads, so a push never takes them along.
  const gitArgs = sub === 'push' ? [...args.slice(0, at), '-c', 'push.recurseSubmodules=no', ...rest.slice(0, 4)] : args;
  const r = git(process.cwd(), sub === 'add' || sub === 'restore' ? [LITERAL, ...gitArgs] : gitArgs);
  const shown = (text) => (sub === 'push' ? hideSignIn(text) : text);
  if (r.out) out(shown(r.out));
  if (r.code !== 0) die(1, shown(r.err) || `git ${sub} failed`);
  if (r.err) process.stderr.write(shown(r.err) + '\n');
  for (const note of notes) out(note);
  return 0;
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'git') {
    if (rest[0] !== '--') die(2, 'usage: worktree.js git -- <git arguments...>');
    process.exit(cmdGit(rest.slice(1)));
  }
  if (!NEEDS[command]) die(2, `usage: worktree.js ${Object.keys(NEEDS).join('|')}|git ... (see the header of this file)`);
  const flag = (of, name) => {
    if (command !== of || !rest.includes(name)) return false;
    rest.splice(rest.indexOf(name), 1);
    return true;
  };
  const o = {
    answered: flag('catch-up', '--answered'),
    keep: flag('catch-up', '--keep-uncommitted'),
    carryOn: flag('feature', '--carry-on'),
  };
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i].startsWith('--') || rest[i + 1] === undefined) die(2, `bad argument: ${rest[i]}`);
    o[rest[i].slice(2)] = rest[i + 1];
  }
  for (const k of NEEDS[command]) if (!o[k]) die(2, `--${k} is required for ${command}`);
  for (const k of ['branch', 'expect', 'from', 'base']) if (o[k] && !BRANCH_RE.test(o[k])) die(2, `bad branch name for --${k}: ${o[k]}`);
  const commands = {
    feature: cmdFeature,
    'check-branch': (x) => (branchMoved(x.path, x.expect) ? 5 : 0),
    scratch: cmdScratch, 'remove-scratch': cmdRemoveScratch,
    ...catchUp.commands({ git, out, die, branchMoved, stopOnFind, hideSignIn, printable }),
  };
  process.exit(commands[command](o));
}

main();
