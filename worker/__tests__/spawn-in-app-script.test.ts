// A `claude` that is a script is a Node script the worker starts with its own program, so inside the desktop app it gets
// the plain-Node setting too (story 6jFMvcrqW9R5jr3R, AC4). lib/spawn's other programs are in spawn-in-app.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanup, request, spawnWorker, tempDir, tempHome } from './helpers.js';
import { eventually } from './queue-helpers.js';
import { runProject, writeTask } from './run-helpers.js';
import { writeProjectsFile } from './sse.js';

async function givenTo(inApp: boolean): Promise<readonly string[]> {
  const project = runProject('proj');
  const home = tempHome();
  const userHome = tempDir('worker-user-');
  const bin = tempDir('worker-bin-');
  const seen = path.join(bin, 'seen');
  const claude = path.join(bin, 'claude.js');
  fs.writeFileSync(claude, [
    `require('node:fs').appendFileSync(${JSON.stringify(seen)}, (process.env.ELECTRON_RUN_AS_NODE ?? 'unset') + '\\n');`,
    "if (process.argv.includes('--version')) console.log('2.1.347 (Claude Code)');",
    'else process.stdin.resume();',
  ].join('\n'));
  const electron = path.join(bin, 'electron.mjs');
  fs.writeFileSync(electron, "Object.defineProperty(process.versions, 'electron', { value: '45.0.0', enumerable: true });\n");
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  writeTask(project, 'F1');
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: claude }));
  const env = {
    HOME: userHome, USERPROFILE: userHome,
    ...(inApp ? { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: `--import=${pathToFileURL(electron).href}` } : { ELECTRON_RUN_AS_NODE: null }),
  };
  const worker = await spawnWorker({ home, env });
  const lines = (): readonly string[] => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').split('\n').filter(Boolean) : []);
  try {
    const started = await request(worker.port, 'POST', '/api/features/proj/F1/start');
    assert.equal(started.status, 202, `start: ${started.text}`);
    // Its --version and then the build.
    await eventually(() => (lines().length >= 2 ? true : undefined), 'claude is started for the build');
    return [...new Set(lines())];
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), userHome, bin, path.dirname(project));
  }
}

test('a `claude` that is a script gets the plain-Node setting inside the app, and only there (AC4)', async () => {
  assert.deepEqual([await givenTo(true), await givenTo(false)], [['1'], ['unset']]);
});
