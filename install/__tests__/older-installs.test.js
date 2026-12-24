'use strict';

// Installs of an older version, and the ways people link their folders: what worked before works on, and a file
// nobody edited is never called the person's.

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { REPO, put, tree, sandbox, release, withoutFingerprints, roster } = require('./sandbox.js');
const updater = require('../lib/updater.js');

const INSTALL = ['--yes', '--local', REPO, '--tracker', 'local', '--code-platform', 'none'];
// An install whose manifest an older installer wrote: it lists the files and has no fingerprints.
const olderInstall = () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  p.editManifest(withoutFingerprints);
  return { box, p };
};

// ── A tracker switch, or a second install, on an older install ───────────────

test('a tracker switch on an older install does not make the next update call unedited files the person\'s', () => {
  const { box, p } = olderInstall();
  const before = p.read('harness-roles.json');
  p.switchTo('github');
  const out = p.update(release({
    'agents/debug-agent.md': 'new\n', 'rules/modules.md': 'new\n', 'templates/harness-roles.solo.json': roster('new'),
  }));
  assert.doesNotMatch(out, /Kept your/);
  assert.match(out, /no record of who wrote/);
  assert.strictEqual(p.read('harness-roles.json'), roster('new'));
  assert.ok(!p.has('harness-roles.new.json'));
  assert.deepStrictEqual(box.keptAs('harness-roles.json'), [before]);
});

test('a second install over an older one still lets the next update remove what is no longer shipped', () => {
  const { box, p } = olderInstall();
  const gone = ['skills/sprint-plan/SKILL.md', 'agents/gone.md'];
  for (const rel of gone) p.write(rel, `old ${rel}\n`);
  p.write('skills/tdd/mine.md', 'mine\n');
  p.write('commands/mine.md', 'mine\n');
  p.editManifest((m) => ({ ...m, installedFiles: [...m.installedFiles, ...gone, 'skills/tdd/mine.md', 'commands/mine.md'] }));
  assert.doesNotMatch(p.install(), /FAILED/);
  assert.doesNotMatch(p.update(), /FAILED/);
  assert.deepStrictEqual(['skills/sprint-plan', 'agents/gone.md'].filter((rel) => p.has(rel)), [], 'still there');
  assert.ok(p.has('skills/tdd/mine.md') && p.has('commands/mine.md'));
  assert.deepStrictEqual(box.keptAs('skills/sprint-plan/SKILL.md'), ['old skills/sprint-plan/SKILL.md\n']);
});

// ── A tasks/ folder shared between worktrees ─────────────────────────────────

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, stdio: 'pipe' });

// A repo with a tasks/ folder, and `p`, a worktree of it whose tasks/ is a link to that one.
function sharedTasks() {
  const box = sandbox();
  const main = path.join(box.home, 'main');
  fs.mkdirSync(path.join(main, 'tasks'), { recursive: true });
  git(main, 'init', '-q');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'x');
  const p = box.project('side');
  fs.rmSync(p.dir, { recursive: true });
  git(main, 'worktree', 'add', '-q', p.dir);
  fs.symlinkSync(path.join(main, 'tasks'), path.join(p.dir, 'tasks'), 'junction');
  return { box, main, p };
}

test('a tasks/ linked to the main folder of the same repository is used as it is', () => {
  const { main, p } = sharedTasks();
  p.install();
  assert.ok(fs.existsSync(path.join(main, 'tasks', 'notes.md')));
  put(path.join(main, 'tasks', 'todo.md'), 'mine\n');
  p.update();
  assert.ok(fs.existsSync(path.join(main, 'tasks', 'todo-manual-backup.md')));
  p.switchTo('github');
});

test('a tasks/ of the main folder linked to one in a worktree is used too', () => {
  const { box, main, p } = sharedTasks();
  fs.unlinkSync(path.join(p.dir, 'tasks'));
  fs.renameSync(path.join(main, 'tasks'), path.join(p.dir, 'tasks'));
  fs.symlinkSync(path.join(p.dir, 'tasks'), path.join(main, 'tasks'), 'junction');
  const side = path.join(p.dir, 'tasks');
  const r = box.at(main).try(INSTALL);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(side, 'notes.md')));
});

test('a file in a shared tasks/ that is itself a link leading elsewhere still stops the run', () => {
  const { box, main, p } = sharedTasks();
  const outside = path.join(box.home, 'outside.md');
  fs.writeFileSync(outside, 'theirs\n');
  fs.symlinkSync(outside, path.join(main, 'tasks', 'tracker-config.md'));
  const r = p.try(INSTALL);
  assert.strictEqual(r.status, 1);
  assert.ok(r.stderr.includes(`${path.join(p.dir, 'tasks', 'tracker-config.md')} -> `), r.stderr);
});

const repoAt = (dir) => { fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true }); git(dir, 'init', '-q'); return path.join(dir, 'tasks'); };
for (const [what, make] of [
  ['another repository', (main, box) => repoAt(path.join(box.home, 'other'))],
  ['a folder in no repository', (main, box) => { const dir = path.join(box.home, 'plain'); fs.mkdirSync(dir); return dir; }],
  ['the .git folder of the same repository', (main) => path.join(main, '.git', 'hooks')],
  ['a folder whose .git file claims to be a worktree of it', (main, box) => {
    const fake = path.join(box.home, 'fake');
    put(path.join(fake, 'tasks', 'x'), 'x\n');
    fs.writeFileSync(path.join(fake, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'side')}\n`);
    return path.join(fake, 'tasks');
  }],
]) {
  test(`a tasks/ linked to ${what} stops an install, naming the link once and how to go on`, () => {
    const { box, main, p } = sharedTasks();
    const to = make(main, box);
    const link = path.join(p.dir, 'tasks');
    fs.unlinkSync(link);
    fs.symlinkSync(to, link, 'junction');
    const before = JSON.stringify(tree(to));
    const r = p.try(INSTALL);
    assert.strictEqual(r.status, 1, r.stdout);
    assert.strictEqual(r.stderr.split(' -> ').length - 1, 1, r.stderr);
    assert.ok(r.stderr.includes(`${link} -> `), r.stderr);
    assert.match(r.stderr, /another worktree of this repository/);
    assert.strictEqual(JSON.stringify(tree(to)), before);
  });
}

// ── What a run says ──────────────────────────────────────────────────────────

test('--switch-tracker says nothing of a Type line that is not there', () => {
  const p = sandbox().project();
  p.install();
  const file = path.join(p.dir, 'tasks', 'tracker-config.md');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('**Type:**'));
  assert.doesNotMatch(p.switchTo('github'), /Type:/);
  fs.writeFileSync(file, '**Type:** Jira\n');
  assert.match(p.switchTo('local'), /names no tracker the harness knows/);
});

test('a dry run of an update that would stop does not say what it would refresh', () => {
  const p = sandbox().project();
  p.install();
  fs.rmSync(p.at('agents/debug-agent.md'));
  put(path.join(p.at('agents/debug-agent.md'), 'x'), 'x\n');
  const out = p.update(['--dry-run']);
  assert.match(out, /The update would stop:/);
  assert.doesNotMatch(out, /would refresh/);
});

// ── Files a rename left behind ───────────────────────────────────────────────

test('the contents earlier versions shipped at a renamed path are on record', () => {
  assert.deepStrictEqual(updater.RETIRED_CONTENT.map(([rel, prints]) => [rel, prints.length]), [
    ['skills/plan-features/references/story-template.md', 1], ['skills/ralph-prd/ralph.sh', 1], ['skills/ralph-prd/ralph.ps1', 1], ['hooks/SECURITY.md', 4],
  ]);
});

test('a renamed file as an earlier version shipped it is removed, and one that was edited stays', () => {
  const p = sandbox().project();
  p.install();
  const text = 'as an old version shipped it\r\n';
  const print = crypto.createHash('sha256').update('as an old version shipped it\n').digest('hex');
  for (const [mine, stays] of [[text, false], [`${text}my edit\n`, true]]) {
    p.write('hooks/SECURITY.md', mine);
    updater.removeRenamed(p.at(''), REPO, [], updater.RENAMED, { shipped: [['hooks/SECURITY.md', [print]]] });
    assert.strictEqual(p.has('hooks/SECURITY.md'), stays, mine);
  }
});

test('a read-only tasks/tracker-config.md does not stop a tracker switch half way', (t) => {
  const p = sandbox().project();
  p.install();
  const file = path.join(p.dir, 'tasks', 'tracker-config.md');
  fs.writeFileSync(file, '**Type:** Local\n');
  fs.chmodSync(file, 0o444);
  try { fs.accessSync(file, fs.constants.W_OK); return t.skip('this user writes read-only files'); } catch { /* as it should be */ }
  assert.match(p.switchTo('github'), /Could not write tasks\/tracker-config\.md/);
  assert.strictEqual(p.manifest().tracker, 'github');
  fs.chmodSync(file, 0o644);
  return undefined;
});
