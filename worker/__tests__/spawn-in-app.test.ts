// What the worker starts while it runs inside the desktop app (as Node, by ELECTRON_RUN_AS_NODE): only a Node script
// gets that setting, so that it opens no second app (story 6jFMvcrqW9R5jr3R, AC4). The real worker is run under plain
// node, made to look like Electron, and each program it starts writes down what it was given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { question } from './gate-helpers.js';
import { cleanup, git, pathWithoutClaude, request, spawnWorker, tempDir, tempHome } from './helpers.js';
import { eventually } from './queue-helpers.js';
import { runProject, writeTask } from './run-helpers.js';
import { writeProjectsFile } from './sse.js';

// The programs the test stands in for are shell scripts; Windows starts none of those.
const SKIP = process.platform === 'win32' ? 'the stand-ins are shell scripts' : false;

const script = (file: string, lines: readonly string[]): void => {
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  fs.chmodSync(file, 0o755);
};

const note = (file: string): string => `echo "\${ELECTRON_RUN_AS_NODE-unset}" >> '${file}'`;

async function givenTo(inApp: boolean): Promise<Readonly<Record<string, readonly string[]>>> {
  const project = runProject('proj');
  const home = tempHome();
  const userHome = tempDir('worker-user-');
  const bin = tempDir('worker-bin-');
  const seen = (name: string): string => path.join(bin, `seen-${name}`);
  // The project's questions.js, which the worker runs with Node for an answer.
  const skill = path.join(project, '.claude', 'skills', 'implement', 'bin');
  fs.renameSync(path.join(skill, 'questions.js'), path.join(skill, 'questions-real.js'));
  fs.writeFileSync(path.join(skill, 'questions.js'), [
    `require('node:fs').appendFileSync(${JSON.stringify(seen('script'))}, (process.env.ELECTRON_RUN_AS_NODE ?? 'unset') + '\\n');`,
    `const run = require('node:child_process').spawnSync(process.execPath, [require('node:path').join(__dirname, 'questions-real.js'), ...process.argv.slice(2)], { stdio: 'inherit' });`,
    'process.exitCode = run.status ?? 1;',
  ].join('\n'));
  const platform = path.join(project, '.claude', 'code-platform', 'active');
  fs.mkdirSync(platform, { recursive: true });
  script(path.join(platform, 'get-branch-prs.sh'), ['#!/bin/bash', note(seen('bash')), "echo '[]'"]);
  const realGit = (process.env.PATH ?? '').split(path.delimiter).map((dir) => path.join(dir, 'git')).find((file) => fs.existsSync(file));
  assert.ok(realGit, 'git is on PATH');
  script(path.join(bin, 'git'), ['#!/bin/sh', note(seen('git')), `exec '${realGit}' "$@"`]);
  script(path.join(bin, 'claude'), [
    '#!/bin/sh', note(seen('claude')),
    'if [ "$1" = "--version" ]; then echo "2.1.347 (Claude Code)"; exit 0; fi', 'exec cat > /dev/null',
  ]);
  // Only what Electron adds to Node: the version that names it.
  const electron = path.join(bin, 'electron.mjs');
  fs.writeFileSync(electron, "Object.defineProperty(process.versions, 'electron', { value: '45.0.0', enumerable: true });\n");
  writeProjectsFile(home, [{ id: 'proj', path: project }]);
  writeTask(project, 'F1');
  fs.writeFileSync(path.join(project, 'tasks', 'features', 'F1', 'questions.json'),
    JSON.stringify([question('q1', 'Which name?')]));
  // A branch of its own, so that its PRs are asked for.
  git(project, ['branch', 'feature/F1-live']);
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: path.join(bin, 'claude') }));
  const env = {
    HOME: userHome, USERPROFILE: userHome,
    PATH: `${bin}${path.delimiter}${pathWithoutClaude()}`,
    ...(inApp ? { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: `--import=${pathToFileURL(electron).href}` } : { ELECTRON_RUN_AS_NODE: null }),
  };
  const worker = await spawnWorker({ home, env });
  const linesOf = (name: string): readonly string[] =>
    (fs.existsSync(seen(name)) ? fs.readFileSync(seen(name), 'utf8').split('\n').filter(Boolean) : []);
  const names = ['script', 'bash', 'git', 'claude'];
  try {
    await request(worker.port, 'GET', '/api/board');
    const answer = JSON.stringify({ question: 'q1', option: 'a' });
    const answered = await request(worker.port, 'POST', '/api/features/proj/F1/answers', {
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(answer)) }, body: answer,
    });
    assert.ok(answered.status < 300, `the answer is taken: ${answered.text}`);
    const started = await request(worker.port, 'POST', '/api/features/proj/F1/start');
    assert.equal(started.status, 202, `start: ${started.text}`);
    // Its --version and then the build.
    await eventually(() => (linesOf('claude').length >= 2 ? true : undefined), 'claude is started for the build');
    await eventually(() => (names.every((name) => linesOf(name).length > 0) ? true : undefined), 'each program was started',
      () => names.map((name) => `${name} ${linesOf(name).length}`).join(', '));
    return Object.fromEntries(names.map((name) => [name, [...new Set(linesOf(name))]]));
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), userHome, bin, path.dirname(project));
  }
}

test('only Node scripts get the plain-Node setting (AC4)', { skip: SKIP }, async () => {
  assert.deepEqual(await givenTo(true), { script: ['1'], bash: ['unset'], git: ['unset'], claude: ['unset'] });
});

test('outside the app no program gets the plain-Node setting (AC4)', { skip: SKIP }, async () => {
  assert.deepEqual(await givenTo(false), { script: ['unset'], bash: ['unset'], git: ['unset'], claude: ['unset'] });
});
