// A project's shell script that runs too long is ended with all it started (story 6j2VRh5Jr3ChMJM2: AC3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runShellScript } from '../lib/harness-scripts.js';
import { startServer } from '../lib/server.js';
import { cleanup, request, tempDir, tempHome, useToken } from './helpers.js';
import { runProject } from './run-helpers.js';
import { blockedFeature, blockerFeature, eventually } from './queue-helpers.js';
import { isAlive, killQuietly, noteStarted } from './stub.js';

// The server runs in this process and is closed as a signal closes it, which also works on Windows.
test('AC3 a worker that stops ends the merge lookups that are still on, with all they started', async () => {
  const project = runProject('proj', {});
  blockerFeature(project, 'B1', 'Base feature', true);
  blockedFeature(project, 'F2', ['B1']);
  // Without its folder F2 is a tracker item only, which the board shows with what it waits for.
  cleanup(path.join(project, 'tasks', 'features', 'F2'));
  const dir = path.join(project, '.claude', 'code-platform', 'active');
  fs.mkdirSync(dir, { recursive: true });
  const child = "require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 90000);";
  const script = ['#!/bin/bash', 'here="$(dirname "$0")"', `"${process.execPath.split(path.sep).join('/')}" -e "${child}" "$here/pid"`, 'echo "[]"', ''];
  fs.writeFileSync(path.join(dir, 'get-merged-pr.sh'), script.join('\n'), { mode: 0o755 });
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ projects: [{ id: 'proj', path: project }] }));
  let pid = 0;
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    server = await startServer({ home, port: 0 });
    useToken(server.port, home);
    assert.equal((await request(server.port, 'GET', '/api/board')).status, 200);
    const pidFile = path.join(dir, 'pid');
    pid = await eventually(() => (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) || undefined : undefined), 'the lookup is on');
    noteStarted(pid, fs.statSync(pidFile).mtimeMs);
    await server.close();
    server = undefined;
    assert.equal(isAlive(pid), false, 'the program the lookup started is gone once the worker has stopped');
  } finally {
    await server?.close();
    if (pid > 1) killQuietly(pid);
    cleanup(path.dirname(home), path.dirname(project));
  }
});

test('AC3 on timeout the programs the script started are ended too', async () => {
  const folder = tempDir('worker-shell-');
  const slashed = (file: string) => file.split(path.sep).join('/');
  const script = path.join(folder, 'slow.sh');
  const child = "require('fs').writeFileSync('pid', String(process.pid)); setTimeout(() => {}, 90000);";
  fs.writeFileSync(path.join(folder, 'child.cjs'), child);
  fs.writeFileSync(script, ['#!/bin/bash', '"$1" child.cjs', 'echo "[]"', ''].join('\n'));
  let pid = 0;
  try {
    const run = await runShellScript(folder, script, [slashed(process.execPath)], 10000);
    assert.notEqual(run.code, 0, 'a script that was cut off is a failure');
    pid = Number(fs.readFileSync(path.join(folder, 'pid'), 'utf8'));
    noteStarted(pid, fs.statSync(path.join(folder, 'pid')).mtimeMs);
    await eventually(() => (isAlive(pid) ? undefined : true), 'the program the script started is gone');
  } finally {
    if (pid > 1) killQuietly(pid);
    cleanup(folder);
  }
});
