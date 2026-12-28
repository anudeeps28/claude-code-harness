// The update of the base branch before a build: no half-done fast-forward, no lost local file, no login window
// (story 6j2VRh5Jr3ChMJM2: AC2, AC6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fetchCommit } from '../lib/readers/git-proof.js';
import { cleanup, git, tempDir } from './helpers.js';
import { runProject, startRig } from './run-helpers.js';
import { addOrigin, built, cardSaying, queue, runOf } from './queue-helpers.js';

const slashed = (file: string): string => file.split(path.sep).join('/');

function shellScript(file: string, lines: readonly string[]): string {
  fs.writeFileSync(file, ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o755 });
  return slashed(file);
}

test('AC2 a fast-forward that takes longer than 10 s is not killed half-way', async () => {
  const shop = runProject('shop');
  const origin = addOrigin(shop);
  const pushed = origin.push('new.txt');
  // Runs inside git's merge, so the merge lasts as long.
  shellScript(path.join(shop, '.git', 'hooks', 'post-merge'), ['sleep 12']);
  const rig = await startRig({ stub: { hold: true }, projects: { shop } });
  try {
    await queue(rig, 'shop', 'F1');
    assert.equal((await built(rig, 'F1')).head, pushed);
  } finally {
    await rig.dispose();
    cleanup(origin.folder);
  }
});

test('AC6 an ignored local file that origin now tracks is not replaced, and the card names it', async () => {
  const shop = runProject('shop');
  fs.appendFileSync(path.join(shop, '.gitignore'), 'local.cfg\n');
  git(shop, ['commit', '-q', '-a', '-m', 'ignore local.cfg']);
  const origin = addOrigin(shop);
  origin.push('local.cfg');
  fs.writeFileSync(path.join(shop, 'local.cfg'), 'mine\n');
  const rig = await startRig({ stub: { hold: true }, projects: { shop } });
  try {
    await queue(rig, 'shop', 'F1');
    await cardSaying(rig.worker.port, 'shop', 'F1', /local\.cfg/);
    assert.equal(fs.readFileSync(path.join(shop, 'local.cfg'), 'utf8'), 'mine\n');
    assert.equal(runOf(rig, 'F1'), undefined);
  } finally {
    await rig.dispose();
    cleanup(origin.folder);
  }
});

test('AC2 the fetch asks no askpass program for a login', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { 'www-authenticate': 'Basic realm="test"' });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const folder = tempDir('worker-askpass-');
  const log = path.join(folder, 'asked.log');
  const askpass = (name: string) => shellScript(path.join(folder, name), [`echo ${name} >> '${slashed(log)}'`, 'echo x']);
  const shop = runProject('shop');
  git(shop, ['remote', 'add', 'origin', `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.git`]);
  git(shop, ['config', 'core.askPass', askpass('configured')]);
  const env = { GIT_ASKPASS: askpass('git-askpass'), SSH_ASKPASS: askpass('ssh-askpass') };
  const rig = await startRig({ stub: { hold: true }, env, projects: { shop } });
  try {
    await queue(rig, 'shop', 'F1');
    await cardSaying(rig.worker.port, 'shop', 'F1', /fetched/);
    assert.equal(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', '');
  } finally {
    await rig.dispose();
    server.closeAllConnections();
    server.close();
    cleanup(folder);
  }
});

// A board read fetches the last commit of a merged PR that the clone lacks, with nobody at the screen for it.
test('AC2 the fetch of one commit asks no askpass program either', async (t) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { 'www-authenticate': 'Basic realm="test"' });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const folder = tempDir('worker-askpass-');
  const log = path.join(folder, 'asked.log');
  const askpass = (name: string) => shellScript(path.join(folder, name), [`echo ${name} >> '${slashed(log)}'`, 'echo x']);
  const shop = runProject('shop');
  git(shop, ['remote', 'add', 'origin', `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.git`]);
  git(shop, ['config', 'core.askPass', askpass('configured')]);
  const before = { git: process.env['GIT_ASKPASS'], ssh: process.env['SSH_ASKPASS'] };
  process.env['GIT_ASKPASS'] = askpass('git-askpass');
  process.env['SSH_ASKPASS'] = askpass('ssh-askpass');
  t.mock.method(console, 'warn', () => undefined);
  try {
    assert.equal(await fetchCommit(shop, 'a'.repeat(40), 60000), false, 'companion: the fetch was refused');
    assert.equal(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', '');
  } finally {
    for (const [name, value] of [['GIT_ASKPASS', before.git], ['SSH_ASKPASS', before.ssh]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    server.closeAllConnections();
    server.close();
    cleanup(folder, path.dirname(shop));
  }
});

test('AC2 an ssh program the person set with GIT_SSH is used, with no askpass', async () => {
  const folder = tempDir('worker-ssh-');
  const log = path.join(folder, 'ssh.log');
  const ssh = shellScript(path.join(folder, 'ssh-log.sh'), [`echo "askpass=[$SSH_ASKPASS]" >> '${slashed(log)}'`, 'exit 1']);
  const shop = runProject('shop');
  git(shop, ['remote', 'add', 'origin', 'ssh://nobody@127.0.0.1:1/x.git']);
  const rig = await startRig({ stub: { hold: true }, env: { GIT_SSH: ssh, GIT_SSH_COMMAND: null, SSH_ASKPASS: '/nowhere/askpass' }, projects: { shop } });
  try {
    await queue(rig, 'shop', 'F1');
    await cardSaying(rig.worker.port, 'shop', 'F1', /fetched/);
    const said = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : 'not called';
    assert.match(said, /^askpass=\[\]/, said);
  } finally {
    await rig.dispose();
    cleanup(folder);
  }
});
