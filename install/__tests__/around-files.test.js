'use strict';

// The files around the managed folders (.gitignore, settings.json, its backup, package.json, the task files): what
// a person wrote in them is never lost, and what a run would do to them a dry run says.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REPO, INSTALL_JS, put, tree, sandbox, release, withoutFingerprints } = require('./sandbox.js');

const INSTALL = ['--yes', '--local', REPO, '--tracker', 'local', '--code-platform', 'none'];
const START = '# >>> claude-code-harness managed — do not edit inside this block >>>';
const END = '# <<< claude-code-harness managed <<<';
const count = (text, part) => text.split(part).length - 1;
const installed = () => {
  const box = sandbox();
  const p = box.project();
  p.install();
  return { box, p, file: (rel) => path.join(p.dir, ...rel.split('/')) };
};
const settingsOf = (p) => JSON.parse(p.read('settings.json'));

// ── 12: .gitignore ───────────────────────────────────────────────────────────

test('.gitignore: a deleted end marker costs no line of the person\'s, however often an update runs', () => {
  const { p, file } = installed();
  const text = fs.readFileSync(file('.gitignore'), 'utf8').replace(`${END}\n`, 'my-own/\n');
  fs.writeFileSync(file('.gitignore'), text);
  p.update();
  p.update();
  const after = fs.readFileSync(file('.gitignore'), 'utf8');
  assert.ok(after.split('\n').includes('my-own/'), after);
  assert.strictEqual(count(after, END), 1);
});

test('.gitignore: a line of the person\'s inside the block moves out below it, and is named', () => {
  const { p, file } = installed();
  fs.writeFileSync(file('.gitignore'), fs.readFileSync(file('.gitignore'), 'utf8').replace(END, `my-own/\n${END}`));
  const would = p.update(['--dry-run']);
  assert.match(would, /Would move.*my-own\//);
  const out = p.update();
  const lines = fs.readFileSync(file('.gitignore'), 'utf8').split('\n');
  assert.ok(lines.indexOf('my-own/') > lines.indexOf(END), lines.join('\n'));
  assert.match(out, /Moved.*my-own\//);
  assert.doesNotMatch(p.update(), /Moved/);
});

test('.gitignore: every other byte and the line endings stay', () => {
  const { p, file } = installed();
  const own = Buffer.from('caf\xe9/\r\nmine/\r\n', 'latin1');
  fs.writeFileSync(file('.gitignore'), own);
  p.update();
  p.update();
  const after = fs.readFileSync(file('.gitignore'));
  assert.ok(after.subarray(0, own.length).equals(own), after.toString('latin1'));
  assert.ok(after.includes(Buffer.from(START, 'utf8')));
  assert.doesNotMatch(after.toString('latin1'), /[^\r]\n/);
});

// ── 13, 18: settings.json ────────────────────────────────────────────────────

test('settings.json: a person\'s hook whose command only looks like a harness script stays', () => {
  const { box, p } = installed();
  const own = ['node ~/my-tools/my-session-log.js', 'node "/me/tools/session-log.js"', 'node "/me/.claude/hooks/my-session-log.js"']
    .map((command) => ({ type: 'command', command }));
  const s = settingsOf(p);
  p.write('settings.json', JSON.stringify({ ...s, hooks: { ...s.hooks, SessionEnd: [...s.hooks.SessionEnd, { matcher: '*', hooks: own }] } }));
  p.update();
  const now = settingsOf(p).hooks.SessionEnd.flatMap((g) => g.hooks);
  for (const hook of own) assert.ok(now.some((h) => h.command === hook.command), `${hook.command} was dropped`);
  assert.deepStrictEqual(box.kept(), []);
});

for (const [what, edit] of [
  ['an own timeout', (s) => ({ ...s, hooks: { ...s.hooks, PreToolUse: s.hooks.PreToolUse.map((g) => ({ ...g, hooks: g.hooks.map((h) => ({ ...h, timeout: 77 })) })) } })],
  ['an own matcher', (s) => ({ ...s, hooks: { ...s.hooks, PreToolUse: s.hooks.PreToolUse.map((g) => ({ ...g, matcher: 'Bash|Mine' })) } })],
  ['hooks of an unknown shape', (s) => ({ ...s, hooks: { ...s.hooks, SessionEnd: 'mine' } })],
]) {
  test(`settings.json: a harness hook with ${what} is kept as a copy before it is reset`, () => {
    const { box, p } = installed();
    const mine = JSON.stringify(edit(settingsOf(p)));
    p.write('settings.json', mine);
    assert.match(p.update(['--dry-run']), /Would keep your copy of settings\.json/);
    assert.match(p.update(), /Kept your copy of settings\.json/);
    assert.deepStrictEqual(box.keptAs('settings.json'), [mine]);
    assert.doesNotMatch(p.update(), /Kept your copy/);
  });
}

test('settings.json: an update of an unedited file, and of one with the person\'s own settings, keeps no copy', () => {
  const { box, p } = installed();
  p.update();
  p.write('settings.json', JSON.stringify({ ...settingsOf(p), env: { MINE: '1' }, permissions: { allow: ['Bash(ls)'] } }));
  p.update();
  p.update();
  assert.strictEqual(settingsOf(p).env.MINE, '1');
  assert.deepStrictEqual(box.kept(), []);
});

for (const text of ['null', '[1]', '"mine"', '{ not json']) {
  test(`settings.json holding ${text} is kept and replaced by an update, and a dry run says so`, () => {
    const { box, p } = installed();
    p.write('settings.json', text);
    const before = JSON.stringify(tree(p.dir));
    assert.match(p.update(['--dry-run']), /Would keep your copy of settings\.json/);
    assert.strictEqual(JSON.stringify(tree(p.dir)), before);
    assert.match(p.update(), /Kept your copy of settings\.json/);
    assert.deepStrictEqual(box.keptAs('settings.json'), [text]);
    assert.ok(settingsOf(p).hooks.PreToolUse);
  });
}

test('settings.json: a second install over an edited one names it', () => {
  const { box, p } = installed();
  p.write('settings.json', JSON.stringify({ ...settingsOf(p), env: { MINE: '1' } }));
  p.update();
  const out = p.install();
  assert.match(out, /Kept your copy of settings\.json:/);
  assert.doesNotMatch(out, /no record of who wrote/);
  assert.strictEqual(box.keptAs('settings.json').length, 1);
});

// ── 14: settings.json.bak ────────────────────────────────────────────────────

test('settings.json.bak of the person\'s own is kept by an update and by a second install, one of the installer\'s is not', () => {
  const { box, p } = installed();
  p.update();
  p.update();
  p.install();
  assert.deepStrictEqual(box.kept(), []);
  p.write('settings.json.bak', 'mine 1\n');
  assert.match(p.update(), /Kept your copy of settings\.json\.bak/);
  p.write('settings.json.bak', 'mine 2\n');
  assert.match(p.install(), /Kept your copy of settings\.json\.bak/);
  assert.deepStrictEqual(box.keptAs('settings.json.bak').sort(), ['mine 1\n', 'mine 2\n']);
});

test('settings.json.bak that was there before the first install is kept', () => {
  const box = sandbox();
  const p = box.project();
  p.write('settings.json', '{"env":{}}\n');
  p.write('settings.json.bak', 'mine\n');
  p.install();
  assert.deepStrictEqual(box.keptAs('settings.json.bak'), ['mine\n']);
});

test('settings.json.bak beside a manifest with no fingerprints is copied before it is replaced', () => {
  const { box, p } = installed();
  p.write('settings.json.bak', 'mine\n');
  p.editManifest(withoutFingerprints);
  p.update();
  assert.deepStrictEqual(box.keptAs('settings.json.bak'), ['mine\n']);
});

// ── 15: .claude/package.json ─────────────────────────────────────────────────

test('.claude/package.json with another type is kept before the type is set, and named', () => {
  const mine = '{ "type": "module", "mine": 1 }\n';
  const box = sandbox();
  const p = box.project();
  p.write('package.json', mine);
  assert.match(p.install(), /Kept your copy of package\.json/);
  p.write('package.json', mine);
  assert.match(p.update(['--dry-run']), /Would keep your copy of package\.json/);
  assert.match(p.update(), /Kept your copy of package\.json/);
  assert.deepStrictEqual(box.keptAs('package.json'), [mine, mine]);
  assert.deepStrictEqual(JSON.parse(p.read('package.json')), { type: 'commonjs', mine: 1 });
});

for (const text of ['null', '[1]']) {
  test(`.claude/package.json holding ${text} is left as it is, with a warning`, () => {
    const { p } = installed();
    p.write('package.json', text);
    assert.match(p.update(), /Warning: .*package\.json/);
    assert.strictEqual(p.read('package.json'), text);
  });
}

// ── 16, 19: the task files ───────────────────────────────────────────────────

test('--switch-tracker changes only the tracker word of the Type line', () => {
  for (const [before, after] of [
    ['**Type:** GitHub, board at example.test (ask me)', '**Type:** Todoist, board at example.test (ask me)'],
    ['**Type:** [ADO / GitHub] mine', '**Type:** Todoist mine'],
    ['**Type:** [GitHub](https://example.test)', '**Type:** [Todoist](https://example.test)'],
    ['**Type:** Jira, ours', '**Type:** Jira, ours'],
  ]) {
    const { p, file } = installed();
    fs.writeFileSync(file('tasks/tracker-config.md'), Buffer.from(`caf\xe9\r\n${before}\r\nrest\r\n`, 'latin1'));
    p.switchTo('todoist');
    assert.strictEqual(fs.readFileSync(file('tasks/tracker-config.md'), 'latin1'), `caf\xe9\r\n${after}\r\nrest\r\n`);
  }
});

test('a dry run names the task files an update or a tracker switch would move or change', () => {
  const { p, file } = installed();
  put(file('tasks/todo.md'), 'mine\n');
  put(file('tasks/tracker-config.md'), '**Type:** GitHub\n');
  const before = JSON.stringify(tree(p.dir));
  assert.match(p.update(['--dry-run']), /Would archive: tasks\/todo\.md/);
  const out = p.switchTo('todoist', ['--dry-run']);
  assert.match(out, /Would archive: tasks\/todo\.md/);
  assert.match(out, /Would update tasks\/tracker-config\.md/);
  assert.strictEqual(JSON.stringify(tree(p.dir)), before);
});

// ── 17: a folder where a file belongs, and a file where a folder does ────────

test('a folder at the place of a task file is skipped and said, and the install finishes', () => {
  const p = sandbox().project();
  for (const name of ['notes.md', 'tracker-config.md']) fs.mkdirSync(path.join(p.dir, 'tasks', name), { recursive: true });
  const out = p.install();
  assert.match(out, /Skipped \(a folder is there\): tasks\/notes\.md/);
  assert.ok(p.has('.harness-manifest.json'));
});

const ROOTED = (rel) => (rel.startsWith('/') ? rel.slice(1) : `.claude/${rel}`);
for (const [kind, rels] of [
  ['folder', ['settings.json', 'settings.json.bak', 'package.json', 'harness-roles.json', 'agents/debug-agent.md', '/.gitignore']],
  ['file', ['agents', 'skills/tdd', 'trackers', 'code-platform/active']],
]) {
  for (const rel of rels) {
    test(`a ${kind} at ${ROOTED(rel)} stops an install and an update before anything is changed`, () => {
      for (const mode of [INSTALL, ['--update']]) {
        const { box, p, file } = installed();
        const at = file(ROOTED(rel));
        fs.rmSync(at, { recursive: true, force: true });
        if (kind === 'folder') put(path.join(at, 'mine.txt'), 'mine\n'); else put(at, 'mine\n');
        const before = JSON.stringify(tree(box.home));
        const r = p.try(mode);
        assert.strictEqual(r.status, 1, r.stdout);
        assert.match(r.stderr, kind === 'folder' ? /is a folder, and the harness has a file there/ : /is a file, and the harness has a folder there/);
        assert.doesNotMatch(r.stderr, /\n\s+at /);
        assert.strictEqual(JSON.stringify(tree(box.home)), before);
      }
    });
  }
}

test('a file at tasks stops an install, and one at trackers/active a tracker switch, before anything is changed', () => {
  const box = sandbox();
  const p = box.project();
  put(path.join(p.dir, 'tasks'), 'mine\n');
  assert.match(p.try(INSTALL).stderr, /is a file, and the harness has a folder there/);
  assert.ok(!p.has('skills'));
  const other = installed();
  fs.rmSync(other.p.at('trackers/active'), { recursive: true });
  other.p.write('trackers/active', 'mine\n');
  assert.match(other.p.try(['--switch-tracker', 'github']).stderr, /is a file, and the harness has a folder there/);
});

// ── 22, 23: what a run says ──────────────────────────────────────────────────

test('--uninstall says how many of the person\'s own files its backup holds, and which', () => {
  const { p } = installed();
  p.write('skills/mine/SKILL.md', 'mine\n');
  p.write('agents/debug-agent.md', 'edited\n');
  const out = p.try(['--uninstall', '--yes']).stdout;
  assert.match(out, /2 files of your own or edited by you are in .*claude-code-harness-backup-/);
  assert.ok(out.includes('skills/mine/SKILL.md') && out.includes('agents/debug-agent.md'), out);
});

test('--uninstall with a manifest of an older installer counts only the files that are surely the person\'s', () => {
  const { p } = installed();
  p.editManifest(withoutFingerprints);
  p.write('skills/mine/SKILL.md', 'mine\n');
  const out = p.try(['--uninstall', '--yes']).stdout;
  assert.match(out, /1 file of your own or edited by you is in .*skills\/mine\/SKILL\.md/);
  assert.match(out, /older installer/);
});

test('an install that writes through a linked managed folder says so in one line', () => {
  const { p, file } = installed();
  fs.renameSync(p.at('rules'), file('rules-elsewhere'));
  fs.symlinkSync(file('rules-elsewhere'), p.at('rules'), 'junction');
  assert.match(p.install(), /Written through a link of yours: rules\/ \(to .*rules-elsewhere\)/);
});

test('a read-only file stops an update before anything is changed, and the run after it finishes', (t) => {
  const { box, p } = installed();
  p.write('agents/debug-agent.md', 'my edit\n');
  for (const rel of ['agents/evaluator-agent.md', 'settings.json']) {
    fs.chmodSync(p.at(rel), 0o444);
    try { fs.accessSync(p.at(rel), fs.constants.W_OK); return t.skip('this user writes read-only files'); } catch { /* as it should be */ }
    const before = JSON.stringify(tree(box.home));
    assert.match(p.try(['--update']).stderr, /cannot be written/);
    assert.strictEqual(JSON.stringify(tree(box.home)), before);
    fs.chmodSync(p.at(rel), 0o644);
  }
  p.update();
  assert.deepStrictEqual(box.keptAs('agents/debug-agent.md'), ['my edit\n']);
  return undefined;
});

test('an update that is killed half way loses nothing, and the next one finishes and calls no harness file the person\'s', () => {
  const { box, p, file } = installed();
  p.write('agents/debug-agent.md', 'my edit\n');
  const args = release({ 'agents/debug-agent.md': 'new\n', 'hooks/a.js': '// new\n', 'rules/last.md': 'new\n' });
  put(file('kill.js'), `const fs = require('node:fs');
const write = fs.writeFileSync;
fs.writeFileSync = (to, ...rest) => { if (String(to).endsWith('last.md')) process.exit(9); return write(to, ...rest); };\n`);
  const killed = spawnSync(process.execPath, ['-r', file('kill.js'), INSTALL_JS, '--update', '--project', p.dir, ...args], {
    encoding: 'utf8', input: '', env: { ...process.env, HOME: box.home, USERPROFILE: box.home },
  });
  assert.strictEqual(killed.status, 9, killed.stderr);
  assert.strictEqual(p.read('agents/debug-agent.md'), 'new\n');
  assert.doesNotMatch(p.update(args), /Kept your copy/);
  assert.deepStrictEqual(box.keptAs('agents/debug-agent.md'), ['my edit\n']);
  assert.ok(p.has('rules/last.md') && p.manifest().installedFiles.includes('hooks/a.js'));
});
