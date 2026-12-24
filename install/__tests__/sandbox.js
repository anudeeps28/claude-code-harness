'use strict';

// Temp projects with a temp home, and install.js run against them: no network, no real home.

const test = require('node:test');
const assert = require('node:assert');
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
    fs.mkdirSync(path.join(home, name, '.git'), { recursive: true });
    return projectAt(path.join(home, name));
  };
  // The helper for a folder that is there.
  const projectAt = (dir) => {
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
  return { home, project, at: projectAt, kept, keptAs: (rel) => kept().filter(([f]) => f.endsWith(`/${rel}`)).map(([, text]) => text) };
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

module.exports = { REPO, INSTALL_JS, put, tree, run, sandbox, release, withoutFingerprints, EDIT, roster };
