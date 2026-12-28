// catch-up.js — private helper of worktree.js: the merge of origin's base branch into the Feature branch
// before its PR (`catch-up`, `catch-up-finish`, `behind`; the usage is in worktree.js's header).
//
// A clash is never resolved here. Each one is named by its place, `<file>#<8 hex>` of the clashing text, or of
// both sides' mode and blob id when git gives no lines (a repeat in one file adds `.2`, `.3`), so that an
// answer stays with its clash only while what clashes is the same.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const gitleaks = require('./gitleaks.js');
const { keepingMerge, finishKept } = require('./keep-uncommitted.js');
const { readQuestions, validId } = require('./questions.js');

// The run may add a line here while a merge is open (a password find the person called no secret).
const IGNORE_FILE = '.gitleaksignore';
const RECORD = 'catch-up-merge.json'; // in the git dir: the index and the clashing files as the merge left them
const HELD = 'catch-up-ignore-lines'; // in the git dir: the person's new ignore lines, while git rewrites the file
const MAX_OUTPUT = 256 * 1024 * 1024;
const OPEN = /^<{7}( |$)/;
const BASE_PART = /^\|{7}( |$)/;
const SPLIT = /^={7}$/;
const CLOSE = /^>{7}( |$)/;
const LEFT_MARKER = /^(<{7,}|>{7,}|\|{7,})( |$)/;
const REGULAR = new Set(['100644', '100755']);
const LINK = '160000';

const lines = (text) => String(text).split('\n').map((l) => l.replace(/\r$/, ''));

// The two sides of each conflict region, without the lines around it, the marker labels or a base part.
function regions(text) {
  const found = [];
  let region = null;
  let side = null;
  for (const line of lines(text)) {
    if (OPEN.test(line)) { region = { ours: [], theirs: [] }; side = 'ours'; continue; }
    if (!region) continue;
    if (BASE_PART.test(line)) side = null;
    else if (SPLIT.test(line)) side = 'theirs';
    else if (CLOSE.test(line)) { found.push(region); region = null; }
    else if (side) region[side].push(line);
  }
  return found;
}

const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 8);

// [{file, text, sides}] -> the places in order, one per conflict region; no lines gives one for the file.
function clashPlaces(files) {
  const places = files.flatMap(({ file, text, sides }) => {
    const found = text === null ? [] : regions(text);
    return found.length ? found.map((r) => `${file}#${hash([r.ours, r.theirs])}`) : [`${file}#${hash(sides || null)}`];
  });
  return places.map((place, i) => {
    const nth = places.slice(0, i + 1).filter((p) => p === place).length;
    return nth > 1 ? `${place}.${nth}` : place;
  });
}

// The places whose latest question naming them in its `places` has no answer, or that none names.
function uncoveredPlaces(places, questions) {
  const answered = new Map(questions
    .filter((q) => q && Array.isArray(q.places))
    .flatMap((q) => q.places.map((p) => [p, q.answer !== null && q.answer !== undefined])));
  return places.filter((p) => !answered.get(p));
}

// `ls-files -s` or `-u` entries -> path -> {stage: {mode, id}}.
function stagesOf(entries) {
  const found = new Map();
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    const [mode, id, stage] = entry.slice(0, tab).split(' ');
    const file = entry.slice(tab + 1);
    found.set(file, { ...found.get(file), [stage]: { mode, id } });
  }
  return found;
}

const isLink = (stages) => Object.values(stages).some((s) => s.mode === LINK);

// What stands at a path in the folder: null when nothing does.
function fingerprint(dir, file) {
  const full = path.join(dir, file);
  try {
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) return `link ${fs.readlinkSync(full)}`;
    return stat.isFile() ? `${stat.mode} ${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')}` : 'folder';
  } catch {
    return null;
  }
}

// `tools` are worktree.js's own helpers: git (lock files retried), out, die, branchMoved, stopOnFind,
// hideSignIn, printable.
function commands(tools) {
  const { git, out, die, branchMoved, stopOnFind, hideSignIn, printable } = tools;

  const raw = (dir, args, options = {}) =>
    spawnSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: MAX_OUTPUT, ...options });
  const zList = (dir, args) => {
    const r = raw(dir, args);
    if (r.status !== 0) die(1, `git ${args[0]} failed: ${(r.stderr || '').trim()}`);
    return r.stdout.split('\0').filter(Boolean);
  };
  const blob = (dir, spec) => {
    const r = raw(dir, ['cat-file', 'blob', spec]);
    return r.status === 0 ? r.stdout : null;
  };
  const sha = (dir, ref) => git(dir, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]).out;
  const count = (dir, range) => Number(git(dir, ['rev-list', '--count', range]).out);
  const remoteRef = (base) => `refs/remotes/origin/${base}`;
  const isOpen = (dir) => sha(dir, 'MERGE_HEAD') !== '';
  const gitPath = (dir, name) => path.resolve(dir, git(dir, ['rev-parse', '--git-path', name]).out);

  // Saved before a merge is committed, so a run that stops before its checks still owes them.
  function recheckDue(o) {
    const args = [path.join(__dirname, 'feature-state.js'), 'set', '--root', o.root, '--feature', o.feature, 'recheck=due'];
    const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
    if (r.status !== 0) die(1, `cannot save recheck: due, so nothing was merged: ${(r.stderr || '').trim()}`);
  }

  // An open merge is the run's own only when it brings in commits of origin's base branch, however old.
  function isBaseMerge(dir, base) {
    const heads = fs.readFileSync(gitPath(dir, 'MERGE_HEAD'), 'utf8').split('\n').filter(Boolean);
    return heads.length === 1 && git(dir, ['merge-base', '--is-ancestor', heads[0], remoteRef(base)]).code === 0;
  }

  // Every path git could not merge.
  const unmerged = (dir) => stagesOf(zList(dir, ['ls-files', '-u', '-z']));
  const indexEntries = (dir) => zList(dir, ['ls-files', '-s', '-z']);

  // Tracked files whose folder copy differs from the index, clashing files aside.
  function edited(dir, clashing) {
    return zList(dir, ['diff', '--name-only', '-z', '--ignore-submodules=all']).filter((f) => !clashing.has(f));
  }

  const readIgnore = (dir) => {
    const file = path.join(dir, IGNORE_FILE);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  };
  const heldLines = (dir) => (fs.existsSync(gitPath(dir, HELD)) ? lines(fs.readFileSync(gitPath(dir, HELD), 'utf8')).filter(Boolean) : []);

  // The lines of the ignore file that neither side of a merge holds: the person's, staged or not.
  function newIgnoreLines(dir) {
    const had = new Set(['HEAD:', 'MERGE_HEAD:'].flatMap((ref) => lines(blob(dir, `${ref}${IGNORE_FILE}`) || '')));
    return lines(readIgnore(dir)).filter((l) => l && !had.has(l) && !LEFT_MARKER.test(l) && !SPLIT.test(l));
  }

  // Takes the person's new lines out of the way of git: they are saved in the git dir, so a stopped run
  // loses none, and the file goes back to this branch's version. `putBack` returns them.
  function setAside(dir) {
    const held = [...new Set([...heldLines(dir), ...newIgnoreLines(dir)])];
    if (!held.length) return;
    fs.writeFileSync(gitPath(dir, HELD), `${held.join('\n')}\n`);
    if (blob(dir, `HEAD:${IGNORE_FILE}`) === null) {
      git(dir, ['rm', '-q', '-f', '--cached', '--ignore-unmatch', '--', IGNORE_FILE]);
      fs.rmSync(path.join(dir, IGNORE_FILE), { force: true });
      return;
    }
    const r = git(dir, ['checkout', '-q', 'HEAD', '--', IGNORE_FILE]);
    if (r.code !== 0) die(1, `cannot set aside the new lines of ${IGNORE_FILE}: ${r.err}`);
  }

  // Adds the set-aside lines that the file does not already hold.
  function putBack(dir) {
    const text = readIgnore(dir);
    const missing = heldLines(dir).filter((l) => !lines(text).includes(l));
    if (missing.length) {
      fs.writeFileSync(path.join(dir, IGNORE_FILE), `${text && !text.endsWith('\n') ? `${text}\n` : text}${missing.join('\n')}\n`);
    }
    fs.rmSync(gitPath(dir, HELD), { force: true });
  }

  // The merge was started on a clean tree, so an edit on top of it is a half-done resolution and goes back
  // too. Untracked files are never touched, and the person's new ignore lines are kept.
  function abort(dir) {
    setAside(dir);
    const half = edited(dir, unmerged(dir));
    if (half.length) raw(dir, ['checkout-index', '-f', '-u', '-z', '--stdin'], { input: half.map((f) => `${f}\0`).join('') });
    const r = git(dir, ['merge', '--abort']);
    if (r.code !== 0) die(1, `the merge could not be undone and is still open: ${r.err}`);
    putBack(dir);
  }

  function fetch(dir, base) {
    const r = git(dir, ['fetch', '-q', 'origin', `+refs/heads/${base}:${remoteRef(base)}`]);
    if (r.code !== 0) die(1, `cannot fetch ${base} from origin: ${hideSignIn(r.err)}`);
  }

  function textOf(dir, file, stages) {
    if (!REGULAR.has(stages[2]?.mode) || !REGULAR.has(stages[3]?.mode)) return null;
    const full = path.join(dir, file);
    try {
      // latin1 keeps every byte apart, so two different texts never share a hash.
      return fs.lstatSync(full).isFile() ? fs.readFileSync(full, 'latin1') : null;
    } catch {
      return null;
    }
  }

  function placesOf(dir) {
    const files = [...unmerged(dir)].flatMap(([file, stages]) => {
      const sides = [stages[2], stages[3]].map((s) => (s ? [s.mode, s.id] : null));
      const entry = { file, text: textOf(dir, file, stages), sides };
      // Both sides changed the file's mode or type: that is a clash of its own, beside any clashing lines.
      const [was, ours, theirs] = [1, 2, 3].map((n) => stages[n]?.mode);
      const mode = was && ours && theirs && ours !== theirs && was !== ours && was !== theirs;
      return mode && entry.text !== null && regions(entry.text).length ? [entry, { ...entry, text: null }] : [entry];
    });
    return clashPlaces(files).map(printable);
  }

  function saveRecord(dir) {
    const entries = indexEntries(dir);
    const disk = Object.fromEntries([...unmerged(dir).keys()].map((f) => [f, fingerprint(dir, f)]));
    fs.writeFileSync(gitPath(dir, RECORD), JSON.stringify({ entries, disk }));
  }

  function clashed(dir, o, commits) {
    const places = placesOf(dir);
    let open = places;
    if (o.answered) {
      const questions = readQuestions(o.root, { feature: o.feature });
      if (!Array.isArray(questions)) throw new Error('questions.json cannot be read');
      open = uncoveredPlaces(places, questions);
    }
    for (const place of places) out(`clash: ${place}`);
    if (o.answered) for (const place of open) out(`unanswered: ${place}`);
    for (const [name, commit] of commits) out(`${name}: ${commit}`);
    if (o.answered && open.length === 0) {
      // Before the record, so a clashing file still counts as untouched after its lines return.
      const clashes = unmerged(dir).has(IGNORE_FILE) && heldLines(dir).length;
      putBack(dir);
      if (clashes) out(`${IGNORE_FILE} itself clashes: your uncommitted lines are at its end, below the clash; keep them when it is resolved`);
      saveRecord(dir);
      out('merge-open: every clash has an answer');
      return 6;
    }
    abort(dir);
    return 7;
  }

  function catchUp(o) {
    if (!validId(o.feature)) die(2, `bad id for --feature: ${o.feature}`);
    const dir = o.path;
    if (branchMoved(dir, o.branch)) return 5;
    if (isOpen(dir) && !isBaseMerge(dir, o.base)) die(1, `a merge that is not of origin/${o.base} is open in ${dir}; it is left as it is`);
    // die ends the process, which skips every `finally`.
    const restore = () => putBack(dir);
    process.once('exit', restore);
    try {
      return mergeBase(dir, o);
    } finally {
      process.removeListener('exit', restore);
      restore();
    }
  }

  function mergeBase(dir, o) {
    if (isOpen(dir)) abort(dir);
    const dirty = git(dir, ['status', '--porcelain', '--', '.', `:(exclude)${IGNORE_FILE}`]).out;
    if (dirty && !o.keep) die(1, `${dir} is not clean, so nothing was merged:\n${dirty}`);
    fetch(dir, o.base);
    const incoming = count(dir, `HEAD..${remoteRef(o.base)}`);
    if (incoming === 0) {
      finishKept({ out }, dir, o);
      out('up-to-date');
      return 0;
    }
    const head = sha(dir, 'HEAD');
    const theirs = sha(dir, remoteRef(o.base));
    if (dirty) return keepingMerge({ out, die, printable, recheckDue })(dir, o, { head, theirs, incoming });
    const commits = [['common-ancestor', git(dir, ['merge-base', head, theirs]).out], ['branch-commit', head], ['base-commit', theirs]];
    recheckDue(o);
    setAside(dir);
    // No setting of this computer may settle a clash: no recorded resolution, no merge option, one marker style.
    const merge = git(dir, ['-c', 'rerere.enabled=false', '-c', 'merge.conflictStyle=merge', '-c', `branch.${o.branch}.mergeOptions=`,
      'merge', '--no-ff', '--no-stat', '-m', `chore: merge origin/${o.base} into ${o.branch}`, remoteRef(o.base)]);
    if (merge.code === 0) {
      out(`merged ${sha(dir, 'HEAD')}: ${incoming} commits came in`);
      return 0;
    }
    if (!isOpen(dir)) die(1, `git merge failed: ${merge.err || merge.out}`);
    if (unmerged(dir).size === 0) {
      abort(dir);
      die(1, `git merge failed and was undone: ${merge.err || merge.out}`);
    }
    try {
      return clashed(dir, o, commits);
    } catch (e) {
      abort(dir);
      return die(1, `the merge was undone: ${e.message}`);
    }
  }

  // A marker line that neither side had is one the resolution left in.
  function markerLeft(dir, file) {
    let text;
    try {
      if (!fs.lstatSync(path.join(dir, file)).isFile()) return false;
      text = fs.readFileSync(path.join(dir, file), 'utf8');
    } catch {
      return false;
    }
    const found = lines(text).filter((l) => LEFT_MARKER.test(l));
    if (!found.length) return false;
    const had = new Set(['HEAD', 'MERGE_HEAD'].flatMap((ref) => lines(blob(dir, `${ref}:${file}`) || '')));
    return found.some((l) => !had.has(l));
  }

  // The names main's files have after the merge renamed them.
  function renamedFromMain(dir) {
    const list = zList(dir, ['diff', '--cached', '-M', '--name-status', '-z', 'MERGE_HEAD']);
    const names = new Map();
    for (let i = 0; i < list.length;) {
      const paired = /^[RC]/.test(list[i]);
      if (paired) names.set(list[i + 2], list[i + 1]);
      i += paired ? 3 : 2;
    }
    return names;
  }

  // Stages the clashing files and scans the merge. What main already has is on origin, so it is left out.
  // Anything that stops the commit puts the index back, so the clashing files are still named next time.
  function stageScanCommit(dir, clashing, message) {
    const index = gitPath(dir, 'index');
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'catch-up-index-'));
    const saved = path.join(temp, 'index');
    // die, stopOnFind and a held lock end the process, which skips every `finally`.
    const drop = () => fs.rmSync(temp, { recursive: true, force: true });
    process.once('exit', drop);
    fs.copyFileSync(index, saved);
    const restoreIndex = () => fs.copyFileSync(saved, index);
    if (clashing.length) {
      const add = raw(dir, ['update-index', '--add', '--remove', '-z', '--stdin'], { input: clashing.map((f) => `${f}\0`).join('') });
      if (add.status !== 0) { restoreIndex(); return die(1, `staging the clashing files failed: ${add.stderr.trim()}`); }
    }
    const result = gitleaks.scanStaged(dir);
    const names = result.finds.length ? renamedFromMain(dir) : new Map();
    const finds = result.finds.filter((f) => !gitleaks.inVersion(f, blob(dir, `:${f.file}`), blob(dir, `MERGE_HEAD:${names.get(f.file) || f.file}`)));
    if (finds.length) { restoreIndex(); stopOnFind({ ...result, finds }, 'nothing was committed'); }
    if (result.state === 'failed') { restoreIndex(); return die(9, `${result.note}\nnothing was committed`); }
    const commit = git(dir, ['commit', '-q', '-m', message]);
    if (commit.code !== 0) { restoreIndex(); return die(1, `git commit failed: ${commit.err || commit.out}`); }
    drop();
    return result.state === 'missing' ? result.note : '';
  }

  // A submodule's clash is settled in the index only: git cannot stage it from a folder not checked out.
  // The commands are run in a shell, and the path is text someone committed: it is single-quoted.
  function refuseOpenLink(dir, file, stages) {
    const quoted = `'${printable(file).replace(/'/g, "'\\''")}'`;
    const choose = [2, 3].filter((n) => stages[n]).map((n) => `  ${n === 2 ? "this branch's" : "the base branch's"}: git -C "${dir}" update-index --cacheinfo ${stages[n].mode},${stages[n].id},${quoted}`);
    die(1, `the submodule clash in ${printable(file)} is not resolved; run the command for the chosen side:\n${choose.join('\n')}\n  to remove it: git -C "${dir}" update-index --force-remove ${quoted}`);
  }

  function finish(o) {
    const dir = o.path;
    if (!validId(o.feature)) die(2, `bad id for --feature: ${o.feature}`);
    if (branchMoved(dir, o.branch)) return 5;
    if (!isOpen(dir) || !isBaseMerge(dir, o.base)) die(1, `no merge of origin/${o.base} is open in ${dir}`);
    if (!fs.existsSync(gitPath(dir, RECORD))) die(1, 'there is no record of how this merge began; start it again with catch-up --answered');
    const record = JSON.parse(fs.readFileSync(gitPath(dir, RECORD), 'utf8'));
    const before = stagesOf(record.entries);
    const now = stagesOf(indexEntries(dir));
    const open = unmerged(dir);
    // A clashing file stays one after it is staged, so the record names them too.
    const clashing = new Set([...Object.keys(record.disk), ...open.keys()]);
    const links = new Set([...clashing].filter((f) => isLink(before.get(f) || open.get(f))));
    for (const file of links) if (open.has(file)) refuseOpenLink(dir, file, open.get(file));
    const loose = [...edited(dir, clashing), ...zList(dir, ['ls-files', '--others', '--exclude-standard', '-z'])];
    const staged = [...new Set([...before.keys(), ...now.keys()])]
      .filter((f) => !clashing.has(f) && JSON.stringify(before.get(f)) !== JSON.stringify(now.get(f)));
    const stray = [...new Set([...loose, ...staged])].filter((f) => f !== IGNORE_FILE);
    if (stray.length) die(1, `changed, but not a clashing file: ${stray.map(printable).join(', ')}; put each back or remove it (catch-up --answered starts the merge again)`);
    const changed = new Set([...clashing, ...zList(dir, ['diff', '--cached', '--name-only', '-z', 'HEAD'])]);
    const marked = [...changed].filter((f) => markerLeft(dir, f));
    if (marked.length) die(1, `a conflict marker is left in: ${marked.map(printable).join(', ')}`);
    // Neither side's file is taken by saying nothing: a binary or a deleted file left as git left it.
    const untouched = [...open].filter(([f, s]) => (s[2] || s[3]) && fingerprint(dir, f) === record.disk[f]).map(([f]) => printable(f));
    if (untouched.length) die(1, `nobody resolved: ${untouched.join(', ')}; change each, or stage it (git add) to keep it as it stands`);
    const incoming = count(dir, 'HEAD..MERGE_HEAD');
    const adds = [...clashing].filter((f) => !links.has(f));
    recheckDue(o);
    const note = stageScanCommit(dir, [...adds, ...loose.filter((f) => f === IGNORE_FILE)], `chore: merge origin/${o.base} into ${o.branch}`);
    fs.rmSync(gitPath(dir, RECORD), { force: true });
    out(`merged ${sha(dir, 'HEAD')}: ${incoming} commits came in`);
    if (note) out(note);
    return 0;
  }

  function behind(o) {
    if (branchMoved(o.path, o.branch)) return 5;
    fetch(o.path, o.base);
    const r = git(o.path, ['rev-list', '--count', `refs/heads/${o.branch}..${remoteRef(o.base)}`]);
    if (r.code !== 0) die(1, `cannot count the commits behind origin/${o.base}: ${r.err}`);
    out(`behind: ${r.out}`);
    return r.out === '0' ? 0 : 1;
  }

  return { 'catch-up': catchUp, 'catch-up-finish': finish, behind };
}

module.exports = { clashPlaces, uncoveredPlaces, commands };
