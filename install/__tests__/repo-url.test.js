'use strict';

// A login in the harness repo URL is never stored, used or printed, and the harness is never fetched from a
// host the person did not name.

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { cleanRepoUrl, hideUserInfo, readUpdateLogin } = require('../lib/repo-url.js');
const { REPO, tree, sandbox, run } = require('./sandbox.js');

const token = () => `tok${crypto.randomBytes(9).toString('hex')}`;
const SKILL = 'skills/improve-harness/SKILL.md';
const everything = (box) => JSON.stringify(tree(box.home));

for (const url of [
  'https://h.test/r.git', 'https://h.test:8443/r', 'https://h.test/@team/h', 'https://h.test/a/b@v2', 'http://localhost:3000/a@b/r',
  'https://[::1]:3000/@team/r', 'ssh://git@h.test/r.git', 'ssh://first.last%40corp@h.test/a', 'ssh://git@h.test/a/b@v2', 'ssh://TOK@h/r',
  'git@h.test:o/r.git', 'first+last@h.test:a/b', 'TOK@h:o/r', 'git@h.test:a/b@v2', 'codecommit::us-east-1://prof@repo', 'codecommit://prof@repo',
  '/srv/a@b/r', './a@b/r', '../fork@work', 'sub/fork@work', 'C:\\src\\a@b', 'C:/src/a@b', 'file:///srv/a@b/r', 'file:///srv/r', '~/a@b',
]) {
  test(`cleanRepoUrl keeps ${url} whole`, () => assert.strictEqual(cleanRepoUrl(url), url));
}

for (const [url, clean] of [
  ['https://u:TOK@h/r', 'https://h/r'],
  ['https://TOK@h.test:8443/r', 'https://h.test:8443/r'],
  ['https://u:a@b@h.test/r', 'https://h.test/r'],
  ['https://u:a/b@h.test/r', 'https://h.test/r'],
  ['https://u:a b\'c"d?e#f@h.test/r', 'https://h.test/r'],
  ['https://h.test/r?private_token=TOK', 'https://h.test/r'],
  ['https://h.test/r#TOK', 'https://h.test/r'],
  ['https://u:TOK@h.test/r?x=TOK', 'https://h.test/r'],
  ['ssh://git:TOK@h.test/r', 'ssh://git@h.test/r'],
  ['ssh://git:a/b@h.test/r', 'ssh://git@h.test/r'],
  ['file://u:TOK@h/r', 'file://h/r'],
]) {
  test(`cleanRepoUrl takes the login out of ${url}`, () => assert.strictEqual(cleanRepoUrl(url), clean));
}

for (const url of [
  'https://u:a/b@h.test/a@v2', 'https://TOK@h.test/@team/r', 'https://to/ken@h.test/r', 'https://to.k/en@h.test/r', 'https://u:12/34@h.test/r',
  'https://u:TOK', 'https://u:TOK@', '//u:TOK@h/r', '.u:TOK@h/r', 'u:TOK@h/r', 'u:TOK@h:o/r', 'TOK@h.test/o/r', 'to/ken@h.test:o/r', 'https:/u:TOK@h/r',
  'foo::https://to/ken@h.test/r', 'codecommit://prof:TOK@repo',
]) {
  test(`cleanRepoUrl cannot tell where the login in ${url} ends`, () => assert.strictEqual(cleanRepoUrl(url), null));
}

test('--repo-url with an unclear login is refused, and not shown', () => {
  const [a, b] = [token(), token()];
  const p = sandbox().project();
  for (const url of [`u:${a}@h.test/r`, `//u:${a}@h.test/r`, `https://u:${a}`, `https://u:${a}/${b}@h.test/@team/r`]) {
    const r = p.try(['--yes', '--local', REPO, '--tracker', 'local', '--code-platform', 'none', '--repo-url', url]);
    assert.strictEqual(r.status, 1, 'it was accepted');
    assert.match(r.stderr, /without (a login|one)/);
    for (const secret of [a, b]) assert.ok(!(r.stdout + r.stderr).includes(secret), 'part of the login was printed');
  }
  assert.ok(!fs.existsSync(p.at('skills')));
});

test('an old manifest with an unclear login stops every mode, unshown, until --repo-url sets a new one', () => {
  const secret = token();
  const box = sandbox();
  const p = box.project();
  p.install();
  const raw = `https://to/${secret}@h.test/r`;
  p.editManifest((m) => ({ ...m, update: { ...m.update, repoUrl: raw } }));
  p.write(SKILL, `${p.read(SKILL)}\nclone ${raw}\n`);
  for (const mode of [['--check'], ['--update'], ['--update', '--dry-run'], ['--switch-tracker', 'github']]) {
    const r = p.try(mode);
    assert.match(r.stdout + r.stderr, /--update .*--repo-url/, mode.join(' '));
    assert.ok(!(r.stdout + r.stderr).includes(secret), `${mode.join(' ')} printed it`);
  }
  p.update(['--local', REPO, '--repo-url', 'https://h.test/r']);
  assert.strictEqual(p.manifest().update.repoUrl, 'https://h.test/r');
  assert.ok(!everything(box).includes(secret), 'the login is still somewhere');
});

for (const mode of ['--update', '--switch-tracker']) {
  test(`${mode} takes an old login out of the skill it was written into, before any copy is made`, () => {
    const secret = token();
    const box = sandbox();
    const p = box.project();
    p.install();
    const raw = `https://user:${secret}@example.test/h.git`;
    p.editManifest(({ fingerprints: _f, fingerprintsAt: _a, ...m }) => ({ ...m, update: { ...m.update, repoUrl: raw } }));
    p.write(SKILL, `The repo is at ${raw}\n`);
    const out = mode === '--update' ? p.update() : p.switchTo('github');
    assert.ok(!(out + everything(box)).includes(secret), 'the login is still somewhere');
    assert.match(out, /\.harness-backups may still hold/);
  });
}

test('a login in a stored --local path is not used or printed, and goes', () => {
  const secret = token();
  const box = sandbox();
  const p = box.project();
  p.install();
  const raw = path.join(p.dir, `https:/u:${secret}@h.test/r`);
  p.editManifest((m) => ({ ...m, update: { ...m.update, localPath: raw } }));
  p.write(SKILL, `The repo is at ${raw}\n`);
  const check = p.try(['--check']);
  assert.ok(!(check.stdout + check.stderr).includes(secret), '--check printed it');
  p.update(['--local', REPO]);
  assert.ok(!everything(box).includes(secret), 'the login is still somewhere');
});

for (const flag of ['--local', '--source']) {
  test(`${flag} refuses a URL and a folder that is not there, and shows neither`, () => {
    const secret = token();
    const p = sandbox().project();
    p.install();
    const before = JSON.stringify(tree(p.dir));
    for (const value of [`https://u:${secret}@h.test/r`, `u:${secret}@h.test/r`]) {
      for (const mode of [['--check'], ['--update'], ['--update', '--dry-run'], ['--yes']]) {
        const r = p.try([...mode, flag, value]);
        assert.strictEqual(r.status, 1, `${mode.join(' ')} accepted it`);
        assert.match(r.stderr, new RegExp(`${flag} .*folder`));
        assert.ok(!(r.stdout + r.stderr).includes(secret), `${mode.join(' ')} printed it`);
      }
    }
    assert.strictEqual(JSON.stringify(tree(p.dir)), before);
  });
}

test('--pin with a URL, and an option written with =, are refused without showing the value', () => {
  const secret = token();
  const p = sandbox().project();
  p.install();
  for (const args of [['--update', '--pin', `https://u:${secret}@h.test/r`], ['--update', `--repo-url=u:${secret}@h.test/r`]]) {
    const r = p.try(args);
    assert.strictEqual(r.status, 1, `${args[0]} was accepted`);
    assert.ok(!(r.stdout + r.stderr).includes(secret), 'it was printed');
  }
  const asProject = run(p.dir, ['--update', `u:${secret}@h.test/r`]);
  assert.strictEqual(asProject.status, 1);
  assert.ok(!(asProject.stdout + asProject.stderr).includes(secret), 'it was printed');
});

test('--update --latest keeps fetching from the recorded repo, not from the default one', () => {
  const p = sandbox().project();
  p.install(['--repo-url', 'https://127.0.0.1:1/fork']);
  const r = p.try(['--update', '--latest']);
  assert.match(r.stderr, /127\.0\.0\.1:1\/fork/);
});

for (const clear of [true, false]) {
  test(`a second install takes an old ${clear ? 'login' : 'URL with an unclear login'} out of the skill before it copies anything`, () => {
    const secret = token();
    const box = sandbox();
    const p = box.project();
    p.install();
    const raw = clear ? `https://user:${secret}@example.test/h.git` : `https://to/${secret}@h.test/r`;
    p.editManifest(({ fingerprints: _f, fingerprintsAt: _a, ...m }) => ({ ...m, update: { ...m.update, repoUrl: raw } }));
    p.write(SKILL, `The repo is at ${raw}\n`);
    const before = JSON.stringify(tree(box.home));
    assert.match(p.install(['--dry-run']), /Would take the login out/);
    assert.strictEqual(JSON.stringify(tree(box.home)), before);
    const out = p.install();
    assert.match(out, /replace the token/);
    assert.ok(!(out + everything(box)).includes(secret), 'the login is still somewhere');
  });

  test(`--uninstall takes an old ${clear ? 'login' : 'URL with an unclear login'} out before it makes its backup`, () => {
    const secret = token();
    const box = sandbox();
    const p = box.project();
    p.install();
    const raw = clear ? `https://user:${secret}@example.test/h.git` : `https://to/${secret}@h.test/r`;
    p.editManifest((m) => ({ ...m, update: { ...m.update, repoUrl: raw } }));
    p.write(SKILL, `The repo is at ${raw}\n`);
    const r = p.try(['--uninstall', '--yes']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /replace the token/);
    assert.ok(!(r.stdout + everything(box)).includes(secret), 'the login is still somewhere');
  });
}

test('an unclear login in a global install names --global in what to run', () => {
  const box = sandbox();
  const p = box.at(box.home);
  p.write('.harness-manifest.json', JSON.stringify({ installMode: 'global', workflowPack: 'solo', installedFiles: [], update: { repoUrl: 'https://u:a/b@h.test/a@v2' } }));
  for (const mode of ['--check', '--update']) {
    const r = run(box.home, [mode, '--global']);
    assert.match(r.stdout + r.stderr, /--update --global --repo-url/);
    assert.doesNotMatch(r.stdout + r.stderr, /--project/);
  }
});

test('a URL or path of more than 4096 characters is unclear, and does not hang', () => {
  for (const text of [':'.repeat(50000), `https://${'a:'.repeat(30000)}`, `/x${'/a:b'.repeat(20000)}`]) {
    const start = process.hrtime.bigint();
    assert.strictEqual(cleanRepoUrl(text), null);
    assert.strictEqual(readUpdateLogin({ localPath: text }).update.localPath, null);
    assert.ok(process.hrtime.bigint() - start < 500_000_000n, 'it took over half a second');
  }
});

test('--uninstall leaves a manifest that is a link as it is, and says it still holds a login', () => {
  const secret = token();
  const box = sandbox();
  const p = box.project();
  p.install();
  p.editManifest((m) => ({ ...m, update: { ...m.update, repoUrl: `https://user:${secret}@example.test/h.git` } }));
  const real = path.join(box.home, 'theirs.json');
  fs.renameSync(p.at('.harness-manifest.json'), real);
  fs.symlinkSync(real, p.at('.harness-manifest.json'), 'file');
  const before = fs.readFileSync(real, 'utf8');
  const r = p.try(['--uninstall', '--yes']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /still holds a login/);
  assert.ok(!r.stdout.includes(secret));
  assert.strictEqual(fs.readFileSync(real, 'utf8'), before);
});

test('a long message that is cut leaves no part of a login in it', () => {
  const secret = token();
  const text = hideUserInfo(`${'x'.repeat(4080)} https://user:${secret}@h.test/r`);
  assert.ok(!text.includes('user'), text.slice(-60));
});

for (const mode of [['--update'], ['--uninstall', '--yes']]) {
  test(`${mode[0]} that cannot take a login out of a read-only skill leaves the manifest, so the next run still knows it`, (t) => {
    const secret = token();
    const box = sandbox();
    const p = box.project();
    p.install();
    const raw = `https://user:${secret}@example.test/h.git`;
    p.editManifest((m) => ({ ...m, update: { ...m.update, repoUrl: raw } }));
    p.write(SKILL, `The repo is at ${raw}\n`);
    fs.chmodSync(p.at(SKILL), 0o444);
    try { fs.accessSync(p.at(SKILL), fs.constants.W_OK); return t.skip('this user writes read-only files'); } catch { /* as it should be */ }
    const before = JSON.stringify(tree(box.home));
    const failed = p.try(mode);
    assert.notStrictEqual(failed.status, 0, failed.stdout);
    assert.ok(!(failed.stdout + failed.stderr).includes(secret));
    assert.strictEqual(p.manifest().update.repoUrl, raw, 'the manifest was cleaned before the skill');
    assert.strictEqual(JSON.stringify(tree(box.home)), before);

    fs.chmodSync(p.at(SKILL), 0o644);
    const r = p.try(mode);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(!(r.stdout + everything(box)).includes(secret), 'the login is still somewhere');
    return undefined;
  });
}
