'use strict';

// scripts/dogfood.js turns a base install's folders into links. A folder it replaces may hold the person's own
// files, so it is kept first. Run on a small copy of the script in a temp repo, with a temp home.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPTS = path.join(__dirname, '..');

function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dogfood-'));
  const [repo, home] = [path.join(root, 'repo'), path.join(root, 'home')];
  for (const d of ['scripts', 'skills', 'agents', 'hooks', 'rules', '.claude/skills/mine']) fs.mkdirSync(path.join(repo, d), { recursive: true });
  fs.mkdirSync(home);
  fs.copyFileSync(path.join(SCRIPTS, 'dogfood.js'), path.join(repo, 'scripts', 'dogfood.js'));
  fs.copyFileSync(path.join(SCRIPTS, 'dogfood-links.js'), path.join(repo, 'scripts', 'dogfood-links.js'));
  fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), '{}\n');
  fs.writeFileSync(path.join(repo, '.claude', 'skills', 'mine', 'SKILL.md'), 'mine\n');
  const run = () => spawnSync(process.execPath, [path.join(repo, 'scripts', 'dogfood.js')], {
    encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  return { root, repo, home, run };
}

test('dogfood keeps a copy of a real folder before it puts a link in its place, and names it', () => {
  const { root, repo, home, run } = makeRepo();
  try {
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    const folder = /Kept a copy of \.claude\/skills: (.*)/.exec(first.stdout)?.[1];
    assert.ok(folder?.startsWith(path.join(home, '.claude', '.harness-kept')), first.stdout);
    assert.equal(fs.readFileSync(path.join(folder, 'mine', 'SKILL.md'), 'utf8'), 'mine\n');
    assert.ok(fs.lstatSync(path.join(repo, '.claude', 'skills')).isSymbolicLink());
    assert.doesNotMatch(run().stdout, /Kept a copy/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dogfood leaves the folder in place when its copy cannot be kept', () => {
  const { root, repo, home, run } = makeRepo();
  try {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude', '.harness-kept'), 'in the way\n');
    const r = run();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Could not keep a copy of \.claude\/skills/);
    assert.equal(fs.readFileSync(path.join(repo, '.claude', 'skills', 'mine', 'SKILL.md'), 'utf8'), 'mine\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
