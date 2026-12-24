// The worker never reads, stores or passes on the person's Claude login (AC4). Every value here is synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, request, tempDir, workerDir } from './helpers.js';
import { runEvents, startRig } from './run-helpers.js';
import { waitFor } from './sse.js';
import { recordedLines } from './stub.js';

const MARK = 'MARKED-SYNTHETIC-LOGIN-7f3a';
const hook = path.join(workerDir, '__tests__', 'fixtures', 'open-log.cjs');

// NODE_OPTIONS reads a backslash as an escape, so the path is given with "/".
const hookEnv = (log: string) => ({ NODE_OPTIONS: `--require "${hook.split(path.sep).join('/')}"`, OPEN_LOG: log });

const openedPaths = (log: string): readonly string[] =>
  fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l !== '').map((l) => l.slice(l.indexOf(' ') + 1)) : [];

test('AC4 the file log can see a read of the marked file, however it is made', () => {
  const dir = tempDir('worker-log-');
  try {
    const marked = ['sync', 'named', 'promises'].map((n) => path.join(dir, `${MARK}-${n}`));
    for (const file of marked) fs.writeFileSync(file, 'x');
    const script = path.join(dir, 'read.mjs');
    fs.writeFileSync(script, [
      "import fs from 'node:fs';",
      "import { openSync } from 'node:fs';",
      "import { readFile } from 'node:fs/promises';",
      'const [a, b, c] = process.argv.slice(2);',
      'fs.readFileSync(a); openSync(b); await readFile(c);',
    ].join('\n'));
    const log = path.join(dir, 'open.log');
    execFileSync(process.execPath, [script, ...marked], { env: { ...process.env, ...hookEnv(log) } });
    for (const file of marked) assert.ok(openedPaths(log).includes(file), `the log misses ${path.basename(file)}`);
  } finally {
    cleanup(dir);
  }
});

function filesUnder(folder: string): readonly string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(folder, e.name);
    return e.isDirectory() ? filesUnder(full) : [full];
  });
}

test('AC4 the marked login is never opened, stored or sent', async () => {
  const logDir = tempDir('worker-log-');
  const log = path.join(logDir, 'open.log');
  const rig = await startRig({
    stub: { go: true, lines: recordedLines(), hold: true },
    env: { ...hookEnv(log), CLAUDE_CODE_OAUTH_TOKEN: MARK },
  });
  try {
    const credentials = path.join(rig.userHome, '.claude', '.credentials.json');
    fs.mkdirSync(path.dirname(credentials), { recursive: true });
    fs.writeFileSync(credentials, JSON.stringify({ claudeAiOauth: { accessToken: MARK } }));
    const { port } = rig.worker;

    const { record } = await rig.started('proj', 'F1');
    const client = await rig.stream('proj', 'F1');
    const answers: string[] = [];
    try {
      rig.stub.go();
      await waitFor(() => (runEvents(client).length > 3 ? true : undefined), 10000, 'the run streams');
      answers.push(JSON.stringify(client.parser.frames));
      for (const url of ['/api/health', '/api/projects', '/api/board', '/api/features/proj/F1']) {
        answers.push((await request(port, 'GET', url)).text);
      }
    } finally {
      client.close();
    }

    const opened = openedPaths(log);
    assert.ok(opened.some((p) => p.endsWith('settings.json')), 'companion: the log really watched the worker');
    assert.deepEqual(opened.filter((p) => p.includes('.credentials.json') || p.includes(MARK)), [], 'the login file is never opened');

    const written = [...filesUnder(rig.home), ...filesUnder(rig.projects[0] as string)];
    assert.ok(written.some((f) => f.endsWith('runs.json')), `companion: the run left its files: ${written.join(', ')}`);
    assert.deepEqual(written.filter((f) => fs.readFileSync(f, 'utf8').includes(MARK)), [], 'no file holds the login');
    assert.equal(answers.join('\n').includes(MARK), false, 'no answer holds the login');
    assert.equal(record.argv.join(' ').includes(MARK), false, 'no argument holds the login');
    assert.equal(rig.stub.stdin(record.pid).includes(MARK), false, 'no message holds the login');
  } finally {
    await rig.dispose();
    cleanup(logDir);
  }
});
