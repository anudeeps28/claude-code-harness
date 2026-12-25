'use strict';

// A project's .claude folder may come from somebody else: its manifest and its links must not make the installer
// read, write or remove anything outside the project, nor crash it.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { REPO, put, tree, sandbox, run, release, withoutFingerprints } = require('./sandbox.js');

const IS_WINDOWS = process.platform === 'win32';
const link = (to, at) => { fs.rmSync(at, { force: true }); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.symlinkSync(to, at); };
const INSTALL = ['--yes', '--local', REPO, '--tracker', 'local', '--code-platform', 'none'];

// ── 2: values of the manifest that are used as paths ─────────────────────────

for (const [key, value] of [['tracker', '../../../outside'], ['codePlatform', '../../../outside'], ['workflowPack', '../../../outside/x'], ['tracker', { a: 1 }]]) {
  test(`a manifest whose ${key} is ${JSON.stringify(value)} is refused in every mode that reads it`, () => {
    const p = sandbox().project();
    p.install();
    p.editManifest((m) => ({ ...m, [key]: value }));
    const before = JSON.stringify(tree(p.dir));
    for (const mode of [['--check'], ['--update'], ['--update', '--dry-run'], ['--switch-tracker', 'github']]) {
      const r = p.try(mode);
      assert.match(r.stdout + r.stderr, new RegExp(`${key}.*must be one of`), mode.join(' '));
    }
    assert.strictEqual(JSON.stringify(tree(p.dir)), before);
  });
}

test('a manifest that is not an object is refused with a clear message', () => {
  const p = sandbox().project();
  p.install();
  for (const text of ['null', '[]', '"x"']) {
    p.write('.harness-manifest.json', text);
    for (const mode of [['--check'], ['--update'], ['--switch-tracker', 'github']]) {
      const r = p.try(mode);
      assert.match(r.stdout + r.stderr, /not a manifest/, `${mode.join(' ')} ${text}`);
    }
  }
});

// ── 3: links that lead outside the project ───────────────────────────────────

const OUTSIDE = [
  '.claude/settings.json', '.claude/package.json', '.claude/.harness-manifest.json', '.claude/harness-roles.json', '.claude/harness-roles.new.json', '.gitignore',
];
for (const rel of OUTSIDE) {
  test(`--update stops before it changes anything when ${rel} is a link that leads outside the project`, () => {
    const box = sandbox();
    const p = box.project();
    p.install();
    const file = path.join(p.dir, ...rel.split('/'));
    const outside = path.join(box.home, 'outside.json');
    fs.writeFileSync(outside, fs.existsSync(file) ? fs.readFileSync(file) : '{}\n');
    link(outside, file);
    const [before, text] = [JSON.stringify(tree(box.home)), fs.readFileSync(outside, 'utf8')];
    for (const mode of [['--update'], ['--update', '--dry-run'], INSTALL]) {
      const r = p.try(mode);
      assert.strictEqual(r.status, 1, `${mode[0]} did not stop: ${r.stdout}`);
      assert.ok(r.stderr.includes(path.basename(rel)) && /outside the project/.test(r.stderr), r.stderr);
    }
    assert.strictEqual(fs.readFileSync(outside, 'utf8'), text);
    assert.strictEqual(JSON.stringify(tree(box.home)), before);
  });
}

test('a dangling link and a linked docs folder that lead outside stop the run too', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  link(path.join(box.home, 'not-there.json'), p.at('settings.json'));
  assert.strictEqual(p.try(['--update']).status, 1);
  assert.ok(!fs.existsSync(path.join(box.home, 'not-there.json')));
  fs.rmSync(p.at('settings.json'));
  fs.mkdirSync(path.join(box.home, 'elsewhere'));
  fs.rmSync(path.join(p.dir, 'docs'), { recursive: true });
  link(path.join(box.home, 'elsewhere'), path.join(p.dir, 'docs'));
  assert.strictEqual(p.try(['--update']).status, 1);
  assert.deepStrictEqual(fs.readdirSync(path.join(box.home, 'elsewhere')), []);
});

test('an install and a tracker switch stop when a task file they write is a link that leads outside', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const outside = path.join(box.home, 'outside.md');
  fs.writeFileSync(outside, '**Type:** mine\n');
  link(outside, path.join(p.dir, 'tasks', 'tracker-config.md'));
  for (const mode of [INSTALL, ['--switch-tracker', 'github']]) assert.strictEqual(p.try(mode).status, 1, mode[0]);
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), '**Type:** mine\n');
});

test('a linked settings.json.bak is replaced by a real file, and what it points to is not written', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const outside = path.join(box.home, 'outside.json');
  for (const run of [() => p.update(), () => p.install()]) {
    fs.writeFileSync(outside, 'theirs\n');
    link(outside, p.at('settings.json.bak'));
    run();
    assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'theirs\n');
    assert.ok(!fs.lstatSync(p.at('settings.json.bak')).isSymbolicLink());
  }
});

test('a link that stays inside the project is written through', () => {
  const p = sandbox().project();
  p.install();
  const real = path.join(p.dir, 'config', 'settings.json');
  put(real, JSON.stringify({ env: { MINE: '1' } }));
  link(real, p.at('settings.json'));
  p.update();
  assert.ok(fs.lstatSync(p.at('settings.json')).isSymbolicLink());
  const settings = JSON.parse(fs.readFileSync(real, 'utf8'));
  assert.ok(settings.env.MINE === '1' && settings.hooks.PreToolUse);
});

// ── 6: only the person can read what is kept ─────────────────────────────────

test('the folders of kept copies and snapshots are open to their owner only', { skip: IS_WINDOWS }, () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const below = (name) => path.join(box.home, '.claude', name);
  for (const name of ['.harness-kept', '.harness-backups']) fs.mkdirSync(below(name), { mode: 0o755 });
  p.write('agents/debug-agent.md', 'mine\n');
  p.update();
  const open = ['.harness-kept', '.harness-backups'].flatMap((name) => {
    const [first] = fs.readdirSync(below(name));
    const second = name === '.harness-kept' ? [path.join(first, fs.readdirSync(path.join(below(name), first))[0])] : [];
    return ['', first, ...second].map((d) => path.join(below(name), d));
  }).filter((dir) => (fs.statSync(dir).mode & 0o777) !== 0o700);
  assert.deepStrictEqual(open, []);
});

// ── 7 and 8: what a manifest lists ───────────────────────────────────────────

test('a manifest cannot name a file outside the harness\'s own folders for removal', () => {
  const p = sandbox().project();
  p.install();
  const mine = ['settings.local.json', 'learnings/a.json', 'commands/mine.md', 'CLAUDE.md'];
  for (const rel of mine) p.write(rel, '{}\n');
  p.write('agents/old.md', 'old\n');
  p.editManifest((m) => ({ ...withoutFingerprints(m), installedFiles: [...m.installedFiles, ...mine, 'agents/old.md'] }));
  const check = JSON.parse(p.try(['--check']).stdout);
  assert.deepStrictEqual(check.orphans, ['agents/old.md']);
  p.update();
  assert.deepStrictEqual(mine.filter((rel) => !p.has(rel)), [], 'the person\'s own files were removed');
  assert.ok(!p.has('agents/old.md'));
});

for (const [what, files] of [['folders and values that are no paths', ['skills', 'skills/tdd', 'agents', 'hooks/lib', 7, null, {}, '']], ['a string', 'agents'], ['an object', { a: 1 }]]) {
  test(`--check and --update work on a manifest whose installedFiles holds ${what}`, () => {
    const p = sandbox().project();
    p.install();
    p.editManifest((m) => ({ ...m, installedFiles: files }));
    const r = p.try(['--check']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(JSON.parse(r.stdout).drifted, []);
    assert.deepStrictEqual(JSON.parse(r.stdout).orphans, []);
    p.update();
    assert.ok(p.has('skills/tdd/SKILL.md'));
  });
}

test('a file whose name changed only in case, and was not edited, is not called the person\'s', (t) => {
  const box = sandbox();
  const p = box.project();
  p.install();
  p.update(release({ 'agents/Name.md': 'one\n' }));
  if (!p.has('agents/name.md')) return t.skip('this disk tells Name.md and name.md apart');
  const out = p.update(release({ 'agents/name.md': 'two\n' }));
  assert.doesNotMatch(out, /Kept your copy/);
  assert.deepStrictEqual(box.keptAs('agents/name.md'), []);
  p.write('agents/name.md', 'my edit\n');
  p.update(release({ 'agents/NAME.md': 'three\n' }));
  assert.deepStrictEqual(box.keptAs('agents/NAME.md'), ['my edit\n']);
  return undefined;
});

// ── What is read from the harness source ─────────────────────────────────────

const SOURCE_LINKS = [
  ['skills', 'folder'], ['agents', 'folder'], ['hooks/lib', 'folder'], ['trackers/local', 'folder'], ['code-platform/lib', 'folder'],
  ['templates/harness-roles.solo.json', 'file'], ['VERSION', 'file'], ['CHANGELOG.md', 'file'], ['skills/implement/templates/self-check.md', 'file'],
];
for (const [rel, kind] of SOURCE_LINKS) {
  test(`a harness source whose ${rel} is a link that leads outside it is refused, and nothing is changed`, () => {
    const box = sandbox();
    const p = box.project();
    p.install();
    const args = release({ 'agents/a.md': 'a\n' });
    const outside = path.join(box.home, 'outside');
    if (kind === 'folder') put(path.join(outside, 'secret.md'), 'secret\n'); else fs.writeFileSync(outside, '99.0.0 secret\n');
    const at = path.join(args[1], ...rel.split('/'));
    fs.rmSync(at, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(outside, at, kind === 'folder' ? 'junction' : 'file');
    const before = JSON.stringify(tree(box.home));
    for (const mode of [['--check', '--source', args[1]], ['--update', ...args], ['--update', '--local', args[1]], ['--update', '--dry-run', ...args]]) {
      const r = p.try(mode);
      const out = r.stdout + r.stderr;
      assert.ok(/leads outside the harness source/.test(out) && out.includes(path.basename(rel)), `${mode.join(' ')}: ${out}`);
      assert.ok(!out.includes('secret'), out);
    }
    p.editManifest((m) => ({ ...m, update: { ...m.update, localPath: args[1] } }));
    const now = JSON.stringify(tree(box.home));
    assert.match(p.try(['--switch-tracker', 'github']).stderr, /leads outside the harness source/);
    assert.strictEqual(JSON.stringify(tree(box.home)), now);
    assert.strictEqual(now.length > 0 && before.length > 0, true);
  });
}

test('a harness source that is itself reached through a link, or holds links that stay inside it, works', () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const args = release({ 'real/a.md': 'a\n', 'rules/r.md': 'r\n' });
  fs.symlinkSync(path.join(args[1], 'real'), path.join(args[1], 'agents'), 'junction');
  const linked = path.join(box.home, 'linked-source');
  fs.symlinkSync(args[1], linked, 'junction');
  p.update(['--local', linked]);
  assert.strictEqual(p.read('agents/a.md'), 'a\n');
});

// ── .git, links to read-only files, odd names ────────────────────────────────

test('a link into the project\'s own .git counts as one that leads outside', () => {
  const p = sandbox().project();
  p.install();
  const hook = path.join(p.dir, '.git', 'hooks', 'pre-commit');
  for (const rel of ['.gitignore', '.claude/settings.json']) {
    put(hook, 'theirs\n');
    const at = path.join(p.dir, ...rel.split('/'));
    const text = fs.readFileSync(at);
    link(hook, at);
    assert.strictEqual(p.try(['--update']).status, 1, rel);
    assert.strictEqual(fs.readFileSync(hook, 'utf8'), 'theirs\n');
    fs.rmSync(at);
    fs.writeFileSync(at, text);
  }
});

test('a linked settings.json that is read-only stops an update, a global one too, before anything is changed', (t) => {
  const box = sandbox();
  const p = box.project();
  p.install();
  const runs = [[p, path.join(p.dir, 'real.json')], [box.at(box.home), path.join(box.home, 'dotfiles.json')]];
  fs.cpSync(p.at(''), path.join(box.home, '.claude'), { recursive: true });
  runs[1][0].editManifest((m) => ({ ...m, installMode: 'global' }));
  for (const [q, real] of runs) {
    fs.copyFileSync(q.at('settings.json'), real);
    link(real, q.at('settings.json'));
    fs.chmodSync(real, 0o444);
    try { fs.accessSync(real, fs.constants.W_OK); return t.skip('this user writes read-only files'); } catch { /* as it should be */ }
    const before = JSON.stringify(tree(box.home));
    const r = q === p ? p.try(['--update']) : run(box.home, ['--update', '--global']);
    assert.match(r.stderr, /cannot be written/);
    assert.strictEqual(JSON.stringify(tree(box.home)), before);
    fs.chmodSync(real, 0o644);
  }
  return undefined;
});

for (const event of ['constructor', '__proto__', 'toString']) {
  test(`an event named ${event} in settings.json does not crash an update, and stays`, () => {
    const p = sandbox().project();
    p.install();
    const own = '[{"matcher":"*","hooks":[{"type":"command","command":"mine"}]}]';
    p.write('settings.json', p.read('settings.json').replace('"hooks": {', `"hooks": { "${event}": ${own},`));
    p.update();
    assert.ok(p.read('settings.json').replace(/\s/g, '').includes(`"${event}":${own}`));
  });
}

test('.gitignore with 40,000 end markers does not hang an update', () => {
  const p = sandbox().project();
  p.install();
  fs.writeFileSync(path.join(p.dir, '.gitignore'), '# <<< claude-code-harness managed <<<\n'.repeat(40000));
  const start = Date.now();
  p.update();
  assert.ok(Date.now() - start < 10000, `it took ${Date.now() - start} ms`);
});

test('.gitignore: a stray second end marker takes no line of the person\'s with it', () => {
  const p = sandbox().project();
  p.install();
  const file = path.join(p.dir, '.gitignore');
  const text = `${fs.readFileSync(file, 'utf8')}mine/\n# <<< claude-code-harness managed <<<\n`;
  fs.writeFileSync(file, text);
  p.update();
  assert.strictEqual(fs.readFileSync(file, 'utf8'), text);
});

for (const rel of ['code-platform', 'code-platform/active', 'rules']) {
  test(`--uninstall works when ${rel} is a file, and says where the backup is before it removes anything`, () => {
    const p = sandbox().project();
    p.install(['--code-platform', 'github']);
    fs.rmSync(p.at(rel), { recursive: true });
    p.write(rel, 'mine\n');
    const r = p.try(['--uninstall', '--yes']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(r.stdout.indexOf('Backup saved to:') !== -1 && r.stdout.indexOf('Backup saved to:') < r.stdout.indexOf('Removed:'), r.stdout);
    const backup = fs.readdirSync(p.dir).find((name) => name.startsWith('claude-code-harness-backup-'));
    assert.strictEqual(fs.readFileSync(path.join(p.dir, backup, ...rel.split('/')), 'utf8'), 'mine\n');
    assert.ok(!p.has('skills'));
  });
}
