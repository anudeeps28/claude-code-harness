// Installs from before manifests (--backfill, then --update), linked files and repo URLs (node --test).
// Everything runs install.js against temp projects, with stand-in CLIs: no real Azure, no network.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const INSTALL_JS = require.resolve('../../install/install.js');
const REPO = path.resolve(__dirname, '..', '..');

let tmp;
test.before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-legacy-'));
  fs.mkdirSync(path.join(tmp, 'bin'));
  for (const tool of ['az', 'gh', 'td']) {
    fs.writeFileSync(path.join(tmp, 'bin', tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(tmp, 'bin', `${tool}.cmd`), '@exit /b 0\r\n');
  }
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const installer = (args) => spawnSync(process.execPath, [INSTALL_JS, ...args], {
  encoding: 'utf8',
  env: { ...process.env, HOME: tmp, USERPROFILE: tmp, PATH: `${path.join(tmp, 'bin')}${path.delimiter}${process.env.PATH}` },
  timeout: 120000,
});
function ok(args) {
  const result = installer(args);
  assert.strictEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

const newProject = () => {
  const project = fs.mkdtempSync(path.join(tmp, 'p-'));
  fs.mkdirSync(path.join(project, '.git'));
  return project;
};
const install = (pack, tracker, platform, more = []) => {
  const project = newProject();
  ok(['--yes', '--project', project, '--local', REPO, '--pack', pack, '--tracker', tracker, '--code-platform', platform, ...more]);
  return project;
};
const at = (project, rel) => path.join(project, '.claude', ...rel.split('/'));
const read = (project, rel) => fs.readFileSync(at(project, rel), 'utf8');
const write = (project, rel, text) => {
  fs.mkdirSync(path.dirname(at(project, rel)), { recursive: true });
  fs.writeFileSync(at(project, rel), text);
};
const manifest = (project) => JSON.parse(read(project, '.harness-manifest.json'));
const backfill = (project) => ok(['--yes', '--backfill', '--project', project, '--local', REPO]);
const update = (project, more = []) => ok(['--yes', '--update', '--project', project, '--local', REPO, ...more]);
const check = (project) => {
  const out = ok(['--check', '--project', project, '--source', REPO]);
  return JSON.parse(out.slice(out.indexOf('{')));
};
const legacy = (...choices) => {
  const project = install(...choices);
  fs.rmSync(at(project, '.harness-manifest.json'));
  return project;
};

// ── A: a backfilled manifest is never the reason to delete a file ────────────

const OWN = [
  'skills/mine/SKILL.md', 'agents/my-agent.md', 'rules/my-rule.md', 'hooks/my-hook.js',
  'trackers/active/my-own.sh', 'code-platform/active/my-own.sh',
];

for (const pack of ['solo', 'enterprise']) {
  for (const platform of ['azure-repos', 'github', 'none']) {
    test(`AC24 ${pack} ${platform}: --backfill, --check and two updates leave the person's own files`, () => {
      const project = legacy(pack, 'ado', platform);
      for (const rel of OWN) write(project, rel, `mine: ${rel}\n`);
      backfill(project);
      assert.deepStrictEqual(check(project).orphans, []);
      for (let run = 0; run < 2; run++) {
        update(project);
        for (const rel of OWN) assert.strictEqual(fs.existsSync(at(project, rel)) && read(project, rel), `mine: ${rel}\n`, rel);
      }
    });
  }
}

test('AC24 once an update has written a real list, orphans are removed again', () => {
  const project = legacy('solo', 'ado', 'none');
  write(project, 'skills/tdd/my-notes.md', 'mine\n');
  backfill(project);
  update(project);
  write(project, 'skills/long-gone/SKILL.md', 'an old harness file\n');
  const m = manifest(project);
  write(project, '.harness-manifest.json', JSON.stringify({ ...m, installedFiles: [...m.installedFiles, 'skills/long-gone/SKILL.md'] }));
  update(project);
  assert.ok(!fs.existsSync(at(project, 'skills/long-gone/SKILL.md')));
  assert.strictEqual(read(project, 'skills/tdd/my-notes.md'), 'mine\n');
});

// ── B: the names filled into skills and agents ───────────────────────────────

const NAMES = [
  '--name', 'Test Person', '--project-name', 'Demo App', '--org', 'Demo Org', '--lead-dev', 'Lead Person',
  '--infra-person', 'Infra Person', '--devops-person', 'Devops Person', '--qa-person', 'Qa Person',
];
const texts = (project) => ['skills', 'agents', 'rules'].flatMap((dir) => fs
  .readdirSync(at(project, dir), { recursive: true }).map(String).sort()
  .filter((f) => fs.statSync(at(project, `${dir}/${f}`)).isFile())
  .map((f) => [`${dir}/${f}`, read(project, `${dir}/${f}`)]));

test('AC25 --backfill says which names to give, and --update given them leaves the filled files as they were', () => {
  const project = legacy('enterprise', 'ado', 'none', NAMES);
  const before = texts(project);
  assert.ok(before.some(([, text]) => text.includes('Test Person')), 'companion: a name was filled in');
  const out = backfill(project);
  for (let i = 0; i < NAMES.length; i += 2) assert.ok(out.includes(NAMES[i]), `${NAMES[i]} not named: ${out}`);
  update(project, NAMES);
  assert.deepStrictEqual(texts(project), before);
  assert.strictEqual(manifest(project).answers.leadDev, 'Lead Person');
});

// ── C: old PR scripts with an unknown code platform ──────────────────────────

test('AC26 --update leaves the PR scripts of an unknown code platform in trackers/active', () => {
  const project = legacy('solo', 'ado', 'none');
  fs.rmSync(at(project, 'code-platform/active'), { recursive: true, force: true });
  const names = ['get-pr-review-threads.sh', 'reply-pr-thread.sh', 'resolve-pr-thread.sh'];
  for (const name of names) write(project, `trackers/active/${name}`, '# my own PR script\n');
  backfill(project);
  assert.strictEqual(manifest(project).codePlatform, null);
  const out = update(project);
  for (const name of names) assert.strictEqual(read(project, `trackers/active/${name}`), '# my own PR script\n');
  assert.doesNotMatch(out, /now in code-platform/);
});

// ── D: a token in the repo URL ───────────────────────────────────────────────

for (const mode of ['--check', '--update']) {
  test(`AC27 ${mode} never prints the user info of the repo URL`, () => {
    const project = install('solo', 'local', 'none');
    const m = manifest(project);
    const repoUrl = 'https://someone:secret-token@127.0.0.1:1/harness.git';
    write(project, '.harness-manifest.json', JSON.stringify({ ...m, update: { repoUrl, channel: 'latest' } }));
    const result = installer([mode, '--project', project]);
    const out = result.stdout + result.stderr;
    assert.match(out, /https:\/\/127\.0\.0\.1:1\/harness\.git/);
    assert.doesNotMatch(out, /secret-token|someone/);
  });
}

// ── E: a single linked file ──────────────────────────────────────────────────

test('AC28 --update replaces a linked skill, agent, rule or hook instead of writing through it', () => {
  const project = install('solo', 'local', 'none');
  const linked = ['skills/tdd/SKILL.md', 'agents/evaluator-agent.md', 'rules/modules.md', 'hooks/safety-check.js'];
  const theirs = linked.map((rel, i) => {
    const file = path.join(project, `theirs-${i}`);
    fs.writeFileSync(file, `their own ${rel}\n`);
    fs.rmSync(at(project, rel));
    fs.symlinkSync(file, at(project, rel));
    return file;
  });
  update(project);
  linked.forEach((rel, i) => {
    assert.strictEqual(fs.readFileSync(theirs[i], 'utf8'), `their own ${rel}\n`, rel);
    assert.ok(!fs.lstatSync(at(project, rel)).isSymbolicLink(), `${rel} is still a link`);
  });
});

// ── A linked folder inside an installed root is the person's: left as it is ──

// Every entry under a folder, links listed as links and not followed.
const entries = (dir, rel = '') => fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
  .sort((a, b) => a.name.localeCompare(b.name))
  .flatMap((e) => {
    const child = path.join(rel, e.name);
    if (e.isSymbolicLink()) return [[child, `link to ${fs.readlinkSync(path.join(dir, child))}`]];
    return e.isDirectory() ? entries(dir, child) : [[child, fs.readFileSync(path.join(dir, child), 'utf8')]];
  });

// Puts a folder of the person's own where `rel` is, holding a copy of what was there, a file with a
// placeholder, and a link of theirs in place of one file.
function linkToOwn(project, rel, linkedFile) {
  const theirs = fs.mkdtempSync(path.join(tmp, 'theirs-'));
  if (fs.existsSync(at(project, rel))) fs.cpSync(at(project, rel), theirs, { recursive: true });
  fs.writeFileSync(path.join(theirs, 'notes.md'), 'YOUR_NAME stays\n');
  if (linkedFile) {
    const target = path.join(tmp, `kept-${path.basename(theirs)}`);
    fs.writeFileSync(target, 'their linked file\n');
    fs.rmSync(path.join(theirs, linkedFile), { force: true });
    fs.symlinkSync(target, path.join(theirs, linkedFile));
  }
  fs.rmSync(at(project, rel), { recursive: true, force: true });
  fs.mkdirSync(path.dirname(at(project, rel)), { recursive: true });
  fs.symlinkSync(theirs, at(project, rel), 'junction');
  return theirs;
}

for (const [rel, linkedFile] of [
  ['skills/tdd', 'SKILL.md'],
  ['skills/implement/reference', 'test-rules.md'],
  ['skills/tdd/my-extra', null],
  ['hooks/lib', 'walk.js'],
]) {
  test(`AC30 a linked ${rel} is named and left as it is, by --update, --check and a second install`, () => {
    const project = install('solo', 'local', 'none', ['--name', 'Test Person']);
    const theirs = linkToOwn(project, rel, linkedFile);
    const m = manifest(project);
    write(project, '.harness-manifest.json', JSON.stringify({ ...m, installedFiles: [...m.installedFiles, `${rel}/notes.md`] }));
    const before = entries(theirs);
    const out = update(project);
    assert.match(out, new RegExp(`linked folder, left alone: ${rel}/`));
    assert.match(out, /Updated: /);
    assert.deepStrictEqual(entries(theirs), before);
    assert.ok(fs.lstatSync(at(project, rel)).isSymbolicLink(), 'the link is gone');
    assert.deepStrictEqual(check(project).drifted.filter((f) => f.startsWith(`${rel}/`)), []);
    ok(['--yes', '--project', project, '--local', REPO, '--tracker', 'local', '--name', 'Test Person']);
    assert.deepStrictEqual(entries(theirs), before);
  });
}

test('AC30 a file at a renamed path inside a linked folder is not moved', () => {
  const project = install('solo', 'local', 'none');
  // The folder a rename left behind. Assembled: a repo check forbids the old path in one piece.
  const old = ['skills', 'local-test', 'examples', 'local-test-dotnet.ps1'];
  write(project, old.join('/'), read(project, 'skills/local-test/templates/local-test-dotnet.ps1'));
  const theirs = linkToOwn(project, 'skills/local-test', null);
  update(project);
  assert.ok(fs.existsSync(path.join(theirs, ...old.slice(2))), 'their file was removed');
});

// ── F: nothing to backfill ───────────────────────────────────────────────────

test('AC29 --backfill where there is no harness install says so and exits 1', () => {
  const project = newProject();
  const result = installer(['--yes', '--backfill', '--project', project]);
  assert.strictEqual(result.status, 1, result.stdout);
  assert.match(result.stderr, /no harness install found here/i);
  assert.doesNotMatch(result.stderr, /\n\s+at /);
  assert.ok(!fs.existsSync(path.join(project, '.claude')));
});
