// Tests for `worktree.js catch-up` and `catch-up-finish` (#6j2VQxWmqhjFC5CR): origin's base branch is
// merged into the Feature branch before the PR, and a clash is never resolved without an answered question.
// In every fixture the home repo's own main stays behind origin's main.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { BRANCH, git, commit, originRepo, advanceMain } = require('./origin-repo.js');
const { stubEnv } = require('./gitleaks-stub.js');

const WORKTREE = path.join(__dirname, '..', 'bin', 'worktree.js');
const { writeQuestions } = require('../bin/questions.js');

function run(r, command, ...extra) {
  const args = [WORKTREE, command, '--path', r.wt, '--branch', BRANCH, '--base', 'main', '--feature', '1', '--root', r.home, ...extra];
  const p = spawnSync(process.execPath, args, { cwd: r.home, encoding: 'utf8', env: { ...stubEnv(), ...r.env } });
  return { code: p.status, out: p.stdout + p.stderr };
}

const answered = (r) => run(r, 'catch-up', '--answered');
const FEATURE_STATE = path.join(__dirname, '..', 'bin', 'feature-state.js');
const recheck = (r) => (fs.readFileSync(path.join(r.home, 'tasks', 'features', '1', 'feature-state.md'), 'utf8').match(/^recheck: (.*)$/m) || [])[1];

const head = (r) => git(r.wt, 'rev-parse', 'HEAD');
const status = (r) => git(r.wt, 'status', '--porcelain');
const read = (r, file) => fs.readFileSync(path.join(r.wt, file), 'utf8');
const write = (r, file, content) => fs.writeFileSync(path.join(r.wt, file), content);
const openMerge = (r) => spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: r.wt }).status === 0;
const parents = (r) => git(r.wt, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1);
const placesIn = (out) => [...out.matchAll(/^clash: (.+?)\r?$/gm)].map((m) => m[1]).sort();

// One file changed on both sides, one both sides only added a line to, and (when asked) one main deleted
// that the branch changed.
function clashRepo({ deleted = false } = {}) {
  const r = originRepo({ 'app.txt': 'total = 1\n', 'CHANGELOG.md': '# Changes\n', ...(deleted ? { 'old.txt': 'old\n' } : {}) });
  commit(r.wt, { 'app.txt': 'total = 2\n', 'CHANGELOG.md': '# Changes\n- ours\n', ...(deleted ? { 'old.txt': 'old, kept\n' } : {}) }, 'story one');
  advanceMain(r, { 'app.txt': 'total = 3\n', 'CHANGELOG.md': '# Changes\n- theirs\n', ...(deleted ? { 'old.txt': null } : {}) });
  return r;
}

const question = (places, answer) => ({
  id: 'pause-1',
  kind: 'main-changed',
  text: 'main and this branch changed the same lines',
  files: places.map((p) => p.split('#')[0]),
  places,
  options: ['main', 'branch'].map((id, i) => ({
    id, label: id, recommended: i === 0, means: `keep the ${id} version`, pros: ['one'], cons: ['one'], pickIf: 'a', skipIf: 'b',
  })),
  answer,
});

test('CatchUp_MainMoved_MergeCommitAndZeroBehind (AC1)', () => {
  const r = originRepo();
  commit(r.wt, { 'a.txt': 'a\n' }, 'story one');
  const tip = commit(r.wt, { 'b.txt': 'b\n' }, 'story two');
  advanceMain(r, { 'c.txt': 'c\n' });
  const mainTip = advanceMain(r, { 'd.txt': 'd\n' });
  const oldLocalMain = git(r.home, 'rev-parse', 'main');

  const c = run(r, 'catch-up');

  assert.equal(c.code, 0, c.out);
  const merged = c.out.match(/^merged ([0-9a-f]{7,40}): 2 commits came in\r?$/m);
  assert.ok(merged, c.out);
  assert.ok(head(r).startsWith(merged[1]), 'the sha printed is the merge commit');
  assert.deepEqual(parents(r), [tip, mainTip], "a merge commit of origin's main, the story commits keeping their ids");
  assert.equal(git(r.wt, 'rev-list', '--count', `HEAD..${mainTip}`), '0');
  assert.equal(git(r.home, 'rev-parse', 'main'), oldLocalMain, 'local main is left as it was');
  assert.equal(status(r), '');
});

test('CatchUp_Clash_TreeRestoredPlacesNamed (AC1)', () => {
  const r = clashRepo({ deleted: true });
  const files = ['app.txt', 'CHANGELOG.md', 'old.txt'];
  const before = { head: head(r), bytes: files.map((f) => read(r, f)) };

  const c = run(r, 'catch-up');

  assert.equal(c.code, 7, c.out);
  const places = placesIn(c.out);
  assert.equal(places.length, 3, c.out);
  assert.match(places[0], /^CHANGELOG\.md#[0-9a-f]{8}$/, 'lines both sides only added are a clash too');
  assert.match(places[1], /^app\.txt#[0-9a-f]{8}$/);
  assert.match(places[2], /^old\.txt#[0-9a-f]{8}$/, 'a file deleted on one side is named by both sides of it');
  for (const [what, sha] of [['the common ancestor', r.start], ['the branch', before.head], ['main', git(r.other, 'rev-parse', 'HEAD')]]) {
    assert.ok(c.out.includes(sha.slice(0, 7)), `${what}'s commit is printed: ${c.out}`);
  }
  assert.equal(head(r), before.head);
  assert.equal(status(r), '');
  assert.deepEqual(files.map((f) => read(r, f)), before.bytes);
  assert.ok(!openMerge(r), 'the merge is undone');
});

test('CatchUp_NothingNew_NoCommit (AC2)', () => {
  const r = originRepo();
  const tip = commit(r.wt, { 'a.txt': 'a\n' }, 'story one');

  const c = run(r, 'catch-up');

  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /^up-to-date\r?$/m);
  assert.equal(head(r), tip, 'no commit is made');
  assert.ok(!openMerge(r));
});

test('Unanswered_ByPlace (AC5)', () => {
  const { clashPlaces, uncoveredPlaces: unanswered } = require('../bin/catch-up.js');
  const marked = (ours, theirs, { before = 'top', label = 'origin/main' } = {}) =>
    `${before}\n<<<<<<< HEAD\n${ours}\n=======\n${theirs}\n>>>>>>> ${label}\nend\n`;
  const places = (text) => clashPlaces([{ file: 'a.txt', text }]);

  const [place] = places(marked('total = 2', 'total = 3'));
  assert.match(place || '', /^a\.txt#[0-9a-f]{8}$/);
  assert.deepEqual(places(marked('total = 2', 'total = 3', { before: 'moved', label: 'abc1234' })), [place],
    'the same clashing text keeps its place when the lines around it change');
  const [changed] = places(marked('total = 2', 'total = 4'));
  assert.notEqual(changed, place, 'changed text is another place');
  assert.equal(places(marked('a', 'b') + marked('c', 'd')).length, 2, 'one place per clash');
  assert.match(clashPlaces([{ file: 'logo.png', text: null }])[0], /^logo\.png#[0-9a-f]{8}$/);

  const all = [place, 'logo.png'];
  assert.deepEqual(unanswered(all, [question(all, 'main')]), []);
  assert.deepEqual(unanswered(all, [question(all, { custom: 'keep both' })]), []);
  assert.deepEqual(unanswered(all, [question(all, null)]), all, 'a question with no answer covers nothing');
  assert.deepEqual(unanswered(all, [question([place], 'main')]), ['logo.png'], 'only the places the question names');
  assert.deepEqual(unanswered([changed], [question(all, 'main')]), [changed], 'the text changed since the answer');
});

test('CatchUp_AnsweredClash_LeftOpenThenFinished (AC5)', () => {
  const r = clashRepo();
  const tip = head(r);
  const first = run(r, 'catch-up');
  assert.equal(first.code, 7, first.out);
  const places = placesIn(first.out);
  const ask = (entries) => writeQuestions(r.home, { feature: '1' }, entries);

  for (const [what, entry] of [['no answer', question(places, null)], ['one place unanswered', question([places[0]], 'main')]]) {
    ask([entry]);
    const c = answered(r);
    assert.equal(c.code, 7, `${what}: ${c.out}`);
    assert.ok(!openMerge(r) && status(r) === '', `${what}: the merge is undone`);
  }

  ask([question(places, 'main')]);
  const open = answered(r);
  assert.equal(open.code, 6, open.out);
  assert.ok(openMerge(r), 'the merge is left open');
  assert.match(read(r, 'app.txt'), /^<{7} /m);

  const marker = run(r, 'catch-up-finish');
  assert.ok(marker.code !== 0 && marker.code !== 2, marker.out);
  assert.match(marker.out, /marker/i);
  assert.equal(head(r), tip, 'a marker left in is not committed');

  write(r, 'app.txt', 'total = 3\n');
  write(r, 'CHANGELOG.md', '# Changes\n- theirs\n');
  write(r, 'stray.txt', 'not part of the clash\n');
  const stray = run(r, 'catch-up-finish');
  assert.ok(stray.code !== 0 && stray.code !== 2, stray.out);
  assert.match(stray.out, /stray\.txt/);
  assert.equal(head(r), tip);

  fs.rmSync(path.join(r.wt, 'stray.txt'));
  const done = run(r, 'catch-up-finish');
  assert.equal(done.code, 0, done.out);
  assert.equal(parents(r).length, 2, 'the merge is committed');
  assert.equal(parents(r)[0], tip);
  assert.equal(git(r.wt, 'show', 'HEAD:app.txt'), 'total = 3', 'the chosen text is committed');
  assert.equal(git(r.wt, 'rev-list', '--count', 'HEAD..origin/main'), '0');
  assert.equal(status(r), '');
});

test('CatchUp_CrashMidMerge_StartsAgain (AC5)', () => {
  const r = clashRepo();
  const tip = head(r);
  git(r.wt, 'fetch', '-q', 'origin');
  const crash = () => {
    spawnSync('git', ['merge', '--no-ff', '--no-commit', 'origin/main'], { cwd: r.wt });
    write(r, 'app.txt', 'half an edit\n');
  };
  crash();
  advanceMain(r, { 'later.txt': 'later\n' }); // main moves again before the resume

  const c = run(r, 'catch-up');

  assert.equal(c.code, 7, c.out);
  assert.equal(placesIn(c.out).length, 2, c.out);
  assert.equal(head(r), tip);
  assert.equal(status(r), '');
  assert.ok(!openMerge(r));

  // Companion: a merge of some other branch is not the run's to undo.
  git(r.home, 'branch', 'side', r.start);
  git(r.home, 'worktree', 'add', '-q', path.join(r.root, 'side'), 'side');
  commit(path.join(r.root, 'side'), { 'side.txt': 'side\n' });
  git(r.wt, 'merge', '--no-ff', '--no-commit', 'side');
  const other = run(r, 'catch-up');
  assert.ok(other.code !== 0 && other.code !== 2, other.out);
  assert.ok(openMerge(r), 'it is left open');
  assert.equal(git(r.wt, 'rev-parse', 'MERGE_HEAD'), git(r.home, 'rev-parse', 'side'));
});

test('CatchUpFinish_ScansTheNewTextNotMains (AC5)', () => {
  const r = originRepo({ 'notes.txt': 'start\n' });
  commit(r.wt, { 'notes.txt': 'ours\n' }, 'story one');
  // Main's lines reach origin already, in the clashing file and in one that merges cleanly.
  advanceMain(r, { 'notes.txt': 'theirs PLANTED-FIND\n', 'seed.txt': 'PLANTED-FIND\n' });
  const tip = head(r);
  const first = run(r, 'catch-up');
  assert.equal(first.code, 7, first.out);
  writeQuestions(r.home, { feature: '1' }, [question(placesIn(first.out), 'main')]);
  const open = answered(r);
  assert.equal(open.code, 6, open.out);

  write(r, 'notes.txt', 'ours PLANTED-FIND typed\ntheirs PLANTED-FIND\n');
  const typed = run(r, 'catch-up-finish');
  assert.equal(typed.code, 8, typed.out);
  assert.match(typed.out, /notes\.txt\D{1,12}1\b/, 'the typed line is named');
  assert.doesNotMatch(typed.out, /notes\.txt\D{1,12}2\b|seed\.txt|PLANTED-FIND/, "not main's lines, and never the value");
  assert.equal(head(r), tip, 'nothing is committed');

  write(r, 'notes.txt', 'ours\ntheirs PLANTED-FIND\n');
  const done = run(r, 'catch-up-finish');
  assert.equal(done.code, 0, done.out);
  assert.equal(parents(r).length, 2);
});

// Answers every clash, so the merge is open for the resolution.
function openClash(r) {
  const first = run(r, 'catch-up');
  assert.equal(first.code, 7, first.out);
  const places = placesIn(first.out);
  writeQuestions(r.home, { feature: '1' }, [question(places, 'main')]);
  const open = answered(r);
  assert.equal(open.code, 6, open.out);
  return places;
}
const resolve = (r) => {
  write(r, 'app.txt', 'total = 3\n');
  write(r, 'CHANGELOG.md', '# Changes\n- theirs\n');
};
const refused = (c, tip, r, pattern) => {
  assert.ok(c.code === 1, c.out);
  assert.match(c.out, pattern);
  assert.equal(head(r), tip, 'nothing is committed');
};

test('CatchUp_MergeCameIn_RecheckIsDueUntilCleared (C1)', () => {
  const r = originRepo();
  commit(r.wt, { 'a.txt': 'a\n' }, 'story one');
  assert.equal(run(r, 'catch-up').code, 0);
  assert.equal(recheck(r), undefined, 'nothing came in');
  advanceMain(r, { 'c.txt': 'c\n' });
  assert.equal(run(r, 'catch-up').code, 0);
  assert.equal(recheck(r), 'due');
  assert.match(run(r, 'catch-up').out, /^up-to-date/m);
  assert.equal(recheck(r), 'due', 'a later run that brings nothing in leaves it');

  const clash = clashRepo();
  openClash(clash);
  resolve(clash);
  const cleared = spawnSync(process.execPath, [FEATURE_STATE, 'set', '--root', clash.home, '--feature', '1', 'recheck=done'], { encoding: 'utf8' });
  assert.equal(cleared.status, 0, cleared.stderr);
  const done = run(clash, 'catch-up-finish');
  assert.equal(done.code, 0, done.out);
  assert.equal(recheck(clash), 'due', 'finishing the merge sets it again');
});

test('CatchUp_FileOnlyPlace_ChangesWithTheContent_LatestEntryDecides (C2)', () => {
  const r = clashRepo({ deleted: true });
  const old = () => placesIn(run(r, 'catch-up').out).find((p) => p.startsWith('old.txt'));
  const before = old();
  assert.equal(old(), before, 'the same content keeps its place');
  commit(r.wt, { 'old.txt': 'old, changed again\n' }, 'fix');
  assert.notEqual(old(), before, 'changed content is another place');

  const { uncoveredPlaces } = require('../bin/catch-up.js');
  assert.deepEqual(uncoveredPlaces(['a#1'], [question(['a#1'], 'main'), question(['a#1'], null)]), ['a#1'], 'the newer open entry wins');
  assert.deepEqual(uncoveredPlaces(['a#1'], [question(['a#1'], null), question(['a#1'], 'main')]), []);
});

test('ClashPlaces_TheSameTextTwice_IsTwoPlaces (C3)', () => {
  const { clashPlaces } = require('../bin/catch-up.js');
  const one = '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n';
  const [first, second, third] = clashPlaces([{ file: 'a.txt', text: `${one}mid\n${one}end\n${one}` }]);
  assert.equal(second, `${first}.2`);
  assert.equal(third, `${first}.3`);
});

test('CatchUpFinish_StagedEditToAFileThatDidNotClash_Refused (C4)', () => {
  const r = clashRepo();
  advanceMain(r, { 'other.txt': 'main\n' });
  const tip = head(r);
  openClash(r);
  resolve(r);
  write(r, 'other.txt', 'typed during the resolution\n');
  git(r.wt, 'add', 'other.txt');
  refused(run(r, 'catch-up-finish'), tip, r, /not a clashing file: other\.txt/);
});

test('Behind_CountsTheFeatureBranch_NotWhateverIsCheckedOut (C5)', () => {
  const r = originRepo();
  commit(r.wt, { 'a.txt': 'a\n' }, 'story one');
  assert.equal(run(r, 'behind').code, 0);
  advanceMain(r, { 'c.txt': 'c\n' });
  git(r.wt, 'fetch', '-q', 'origin');
  git(r.wt, 'checkout', '-q', '-b', 'elsewhere', 'origin/main');
  const moved = run(r, 'behind');
  assert.notEqual(moved.code, 0, moved.out);
  assert.doesNotMatch(moved.out, /^behind: 0/m);
});

test('CatchUpFinish_SubmoduleNotCheckedOut_NamesTheCommandThenFinishes (C6)', () => {
  const r = originRepo();
  const link = (dir, sha, message) => {
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    git(dir, 'update-index', '--add', '--cacheinfo', `160000,${sha},lib`);
    git(dir, 'commit', '-q', '-m', message);
  };
  link(r.wt, '1'.repeat(40), 'ours');
  link(r.other, '2'.repeat(40), 'theirs');
  git(r.other, 'push', '-q', 'origin', 'main');
  const tip = head(r);
  openClash(r);

  const open = run(r, 'catch-up-finish');
  refused(open, tip, r, /lib/);
  assert.ok(open.out.includes(`update-index --cacheinfo 160000,${'2'.repeat(40)},'lib'`), open.out);

  git(r.wt, 'update-index', '--cacheinfo', `160000,${'2'.repeat(40)},lib`);
  const done = run(r, 'catch-up-finish');
  assert.equal(done.code, 0, done.out);
  assert.match(git(r.wt, 'ls-tree', 'HEAD', 'lib'), new RegExp('2'.repeat(40)));
});

// The printed command is run in a shell, and a path is text someone else committed.
test('CatchUpFinish_SubmodulePathInThePrintedCommand_IsNeverRunByTheShell (C6)', { skip: process.platform === 'win32' ? 'runs the command with sh' : false }, () => {
  const r = originRepo();
  const name = "lib $(touch pwned) it's";
  const link = (dir, sha, message) => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    git(dir, 'update-index', '--add', '--cacheinfo', `160000,${sha},${name}`);
    git(dir, 'commit', '-q', '-m', message);
  };
  link(r.wt, '1'.repeat(40), 'ours');
  link(r.other, '2'.repeat(40), 'theirs');
  git(r.other, 'push', '-q', 'origin', 'main');
  openClash(r);

  const open = run(r, 'catch-up-finish');
  const commands = [...open.out.matchAll(/(git -C .*)$/gm)].map((m) => m[1]);
  assert.equal(commands.length, 3, open.out);
  const shell = (command) => {
    const done = spawnSync('sh', ['-c', command], { cwd: r.wt, encoding: 'utf8' });
    assert.equal(done.status, 0, `${command}: ${done.stderr}`);
    assert.ok(!fs.existsSync(path.join(r.wt, 'pwned')), `${command} ran part of the path`);
    return git(r.wt, 'ls-files', '-s', '--', name);
  };
  const [ours, theirs, remove] = commands;
  assert.ok(shell(theirs).includes('2'.repeat(40)), "the base branch's side");
  assert.ok(shell(ours).includes('1'.repeat(40)), "this branch's side");
  assert.equal(shell(remove), '', 'removed');
});

test('CatchUp_Restart_KeepsTheNewIgnoreLine (C7)', () => {
  const r = originRepo({ 'app.txt': 'total = 1\n', 'CHANGELOG.md': '# Changes\n', '.gitleaksignore': 'old-line\n' });
  commit(r.wt, { 'app.txt': 'total = 2\n' }, 'story one');
  advanceMain(r, { 'app.txt': 'total = 3\n' });
  openClash(r);
  write(r, '.gitleaksignore', 'old-line\nnew-line\n');
  const again = answered(r);
  assert.equal(again.code, 6, again.out);
  assert.equal(read(r, '.gitleaksignore'), 'old-line\nnew-line\n');
  write(r, 'app.txt', 'total = 3\n');
  const done = run(r, 'catch-up-finish');
  assert.equal(done.code, 0, done.out);
  assert.match(git(r.wt, 'show', 'HEAD:.gitleaksignore'), /new-line/);
});

test('CatchUpFinish_LongMarkerAndUntouchedFile_Refused (C8)', () => {
  const r = clashRepo({ deleted: true });
  const tip = head(r);
  openClash(r);
  resolve(r);
  write(r, 'app.txt', 'total = 3\n>>>>>>>>> origin/main\n');
  refused(run(r, 'catch-up-finish'), tip, r, /marker.*app\.txt/);
  write(r, 'app.txt', 'total = 3\n');
  refused(run(r, 'catch-up-finish'), tip, r, /old\.txt/);
  git(r.wt, 'add', 'old.txt'); // this branch's version is the answer
  const done = run(r, 'catch-up-finish');
  assert.equal(done.code, 0, done.out);
  assert.equal(git(r.wt, 'show', 'HEAD:old.txt'), 'old, kept');
});

test('CatchUpFinish_Stopped_LeavesNoIndexCopyBehind (R14)', () => {
  const r = clashRepo();
  openClash(r);
  write(r, 'app.txt', 'total = 3 PLANTED-FIND\n');
  write(r, 'CHANGELOG.md', '# Changes\n- theirs\n');
  const temp = fs.mkdtempSync(path.join(r.root, 'temp-'));
  r.env = { TMPDIR: temp, TEMP: temp, TMP: temp };
  const c = run(r, 'catch-up-finish');
  assert.equal(c.code, 8, c.out);
  assert.deepEqual(fs.readdirSync(temp).filter((f) => f.startsWith('catch-up-index-')), []);
});

// The person's own `.gitleaksignore` lines, not committed, stay through every catch-up (C9).
const IGNORE = '.gitleaksignore';
const ignoreLines = (r) => read(r, IGNORE).split('\n').filter(Boolean).sort();
const ignoreRepo = (main = {}) => {
  const r = originRepo({ 'app.txt': 'total = 1\n', [IGNORE]: 'old-line\n' });
  commit(r.wt, { 'app.txt': 'total = 2\n' }, 'story one');
  advanceMain(r, { 'app.txt': 'total = 3\n', ...main });
  return r;
};

test('CatchUp_Restart_KeepsAStagedIgnoreLine (C9)', () => {
  const r = ignoreRepo();
  openClash(r);
  write(r, IGNORE, 'old-line\nnew-line\n');
  git(r.wt, 'add', IGNORE);
  const again = answered(r);
  assert.equal(again.code, 6, again.out);
  assert.deepEqual(ignoreLines(r), ['new-line', 'old-line']);
});

test('CatchUp_MainChangedTheIgnoreFile_BothLinesKeptOnce (C10)', () => {
  const main = { [IGNORE]: 'old-line\nmain-line\nshared-line\n' };
  const mine = 'old-line\nnew-line\nshared-line\n';
  const all = ['main-line', 'new-line', 'old-line', 'shared-line'];

  const clash = ignoreRepo(main);
  write(clash, IGNORE, mine);
  const first = run(clash, 'catch-up');
  assert.equal(first.code, 7, first.out);
  assert.deepEqual(ignoreLines(clash), ['new-line', 'old-line', 'shared-line'], 'undone: the branch version and the new lines');
  writeQuestions(clash.home, { feature: '1' }, [question(placesIn(first.out), 'main')]);
  const open = answered(clash);
  assert.equal(open.code, 6, open.out);
  assert.deepEqual(ignoreLines(clash), all);
  write(clash, 'app.txt', 'total = 3\n');
  const done = run(clash, 'catch-up-finish');
  assert.equal(done.code, 0, done.out);
  assert.match(git(clash.wt, 'show', `HEAD:${IGNORE}`), /new-line/);

  const clean = originRepo({ [IGNORE]: 'old-line\n' });
  advanceMain(clean, main);
  write(clean, IGNORE, mine);
  git(clean.wt, 'add', IGNORE);
  const merged = run(clean, 'catch-up');
  assert.equal(merged.code, 0, merged.out);
  assert.deepEqual(ignoreLines(clean), all);
});

test('CatchUp_MainAddsTheIgnoreFile_UntrackedLinesKept (C11)', () => {
  const r = originRepo();
  advanceMain(r, { [IGNORE]: 'main-line\n' });
  write(r, IGNORE, 'new-line\n');
  const c = run(r, 'catch-up');
  assert.equal(c.code, 0, c.out);
  assert.deepEqual(ignoreLines(r), ['main-line', 'new-line']);
});

test('CatchUp_MergeFails_IgnoreLinesKept (C12)', () => {
  const r = originRepo({ [IGNORE]: 'old-line\n' });
  commit(r.wt, { 'a.txt': 'a\n' }, 'story one');
  advanceMain(r, { [IGNORE]: 'old-line\nmain-line\n' });
  const hooks = fs.mkdtempSync(path.join(r.root, 'hooks-'));
  fs.writeFileSync(path.join(hooks, 'pre-merge-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  git(r.wt, 'config', 'core.hooksPath', hooks);
  write(r, IGNORE, 'old-line\nnew-line\n');
  const c = run(r, 'catch-up');
  assert.equal(c.code, 1, c.out);
  assert.match(c.out, /git merge failed/);
  assert.ok(!openMerge(r));
  assert.deepEqual(ignoreLines(r), ['new-line', 'old-line']);
});

test('CatchUp_StoppedRunHeldTheLines_NextRunPutsThemBack (C13)', () => {
  const r = originRepo({ [IGNORE]: 'old-line\n' });
  const held = path.resolve(r.wt, git(r.wt, 'rev-parse', '--git-path', 'catch-up-ignore-lines'));
  fs.writeFileSync(held, 'new-line\n');
  const c = run(r, 'catch-up');
  assert.equal(c.code, 0, c.out);
  assert.deepEqual(ignoreLines(r), ['new-line', 'old-line']);
});

test('CatchUp_IgnoreFileItselfClashes_SaidAndNothingLost (C14)', () => {
  const r = originRepo({ [IGNORE]: 'old-line\n' });
  commit(r.wt, { [IGNORE]: 'old-line\nbranch-line\n' }, 'story one');
  advanceMain(r, { [IGNORE]: 'old-line\nmain-line\n' });
  write(r, IGNORE, 'old-line\nbranch-line\nnew-line\n');
  const first = run(r, 'catch-up');
  assert.equal(first.code, 7, first.out);
  assert.deepEqual(ignoreLines(r), ['branch-line', 'new-line', 'old-line']);
  writeQuestions(r.home, { feature: '1' }, [question(placesIn(first.out), 'main')]);
  const open = answered(r);
  assert.equal(open.code, 6, open.out);
  assert.match(open.out, /\.gitleaksignore itself clashes.*keep/);
  assert.doesNotMatch(open.out, /new-line/);
  for (const line of ['branch-line', 'main-line', 'new-line']) assert.ok(read(r, IGNORE).includes(line), line);
});
