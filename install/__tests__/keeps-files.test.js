'use strict';

// The installer never deletes or overwrites a file a person made or edited without keeping it, and says what
// it kept. Every test drives install.js against temp projects with a temp home: no network, no real home.

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');
const INSTALL_JS = path.join(REPO, 'install', 'install.js');

let tmp;
test.before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-keeps-'));
  fs.mkdirSync(path.join(tmp, 'bin'));
  for (const tool of ['az', 'gh', 'td']) {
    fs.writeFileSync(path.join(tmp, 'bin', tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(tmp, 'bin', `${tool}.cmd`), '@exit /b 0\r\n');
  }
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
// Every file under a folder with its text, links and their targets not followed.
const tree = (dir, rel = '') => (fs.existsSync(path.join(dir, rel)) ? fs.readdirSync(path.join(dir, rel), { withFileTypes: true }) : [])
  .flatMap((e) => {
    const child = path.join(rel, e.name);
    if (e.isDirectory()) return tree(dir, child);
    return [[child.split(path.sep).join('/'), e.isFile() ? fs.readFileSync(path.join(dir, child), 'utf8') : 'link']];
  });

function run(home, args) {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return spawnSync(process.execPath, [INSTALL_JS, ...args], {
    encoding: 'utf8', input: '', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, [key]: `${path.join(tmp, 'bin')}${path.delimiter}${process.env[key]}` },
  });
}

// A temp home with projects in it, and the installer run against them.
function sandbox() {
  const home = fs.mkdtempSync(path.join(tmp, 'home-'));
  const ok = (args) => {
    const r = run(home, args);
    assert.strictEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  const project = (name = 'app') => {
    const dir = path.join(home, name);
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    const at = (rel) => path.join(dir, '.claude', ...rel.split('/'));
    const p = {
      dir, at,
      has: (rel) => fs.existsSync(at(rel)),
      read: (rel) => fs.readFileSync(at(rel), 'utf8'),
      write: (rel, text) => put(at(rel), text),
      manifest: () => JSON.parse(fs.readFileSync(at('.harness-manifest.json'), 'utf8')),
      editManifest: (change) => put(at('.harness-manifest.json'), JSON.stringify(change(p.manifest()), null, 2)),
      install: (more = []) => ok(['--yes', '--project', dir, '--local', REPO, '--tracker', 'local', '--code-platform', 'none', '--name', 'Test Person', '--project-name', 'Demo', ...more]),
      update: (more = []) => ok(['--yes', '--update', '--project', dir, ...more]),
      switchTo: (tracker, more = []) => ok(['--switch-tracker', tracker, '--project', dir, ...more]),
      try: (args) => run(home, [...args, '--project', dir]),
    };
    return p;
  };
  // The copies the installer kept, as [path below the safe place, text].
  const kept = () => tree(path.join(home, '.claude', '.harness-kept'));
  return { home, project, kept, keptAs: (rel) => kept().filter(([f]) => f.endsWith(`/${rel}`)).map(([, text]) => text) };
}

// A small harness release holding only these files.
function release(files) {
  const dir = fs.mkdtempSync(path.join(tmp, 'release-'));
  for (const [rel, text] of Object.entries({ VERSION: '99.0.0\n', ...files })) put(path.join(dir, ...rel.split('/')), text);
  return ['--source', dir, '--local', dir];
}
const withoutFingerprints = (m) => {
  const { fingerprints: _f, fingerprintsAt: _a, ...rest } = m;
  return rest;
};
const EDIT = '\n# my own edit\n';
const roster = (note) => JSON.stringify({ schemaVersion: 2, pipeline: [], roles: {}, note });

// ── 1: --switch-tracker ──────────────────────────────────────────────────────

test('--switch-tracker leaves a script of the person\'s own in trackers/active', () => {
  const p = sandbox().project();
  p.install(['--tracker', 'github']);
  p.write('trackers/active/my-own.sh', '# mine\n');
  p.switchTo('local');
  assert.ok(p.has('trackers/active/my-own.sh'), 'the person\'s own script was deleted');
  assert.strictEqual(p.read('trackers/active/my-own.sh'), '# mine\n');
  assert.ok(!p.has('trackers/active/add-to-project.sh'), 'an unedited script only github has should go');
});

test('--switch-tracker keeps a copy of an adapter script the person edited, and names it', () => {
  const box = sandbox();
  const p = box.project();
  p.install(['--tracker', 'github']);
  const edited = ['get-issue.sh', 'add-to-project.sh'].map((f) => [f, p.read(`trackers/active/${f}`) + EDIT]);
  for (const [f, text] of edited) p.write(`trackers/active/${f}`, text);
  const out = p.switchTo('local');
  for (const [f, text] of edited) {
    assert.deepStrictEqual(box.keptAs(`trackers/active/${f}`), [text], `${f} was not kept`);
    assert.match(out, new RegExp(`Kept your copy of trackers/active/${f}: .*harness-kept`));
  }
  assert.strictEqual(box.kept().length, 2, 'an unedited script was copied too');
  assert.ok(!p.read('trackers/active/get-issue.sh').includes('my own edit'));
});

test('--switch-tracker records what it wrote, so the next switch and update find nothing edited', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  p.switchTo('github');
  assert.ok(p.manifest().installedFiles.includes('trackers/active/add-to-project.sh'));
  p.switchTo('local');
  assert.ok(!p.has('trackers/active/add-to-project.sh'));
  assert.ok(!p.manifest().installedFiles.includes('trackers/active/add-to-project.sh'));
  p.update();
  assert.deepStrictEqual(box.kept(), []);
});

test('--update leaves a script of the person\'s own in both adapter folders', () => {
  const p = sandbox().project();
  p.install(['--code-platform', 'github']);
  const own = ['trackers/active/get-pr-review-threads.sh', 'trackers/active/my-own.sh', 'code-platform/active/my-own.sh'];
  for (const rel of own) p.write(rel, `# mine ${rel}\n`);
  p.update();
  for (const rel of own) assert.strictEqual(p.has(rel) && p.read(rel), `# mine ${rel}\n`, rel);
});

// ── 2: harness-roles.json ────────────────────────────────────────────────────

test('--update keeps an edited harness-roles.json and writes the new one beside it', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const shipped = p.read('harness-roles.json');
  const mine = JSON.stringify({ ...JSON.parse(shipped), mine: true });
  p.write('harness-roles.json', mine);
  for (let i = 0; i < 2; i++) {
    const out = p.update();
    assert.strictEqual(p.read('harness-roles.json'), mine, `update ${i + 1} replaced the edited roster`);
    assert.strictEqual(p.read('harness-roles.new.json'), shipped);
    assert.match(out, /Kept your harness-roles\.json.*harness-roles\.new\.json/);
  }
  // Once the person takes the new one, the file beside it goes.
  p.write('harness-roles.json', shipped);
  p.update();
  assert.ok(!p.has('harness-roles.new.json'));
});

test('an edited harness-roles.json of a format this version cannot read is replaced, and kept', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const old = JSON.stringify({ schemaVersion: 1, pipeline: ['navigator'], roles: {} });
  p.write('harness-roles.json', old);
  p.update();
  assert.strictEqual(JSON.parse(p.read('harness-roles.json')).schemaVersion, 2);
  assert.deepStrictEqual(box.keptAs('harness-roles.json'), [old]);
});

// ── 3: names the harness prunes ──────────────────────────────────────────────

test('--update of a solo install leaves the person\'s own skill named sprint-plan', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  p.write('skills/sprint-plan/SKILL.md', 'my own sprint plan\n');
  const out = p.update();
  assert.ok(p.has('skills/sprint-plan/SKILL.md'), 'the person\'s own skill was deleted');
  assert.strictEqual(p.read('skills/sprint-plan/SKILL.md'), 'my own sprint plan\n');
  assert.doesNotMatch(out, /verification FAILED/);
});

test('--update leaves the person\'s own files under every name the harness retired', () => {
  const p = sandbox().project();
  p.install();
  const own = ['skills/troubleshoot/SKILL.md', 'agents/story-plan-agent.md', 'hooks/plan-lint-check.js'];
  for (const rel of own) p.write(rel, `mine: ${rel}\n`);
  const out = p.update();
  for (const rel of own) assert.strictEqual(p.has(rel) && p.read(rel), `mine: ${rel}\n`, rel);
  assert.doesNotMatch(out, /verification FAILED/);
});

test('an install over a folder of the person\'s own keeps a copy of each file it replaces, and names it', () => {
  const box = sandbox();
  const p = box.project();
  const own = ['agents/evaluator-agent.md', 'skills/tdd/SKILL.md', 'rules/modules.md', 'harness-roles.json', 'settings.json'];
  for (const rel of own) p.write(rel, `mine: ${rel}\n`);
  p.write('skills/tdd/notes.md', 'my notes\n');
  const out = p.install();
  for (const rel of own) {
    assert.deepStrictEqual(box.keptAs(rel), [`mine: ${rel}\n`], `${rel} was not kept`);
    assert.ok(out.includes(`Kept your copy of ${rel}: `), `${rel} not named: ${out}`);
  }
  assert.strictEqual(p.read('skills/tdd/notes.md'), 'my notes\n');
  assert.ok(!p.manifest().installedFiles.includes('skills/tdd/notes.md'));
});

test('an install over an old one removes a retired skill, and leaves the person\'s own file in it', () => {
  const p = sandbox().project();
  p.install();
  const old = 'skills/troubleshoot/SKILL.md';
  p.write(old, 'description: Deep behavioral bug investigation\n');
  p.write('skills/troubleshoot/notes.md', 'my notes\n');
  const out = p.install();
  assert.match(out, /Retired: removed \/troubleshoot/);
  assert.ok(!p.has(old));
  assert.strictEqual(p.read('skills/troubleshoot/notes.md'), 'my notes\n');
  assert.match(out, /left skills\/troubleshoot\/notes\.md in place/);
});

test('a second install keeps a copy of an edited harness file, and only of that one', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const mine = p.read('agents/evaluator-agent.md') + EDIT;
  p.write('agents/evaluator-agent.md', mine);
  p.install(['--name', 'Another Name']);
  assert.deepStrictEqual(box.kept().map(([, text]) => text), [mine]);
});

test('a new version keeps a copy of an edited file it overwrites and of one it no longer ships', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  p.update(release({ 'agents/a.md': 'a1\n', 'agents/b.md': 'b1\n', 'agents/c.md': 'c1\n', 'agents/d.md': 'd1\n' }));
  p.write('agents/a.md', 'a1\nmine\n');
  p.write('agents/b.md', 'b1\nmine\n');
  const out = p.update(release({ 'agents/a.md': 'a2\n', 'agents/d.md': 'd2\n' }));
  assert.strictEqual(p.read('agents/a.md'), 'a2\n');
  assert.strictEqual(p.read('agents/d.md'), 'd2\n');
  assert.ok(!p.has('agents/b.md') && !p.has('agents/c.md'));
  assert.deepStrictEqual(box.kept().map(([f, text]) => [f.split('/').slice(-2).join('/'), text]).sort(),
    [['agents/a.md', 'a1\nmine\n'], ['agents/b.md', 'b1\nmine\n']]);
  assert.strictEqual(out.match(/Kept your copy of/g).length, 2);
});

// ── 4: placeholder words in the person's own files ───────────────────────────

test('install, --update and --switch-tracker leave YOUR_ words in the person\'s own files', () => {
  const p = sandbox().project();
  const text = 'YOUR_NAME of YOUR_PROJECT_NAME, ADO_PROJECT="YOUR_ADO_PROJECT"\n';
  const own = [
    'skills/mine/SKILL.md', 'skills/tdd/notes.md', 'agents/mine.md', 'rules/mine.md', 'hooks/mine.js',
    'trackers/active/mine.sh', 'code-platform/active/mine.sh',
  ];
  for (const rel of own) p.write(rel, text);
  const unchanged = (step) => { for (const rel of own) assert.strictEqual(p.read(rel), text, `${step} changed ${rel}`); };
  p.install(['--code-platform', 'azure-repos', '--ado-project', 'Board']);
  unchanged('install');
  assert.ok(p.read('agents/chief-operator.md').includes('Test Person'), 'companion: the harness\'s own files are filled');
  const out = p.update(['--ado-project', 'Other']);
  unchanged('--update');
  assert.doesNotMatch(out, /\[PLACEHOLDER\].*mine/);
  p.switchTo('ado', ['--ado-project', 'Third']);
  unchanged('--switch-tracker');
});

test('an install leaves YOUR_ words in task files that were already there', () => {
  const p = sandbox().project();
  put(path.join(p.dir, 'tasks', 'notes.md'), 'my notes on YOUR_PRD_MODE\n');
  p.install();
  assert.strictEqual(fs.readFileSync(path.join(p.dir, 'tasks', 'notes.md'), 'utf8'), 'my notes on YOUR_PRD_MODE\n');
});

// ── 5: snapshots ─────────────────────────────────────────────────────────────

test('updates of one project keep its 3 newest snapshots and never delete another\'s or an old-style one', () => {
  const box = sandbox();
  const [a, b] = [box.project('a'), box.project('b')];
  const small = release({ 'agents/a.md': 'a\n' });
  const backups = path.join(box.home, '.claude', '.harness-backups');
  const list = () => (fs.existsSync(backups) ? fs.readdirSync(backups) : []);
  a.install();
  b.install();
  b.update(small);
  const ofB = list();
  assert.strictEqual(ofB.length, 1);
  for (let i = 0; i < 5; i++) put(path.join(backups, `2020010100000${i}0`, 'agents', 'x.md'), 'old style\n');
  const before = list();
  for (let i = 0; i < 5; i++) a.update(small);
  for (const name of before) assert.ok(list().includes(name), `${name} was deleted`);
  assert.strictEqual(list().length, before.length + 3);
});

// ── 6: the person's own file inside a harness skill ──────────────────────────

test('a person\'s own file in a harness skill is not recorded, and stays when the skill is retired', () => {
  const p = sandbox().project();
  p.install();
  p.write('skills/tdd/notes.md', 'my notes\n');
  p.update();
  assert.ok(!p.manifest().installedFiles.includes('skills/tdd/notes.md'), 'it was recorded as installed');
  p.update(release({ 'agents/a.md': 'a\n' }));
  assert.ok(p.has('skills/tdd/notes.md'), 'the person\'s own file was deleted');
  assert.ok(!p.has('skills/tdd/SKILL.md'));
  assert.ok(!p.has('skills/debug'), 'a retired skill with nothing of the person\'s own goes whole');
});

// ── 7: a login in the repo URL ───────────────────────────────────────────────

const token = () => `tok${crypto.randomBytes(9).toString('hex')}`;

test('an install with a login in --repo-url stores and prints none of it', () => {
  const [a, b] = [token(), token()];
  const p = sandbox().project();
  const out = p.install(['--repo-url', `https://user:${a}/${b}@example.test/h.git`]);
  assert.strictEqual(p.manifest().update.repoUrl, 'https://example.test/h.git');
  const everything = JSON.stringify(tree(p.dir)) + out;
  for (const secret of [a, b]) assert.ok(!everything.includes(secret), 'part of the token was written or printed');
});

for (const mode of [['--check'], ['--update'], ['--update', '--dry-run']]) {
  test(`${mode.join(' ')} prints no part of a token holding a slash or a quote`, () => {
    const parts = [token(), token(), token()];
    const p = sandbox().project();
    p.install();
    p.editManifest((m) => ({ ...m, update: { repoUrl: `https://user:${parts.join('/').replace('/', "'")}@127.0.0.1:1/h.git`, channel: 'latest' } }));
    const r = p.try(mode);
    const out = r.stdout + r.stderr;
    assert.match(out, /127\.0\.0\.1:1\/h\.git/);
    for (const secret of parts) assert.ok(!out.includes(secret), 'part of the token was printed');
    assert.match(out, /credential helper/);
    assert.match(out, /--local/);
  });
}

for (const mode of ['--update', '--switch-tracker']) {
  test(`${mode} takes a login out of the manifest, and out of the snapshot`, () => {
    const secret = token();
    const box = sandbox();
    const p = box.project();
    p.install();
    p.editManifest((m) => ({ ...m, update: { ...m.update, repoUrl: `https://user:${secret}@example.test/h.git` } }));
    const out = mode === '--update' ? p.update() : p.switchTo('github');
    assert.strictEqual(p.manifest().update.repoUrl, 'https://example.test/h.git');
    assert.ok(!(out + JSON.stringify(tree(box.home))).includes(secret), 'the token is still somewhere');
  });
}

test('--update takes the login out of the manifest even when the fetch then fails', () => {
  const secret = token();
  const p = sandbox().project();
  p.install();
  p.editManifest((m) => ({ ...m, update: { repoUrl: `https://user:${secret}@127.0.0.1:1/h.git`, channel: 'latest' } }));
  assert.strictEqual(p.try(['--update']).status, 1);
  assert.strictEqual(p.manifest().update.repoUrl, 'https://127.0.0.1:1/h.git');
});

// ── An older manifest: nobody can tell who wrote what ────────────────────────

test('without fingerprints, a differing file is copied before it is replaced, with one line in total', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  p.editManifest(withoutFingerprints);
  const edited = ['agents/evaluator-agent.md', 'agents/debug-agent.md', 'rules/modules.md', 'harness-roles.json'].map((rel) => [rel, p.read(rel) + '\n']);
  for (const [rel, text] of edited) p.write(rel, text);
  const out = p.update();
  assert.strictEqual(box.kept().length, 4);
  for (const [rel, text] of edited) assert.deepStrictEqual(box.keptAs(rel), [text], rel);
  assert.strictEqual(out.split('\n').filter((l) => l.includes('.harness-kept')).length, 1, out);
  p.update();
  assert.strictEqual(box.kept().length, 4, 'the next update has fingerprints and finds nothing edited');
});

test('without fingerprints, a recorded file inside a skill that is still shipped is left in place', () => {
  const p = sandbox().project();
  p.install();
  p.write('skills/tdd/notes.md', 'my notes\n');
  // An older installer listed every file it found in the folder.
  p.editManifest((m) => ({ ...withoutFingerprints(m), installedFiles: [...m.installedFiles, 'skills/tdd/notes.md'] }));
  for (let i = 0; i < 2; i++) p.update();
  assert.ok(p.has('skills/tdd/notes.md'), 'a file that may be the person\'s own was deleted');
  assert.ok(!p.manifest().installedFiles.includes('skills/tdd/notes.md'));
});

test('without fingerprints, a recorded file that has to go is copied first', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  p.write('agents/long-gone.md', 'maybe edited\n');
  p.editManifest((m) => ({ ...withoutFingerprints(m), installedFiles: [...m.installedFiles, 'agents/long-gone.md'] }));
  p.update();
  assert.ok(!p.has('agents/long-gone.md'));
  assert.deepStrictEqual(box.keptAs('agents/long-gone.md'), ['maybe edited\n']);
});

test('fingerprints an older installer left behind when it changed the files are not trusted', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  p.write('agents/debug-agent.md', 'as another version wrote it\n');
  p.editManifest((m) => ({ ...m, updatedAt: '2030-01-01T00:00:00.000Z' }));
  const out = p.update();
  assert.deepStrictEqual(box.keptAs('agents/debug-agent.md'), ['as another version wrote it\n']);
  assert.doesNotMatch(out, /Kept your copy of/);
});

// ── The safe place ───────────────────────────────────────────────────────────

for (const [what, args] of [['--update', ['--update', '--yes']], ['--switch-tracker', ['--switch-tracker', 'github']]]) {
  test(`${what} stops, and leaves the file as it is, when the copy cannot be kept`, () => {
    const box = sandbox();
    const p = box.project();
    p.install();
    const mine = p.read('trackers/active/get-issue.sh') + EDIT;
    p.write('trackers/active/get-issue.sh', mine);
    put(path.join(box.home, '.claude', '.harness-kept'), 'a file where the folder should be\n');
    const r = p.try(args);
    assert.strictEqual(r.status, 1, r.stdout);
    assert.match(r.stderr, /could not keep a copy of trackers\/active\/get-issue\.sh/i);
    assert.strictEqual(p.read('trackers/active/get-issue.sh'), mine);
  });
}

test('kept copies are not counted by the snapshot limit, and one never replaces another', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const small = release({ 'agents/a.md': 'a\n' });
  p.update(small);
  for (let i = 0; i < 5; i++) {
    p.write('agents/a.md', `edit ${i}\n`);
    p.update(small);
  }
  assert.deepStrictEqual(box.keptAs('agents/a.md').sort(), [0, 1, 2, 3, 4].map((i) => `edit ${i}\n`));
});

// ── --dry-run ────────────────────────────────────────────────────────────────

for (const [what, args] of [
  ['--update', ['--update', '--yes']],
  ['--switch-tracker', ['--switch-tracker', 'github']],
  ['a second install', ['--yes', '--local', REPO, '--tracker', 'local', '--code-platform', 'none']],
]) {
  test(`--dry-run of ${what} names what it would keep, and writes nothing`, () => {
    const box = sandbox();
    const p = box.project();
    p.install();
    p.write('trackers/active/get-issue.sh', p.read('trackers/active/get-issue.sh') + EDIT);
    const before = tree(box.home);
    const r = p.try([...args, '--dry-run']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /Would keep your copy of trackers\/active\/get-issue\.sh/);
    assert.deepStrictEqual(tree(box.home), before);
  });
}

test('--uninstall --dry-run removes nothing', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const before = tree(box.home);
  const r = p.try(['--uninstall', '--yes', '--dry-run']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /dry run/i);
  assert.deepStrictEqual(tree(box.home), before);
});

// ── The same on every platform ───────────────────────────────────────────────

test('a file that differs only in its line endings is not an edited one', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const rel = 'agents/debug-agent.md';
  p.write(rel, p.read(rel).replace(/\r?\n/g, '\r\n'));
  p.update(release({ [rel]: 'new\n' }));
  assert.strictEqual(p.read(rel), 'new\n');
  assert.deepStrictEqual(box.kept(), []);
});

test('a manifest with backslashes is read as the same paths, and one that leads outside is ignored', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  put(path.join(p.dir, 'outside.md'), 'outside\n');
  p.editManifest((m) => ({
    ...m,
    installedFiles: [...m.installedFiles.map((f) => f.split('/').join('\\')), '../outside.md'],
    fingerprints: { ...Object.fromEntries(Object.entries(m.fingerprints || {}).map(([f, h]) => [f.split('/').join('\\'), h])) },
  }));
  p.update(release({ 'agents/a.md': 'a\n' }));
  assert.ok(!p.has('agents/debug-agent.md'), 'a recorded file with a backslash path was not recognised');
  assert.deepStrictEqual(box.kept(), []);
  assert.strictEqual(fs.readFileSync(path.join(p.dir, 'outside.md'), 'utf8'), 'outside\n');
});

test('a file whose name changed only in case is not deleted after it is written', () => {
  const p = sandbox().project();
  p.install();
  p.update(release({ 'agents/Name.md': 'one\n' }));
  p.update(release({ 'agents/name.md': 'two\n' }));
  assert.strictEqual(p.read('agents/name.md'), 'two\n');
});

test('a link the person put in place of a harness file is named when it is replaced', () => {
  const p = sandbox().project();
  p.install();
  const theirs = path.join(p.dir, 'theirs.md');
  fs.writeFileSync(theirs, 'YOUR_NAME theirs\n');
  fs.rmSync(p.at('agents/debug-agent.md'));
  fs.symlinkSync(theirs, p.at('agents/debug-agent.md'));
  const out = p.update();
  assert.ok(out.includes('agents/debug-agent.md') && out.includes(theirs), out);
  assert.strictEqual(fs.readFileSync(theirs, 'utf8'), 'YOUR_NAME theirs\n');
});

test('a single file linked to the harness source is replaced, and the source is not written', () => {
  const p = sandbox().project();
  p.install();
  const args = release({ 'agents/helper.md': 'Ask YOUR_NAME\n' });
  const source = path.join(args[1], 'agents', 'helper.md');
  fs.symlinkSync(source, p.at('agents/helper.md'));
  p.update(args);
  assert.ok(!fs.lstatSync(p.at('agents/helper.md')).isSymbolicLink(), 'the link is still there');
  assert.strictEqual(p.read('agents/helper.md'), 'Ask Test Person\n');
  assert.strictEqual(fs.readFileSync(source, 'utf8'), 'Ask YOUR_NAME\n');
});

test('a linked harness-roles.json is left as it is, with the new one beside it', () => {
  const p = sandbox().project();
  p.install();
  const theirs = path.join(p.dir, 'roles.json');
  fs.writeFileSync(theirs, roster('theirs'));
  fs.rmSync(p.at('harness-roles.json'));
  fs.symlinkSync(theirs, p.at('harness-roles.json'));
  p.update();
  assert.strictEqual(fs.readFileSync(theirs, 'utf8'), roster('theirs'));
  assert.ok(p.has('harness-roles.new.json'));
});
