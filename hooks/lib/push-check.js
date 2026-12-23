// @ts-check
// Finds the two pushes safety-check.js always blocks: a push to main/master, and a force push.
// It reads a command the way a shell splits it, so only the push's own arguments are judged.
// Text inside quotes or $(...) that mentions a push is read as a command too.

const path = require('node:path');
const { execFileSync } = require('node:child_process');

const GIT_TIMEOUT_MS = 2000;
const MAIN_BRANCHES = ['main', 'master'];
const OPERATOR_RE = /^(&&|\|\||[;&|()\n\r])/;
const REDIRECT_RE = /^([<>]&(\d+|-)|&>>?|>>?[|&]?|<+)/;

// `$(...)` or backticks starting at `i`, or '' when there is none or it is never closed.
function substitutionAt(text, i) {
  if (text[i] === '`') {
    const end = text.indexOf('`', i + 1);
    return end < 0 ? '' : text.slice(i, end + 1);
  }
  if (!text.startsWith('$(', i)) return '';
  let depth = 0;
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '(') depth++;
    if (text[j] === ')' && --depth === 0) return text.slice(i, j + 1);
  }
  return '';
}

// Splits shell text into segments: the words of one command, and the operator that ends it.
// Redirections and comments are left out. A quote that is never closed is an ordinary character.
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
    if (words.length) found.push({ words, op });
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
      let inner = '';
      let j = i + 1;
      for (; j < text.length && text[j] !== c; j++) {
        if (c === '"' && text[j] === '\\' && text[j + 1] === '"') j++;
        inner += text[j];
      }
      if (j < text.length) { add(inner); i = j; } else add(c);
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
  if (!arg || /[$`*?%]|^~|^-/.test(arg)) return null;
  if (path.isAbsolute(arg)) return path.resolve(arg);
  return base ? path.resolve(base, arg) : null;
}

// True when the branch checked out in `dir` is main or master. Unknown (no repository, detached
// HEAD, no git) is false, which leaves the push to the ask rule.
function onMain(dir) {
  if (!dir) return false;
  try {
    const branch = execFileSync('git', ['-C', dir, 'symbolic-ref', '--quiet', '--short', 'HEAD'],
      { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
    return MAIN_BRANCHES.includes(branch.trim());
  } catch {
    return false;
  }
}

// git accepts a long option cut short, so `--forc` is `--force`.
const shortFor = (name, full, min) => name.startsWith(min) && full.startsWith(name);

// What the arguments after `push` do: 'force', 'main', 'current' (they name no branch) or null.
function judgeArgs(args) {
  const positionals = [];
  let all = false;
  let tags = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--') && arg.length > 2) {
      const name = arg.slice(2).split('=')[0];
      if (shortFor(name, 'force-with-lease', 'forc') || shortFor(name, 'mirror', 'mi')) return 'force';
      if (shortFor(name, 'all', 'al') || shortFor(name, 'branches', 'br')) all = true;
      if (name === 'tags') tags = true;
      if (name === 'help') return null;
      if (!arg.includes('=') && /^(push-option|repo|receive-pack|exec)$/.test(name)) i++;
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
    if (spec === 'HEAD' || spec === '@') { current = true; continue; }
    const target = spec.slice(spec.lastIndexOf(':') + 1).replace(/^(refs\/)?heads\//, '');
    // `:` alone and `*` push every branch, main among them.
    if (spec === ':' || target === '*' || MAIN_BRANCHES.includes(target)) return 'main';
  }
  if (all) return 'main';
  return current ? 'current' : null;
}

// Judges every `git ... push` in one segment. `dir` is the folder it runs in, or null.
function judgeSegment(words, dir) {
  const redirected = words.some((w) => /^GIT_(DIR|WORK_TREE)=/.test(w));
  for (let start = 0; start < words.length; start++) {
    if (!/(^|[/\\!=])git(\.exe)?$/i.test(words[start])) continue;
    let here = redirected ? null : dir;
    let i = start + 1;
    // Global options, and the `--` of `worktree.js git --`, sit before the subcommand.
    for (; i < words.length && words[i].startsWith('-'); i++) {
      if (words[i] === '-C') here = resolveDir(here, words[++i]);
      else if (words[i] === '-c') i++;
      else if (/^--(git-dir|work-tree)\b/.test(words[i])) {
        here = null;
        if (!words[i].includes('=')) i++;
      }
    }
    if ((words[i] || '').toLowerCase() !== 'push') continue;
    const verdict = judgeArgs(words.slice(i + 1));
    if (verdict === 'current') {
      if (onMain(here)) return 'main';
    } else if (verdict) {
      return verdict;
    }
  }
  return null;
}

// True when a later command may run in another folder or on another branch than this one found.
function mayMove(words) {
  if (words.some((w) => /^(cd|chdir|pushd|popd|set-location|gh)$|^GIT_(DIR|WORK_TREE)=/i.test(w))) return true;
  const git = words.indexOf('git');
  return git >= 0 && words.slice(git + 1).some((w) => /^(checkout|switch|branch|symbolic-ref|rebase|bisect)$/.test(w));
}

/**
 * @param {string} command the Bash command
 * @param {string | null} cwd the folder it starts in, or null when unknown
 * @returns {'force' | 'main' | null} why it must be blocked, or null
 */
function blockedPush(command, cwd) {
  let dir = cwd;
  let moved = false;
  for (const [n, { words, op }] of segments(command).entries()) {
    if (n === 0 && words.length === 2 && words[0] === 'cd' && op === '&&') {
      dir = resolveDir(cwd, words[1]);
      continue;
    }
    const here = moved ? null : dir;
    const verdict = judgeSegment(words, here);
    if (verdict) return verdict;

    // A push hidden in a quoted string or a substitution. Its branch is looked up only where the
    // text is run as a command, so `grep "git push"` on main stays allowed.
    for (const [i, word] of words.entries()) {
      if (!/\s/.test(word) || !/push/i.test(word)) continue;
      const runs = /\$\(|`|^!|=!/.test(word) || /^(-[a-z]*c|-command|eval)$/i.test(words[i - 1] || '');
      const inner = blockedPush(word.replace(/\$\(|[()`]/g, '\n'), runs ? here : null);
      if (inner) return inner;
    }
    moved = moved || mayMove(words);
  }
  return null;
}

module.exports = { blockedPush };
