// @ts-check
// Finds the two pushes safety-check.js always blocks: a push to main/master, and a force push.
// It reads a command the way a shell splits it, so only the push's own arguments are judged.
// Text inside quotes or $(...) that mentions a push is read as a command too.

const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const GIT_TIMEOUT_MS = 2000;
// How many times quoted text is read as a command inside quoted text.
const MAX_DEPTH = 8;
const MAIN_BRANCHES = ['main', 'master'];
const OPERATOR_RE = /^(&&|\|\||[;&|()\n\r])/;
const REDIRECT_RE = /^([<>]&(\d+|-)|&>>?|>>?[|&]?|<+)/;
const GIT_RE = /(^|[/\\!=])git(\.exe)?$/i;
// Words that may stand before the command's own name.
const LEAD_RE = /^([A-Za-z_]\w*=.*|then|do|else|elif|if|while|!|\{|time|command|builtin)$/;
const CD_RE = /^(cd|chdir|pushd|popd|set-location)$/i;
const HOME_RE = /^(~|\$HOME|\$\{HOME\})(?=$|[/\\])/;
// A refspec that asks git for the branch that is checked out.
const CURRENT_BRANCH_RE = /^(\$\(|`)\s*git\s+(branch\s+--show-current|rev-parse\s+--abbrev-ref\s+HEAD)\s*[)`]$/;

// `$(...)` or backticks starting at `i`, or '' when there is none or it is never closed.
function substitutionAt(text, i) {
  if (text[i] === '`') {
    const end = text.indexOf('`', i + 1);
    return end < 0 ? '' : text.slice(i, end + 1);
  }
  if (!text.startsWith('$(', i) || text.lastIndexOf(')') < i) return '';
  let depth = 0;
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '(') depth++;
    if (text[j] === ')' && --depth === 0) return text.slice(i, j + 1);
  }
  return '';
}

// The quoted string that opens at `i`: what it holds and where it closes, or null when it never does.
function quotedAt(text, i) {
  const quote = text[i];
  let inner = '';
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === quote) return { inner, end: j };
    if (quote === '"' && text[j] === '\\' && text[j + 1] === '"') j++;
    inner += text[j];
  }
  return null;
}

// Splits shell text into segments: the words of one command, and the operator that ends it.
// Redirections and comments are left out. A quote that is never closed is an ordinary character.
// A parenthesis is kept even with no words, as it opens or closes a subshell.
function segments(text) {
  const found = [];
  let words = [];
  let word = null;
  let dropNext = false; // the next word is a redirection's target
  const add = (s) => { word = (word || '') + s; };
  const endWord = () => {
    if (word === null) return;
    if (!dropNext) words.push(word);
    dropNext = false;
    word = null;
  };
  const endSegment = (op) => {
    endWord();
    if (words.length || op === '(' || op === ')') found.push({ words, op });
    words = [];
    dropNext = false;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const rest = text.slice(i);
    const continuation = /^\\\r?\n/.exec(rest);
    const redirect = REDIRECT_RE.exec(rest);
    const operator = OPERATOR_RE.exec(rest);
    const substitution = substitutionAt(text, i);

    if (continuation) {
      i += continuation[0].length - 1;
    } else if (c === '\\' && /["' ]/.test(text[i + 1] || '')) {
      add(text[++i]);
    } else if (c === '"' || c === "'") {
      const quoted = quotedAt(text, i);
      add(quoted ? quoted.inner : c);
      if (quoted) i = quoted.end;
    } else if (substitution) {
      add(substitution);
      i += substitution.length - 1;
    } else if (c === '#' && word === null) {
      const end = text.indexOf('\n', i);
      i = (end < 0 ? text.length : end) - 1;
    } else if (redirect) {
      if (/^\d+$/.test(word || '')) word = null; // the 2 of 2>file
      endWord();
      dropNext = !redirect[2];
      i += redirect[0].length - 1;
    } else if (operator) {
      endSegment(operator[0]);
      i += operator[0].length - 1;
    } else if (c === ' ' || c === '\t') {
      endWord();
    } else {
      add(c);
    }
  }
  endSegment('');
  return found;
}

// The folder `arg` names, seen from `base`; null when it cannot be known for certain.
function resolveDir(base, arg) {
  if (!arg) return null;
  const home = HOME_RE.exec(arg);
  const rest = home ? arg.slice(home[0].length) : arg;
  if (/[$`*?%]|^~|^-/.test(rest)) return null;
  const full = home ? os.homedir() + rest : arg;
  if (path.isAbsolute(full)) return path.resolve(full);
  return base ? path.resolve(base, full) : null;
}

// 'main' when main or master is checked out in `dir`, 'unread' when git was too slow to say. No
// repository, a detached HEAD or no git is null, which leaves the push to the ask rule.
function branchIn(dir) {
  if (!dir) return null;
  try {
    const branch = execFileSync('git', ['-C', dir, 'symbolic-ref', '--quiet', '--short', 'HEAD'],
      { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
    return MAIN_BRANCHES.includes(branch.trim()) ? 'main' : null;
  } catch (error) {
    return error.code === 'ETIMEDOUT' ? 'unread' : null;
  }
}

// The git command whose `git` is at `words[start]`: its subcommand, arguments and folder. `elsewhere`
// is set when it names its repository some other way, so that nothing is known of its branch.
function gitCall(words, start, dir) {
  let here = dir;
  let elsewhere = false;
  let i = start + 1;
  // Global options, and the `--` of `worktree.js git --`, sit before the subcommand.
  for (; i < words.length && words[i].startsWith('-'); i++) {
    if (words[i] === '-C') here = resolveDir(here, words[++i]);
    else if (words[i] === '-c' || words[i] === '--config-env') i++;
    else if (/^--(git-dir|work-tree)\b/.test(words[i])) {
      elsewhere = true;
      if (!words[i].includes('=')) i++;
    }
  }
  return { sub: (words[i] || '').toLowerCase(), args: words.slice(i + 1), here, elsewhere };
}

// git accepts a long option cut short, so `--forc` is `--force`.
const shortFor = (name, full, min) => name.startsWith(min) && full.startsWith(name);

// Long options of `push` whose value may be the next word, with the shortest form of each.
const VALUE_OPTIONS = [['push-option', 'pu'], ['repo', 'rep'], ['receive-pack', 'rece'], ['recurse-submodules', 'recu'], ['exec', 'e']];

const targetOf = (spec) => spec.slice(spec.lastIndexOf(':') + 1).replace(/^(refs\/)?heads\//, '');

// What the arguments after `push` do: 'force', 'main', 'current' (they name no branch) or null.
function judgeArgs(args) {
  const positionals = [];
  let all = false;
  let tags = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--') && arg.length > 2) {
      const name = arg.slice(2).split('=')[0];
      if (shortFor(name, 'force-with-lease', 'forc') || shortFor(name, 'mirror', 'm')) return 'force';
      if (shortFor(name, 'all', 'al') || shortFor(name, 'branches', 'b')) all = true;
      if (name === 'tags') tags = true;
      if (name === 'help') return null;
      if (!arg.includes('=') && VALUE_OPTIONS.some(([full, min]) => shortFor(name, full, min))) i++;
    } else if (/^-[^-]/.test(arg)) {
      // -o takes the rest of the cluster, or the next word, as its value.
      const [flags, ...value] = arg.slice(1).split('o');
      if (flags.includes('f')) return 'force';
      if (flags.includes('h')) return null;
      if (value.length === 1 && value[0] === '') i++;
    } else if (arg !== '--') {
      positionals.push(arg);
    }
  }

  const refspecs = positionals.slice(1); // the first is the remote
  if (refspecs.some((spec) => spec.startsWith('+'))) return 'force';
  let current = !all && !tags && refspecs.length === 0;
  for (let i = 0; i < refspecs.length; i++) {
    const spec = refspecs[i];
    if (spec === 'tag') { i++; continue; }
    if (spec === 'HEAD' || spec === '@' || CURRENT_BRANCH_RE.test(spec)) { current = true; continue; }
    const target = targetOf(spec);
    // `:` alone and `*` push every branch, main among them.
    if (spec === ':' || target === '*' || target === 'refs/*' || MAIN_BRANCHES.includes(target)) return 'main';
  }
  if (all) return 'main';
  return current ? 'current' : null;
}

// `git subtree push` names its branch last.
function judgeSubtree(args) {
  const last = args.filter((a) => !a.startsWith('-')).pop() || '';
  return args.includes('push') && MAIN_BRANCHES.includes(targetOf(last)) ? 'main' : null;
}

// Whether a push that names no branch goes to main. A branch the command itself changed counts
// only in the folder it was changed in.
function judgeCurrent({ here, elsewhere }, { change, lost }) {
  if (lost || elsewhere) return null;
  if (!change) return branchIn(here);
  return here === change.dir && MAIN_BRANCHES.includes(change.branch) ? 'main' : null;
}

// Judges every `git ... push` in one segment.
function judgeSegment(words, state) {
  const redirected = words.some((w) => /^GIT_(DIR|WORK_TREE)=/.test(w));
  for (let start = 0; start < words.length; start++) {
    if (!GIT_RE.test(words[start])) continue;
    const call = gitCall(words, start, state.dir);
    if (call.sub === 'subtree' && judgeSubtree(call.args)) return 'main';
    if (call.sub !== 'push') continue;
    const verdict = judgeArgs(call.args);
    const found = verdict === 'current' ? judgeCurrent(call, { ...state, lost: state.lost || redirected }) : verdict;
    if (found) return found;
  }
  return null;
}

// The branch `git checkout` or `git switch` leaves checked out: a literal name, null when it
// cannot be known, or undefined when the branch does not change.
function switchedTo(sub, args) {
  const dashes = args.indexOf('--');
  if (dashes >= 0 && dashes < args.length - 1) return undefined; // files, not a branch
  const literal = (name) => (name && !/[$`*?%]/.test(name) ? name : null);
  const create = sub === 'checkout' ? /^-[a-zA-Z]*?[bB](.*)$/ : /^-[a-zA-Z]*?[cC](.*)$/;
  for (const [i, arg] of args.entries()) {
    const short = create.exec(arg);
    if (short) return literal(short[1] || args[i + 1]);
    const long = /^--(create|force-create|orphan)(=(.*))?$/.exec(arg);
    if (long) return literal(long[3] || args[i + 1]);
    if (arg === '-' || arg === '-d' || arg === '--detach') return null;
  }
  const names = args.filter((a) => a !== '--' && !a.startsWith('-'));
  if (names.length === 0 || (sub === 'checkout' && names.length > 1)) return undefined;
  // `git checkout x` may name a file, so only main and master are taken as a branch there.
  return sub === 'switch' || MAIN_BRANCHES.includes(names[0]) ? literal(names[0]) : null;
}

const renames = (args) => args.some((a) => /^-[a-zA-Z]*[mM]/.test(a) || /^--mov/.test(a));

// What one segment does to the branch of a later push: the new `change`, or `state.change` as it was.
function branchChange(words, state) {
  const at = words.findIndex((w) => !LEAD_RE.test(w));
  for (let start = 0; start < words.length; start++) {
    if (/(^|[/\\])gh(\.exe)?$/i.test(words[start])) {
      if (/(^| )(pr (checkout|merge)|repo (sync|clone))( |$)/.test(words.slice(start + 1).join(' '))) return { dir: state.dir, branch: null };
      continue;
    }
    if (!GIT_RE.test(words[start])) continue;
    const { sub, args, here } = gitCall(words, start, state.dir);
    let branch;
    if (sub === 'checkout' || sub === 'switch') branch = switchedTo(sub, args);
    else if (/^(rebase|bisect|symbolic-ref)$/.test(sub) || (sub === 'branch' && renames(args))) branch = null;
    else if (sub === 'stash' && args[0] === 'branch') branch = null;
    if (branch === undefined) continue;
    // Where git is not the command itself, the words may only be text.
    return { dir: here, branch: start === at ? branch : null };
  }
  return state.change;
}

// The state the next segment runs in. `before` is the operator ahead of this one.
function after(state, { words, op }, before) {
  const lost = state.lost || words.some((w) => /^GIT_(DIR|WORK_TREE)=/.test(w));
  const change = branchChange(words, state);
  const command = words.find((w) => !LEAD_RE.test(w)) || '';
  if (!CD_RE.test(command)) return { ...state, change, lost };
  // Only a plain `cd <dir>` that the rest of the line runs after is followed.
  const followed = words.length === 2 && words[0] === 'cd' && /^(&&|;|\n|\r)$/.test(op) && !/^(\|\||\||&)$/.test(before);
  return { ...state, dir: followed ? resolveDir(state.dir, words[1]) : null, change, lost };
}

// A push hidden in a quoted string or a substitution. Its branch is looked up only where the
// text is run as a command, so `grep "git push"` on main stays allowed.
function judgeHidden(words, state, depth) {
  for (const [i, word] of words.entries()) {
    if (!/\s/.test(word) || !/push/i.test(word)) continue;
    if (depth >= MAX_DEPTH) return 'deep';
    const runs = /\$\(|`|^!|=!/.test(word) || /^(-[a-z]*c|-command|eval)$/i.test(words[i - 1] || '');
    const inner = judge(word.replace(/\$\(|[()`]/g, '\n'), runs ? state : { dir: null, change: null, lost: true }, depth + 1);
    if (inner) return inner;
  }
  return null;
}

function judge(text, start, depth) {
  let state = start;
  let before = '';
  const outer = []; // the folder outside each open subshell
  for (const segment of segments(text)) {
    const verdict = judgeSegment(segment.words, state) || judgeHidden(segment.words, state, depth);
    if (verdict) return verdict;
    state = after(state, segment, before);
    before = segment.op;
    if (segment.op === '(') outer.push(state.dir);
    else if (segment.op === ')' && outer.length) state = { ...state, dir: outer.pop() };
  }
  return null;
}

/**
 * @param {string} command the Bash command
 * @param {string | null} cwd the folder it starts in, or null when unknown
 * @returns {'force' | 'main' | 'unread' | 'deep' | null} why it must be blocked, or null
 */
function blockedPush(command, cwd) {
  return judge(command, { dir: cwd, change: null, lost: false }, 0);
}

module.exports = { blockedPush };
