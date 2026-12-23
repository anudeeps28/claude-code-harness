// A real worker that can be made to end with an error from inside it (not a test file itself).
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir, workerDir } from './helpers.js';

export interface Crash {
  // 'thrown' and 'rejected': once asked to, nobody catches it. 'at-start': the start itself fails.
  readonly how: 'thrown' | 'rejected' | 'at-start';
  readonly message: string;
  readonly cause: string;
  // A property of the error, which is printed and written nowhere.
  readonly hanging: string;
}

// Loaded into the worker before it starts.
const THROWER = `
const fs = require('node:fs');
const http = require('node:http');
const plan = JSON.parse(fs.readFileSync(process.env.THROW_PLAN, 'utf8'));
function makeError() {
  const error = new Error(plan.message, { cause: new Error(plan.cause) });
  error.output = plan.hanging;
  return error;
}
if (plan.how === 'at-start') http.Server.prototype.listen = function () { throw makeError(); };
else {
  setInterval(() => {
    if (!fs.existsSync(process.env.THROW_NOW)) return;
    fs.rmSync(process.env.THROW_NOW);
    if (plan.how === 'rejected') void Promise.reject(makeError());
    else throw makeError();
  }, 20).unref();
}
`;

export interface Running {
  readonly child: ChildProcessWithoutNullStreams;
  readonly port: number | undefined;
  readonly stderr: () => string;
  // Resolves once it has ended and its output is read to the end.
  readonly ended: Promise<number | null>;
  readonly crash: () => void;
  // Closes its standard input, which stops it as the app does.
  readonly stop: () => Promise<number | null>;
  // For the end of a test.
  readonly remove: () => Promise<void>;
}

const START_LIMIT_MS = 15_000;

// Settles when it prints its start line, or ends without one.
export async function startCrashable(home: string, crash?: Crash, extra: NodeJS.ProcessEnv = {}): Promise<Running> {
  const folder = tempDir('worker-thrower-');
  const script = path.join(folder, 'thrower.cjs');
  const planFile = path.join(folder, 'plan.json');
  const now = path.join(folder, 'now');
  fs.writeFileSync(script, THROWER);
  if (crash) fs.writeFileSync(planFile, JSON.stringify(crash));
  const env = {
    ...process.env, HARNESS_HOME: home, HARNESS_WORKER_PORT: '0', HARNESS_STOP_ON_STDIN_END: '1',
    THROW_PLAN: planFile, THROW_NOW: now, ...extra,
  };
  const args = [...(crash ? ['--require', script] : []), path.join(workerDir, 'dist', 'lib', 'main.js')];
  const child = spawn(process.execPath, args, { env, stdio: 'pipe' });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const ended = new Promise<number | null>((done) => child.once('close', (code) => done(code)));
  const port = await new Promise<number | undefined>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`no start line: ${stdout}${stderr}`)); }, START_LIMIT_MS);
    const done = (found: number | undefined) => { clearTimeout(timer); resolve(found); };
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      const line = /worker listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout);
      if (line) done(Number(line[1]));
    });
    void ended.then(() => done(undefined));
  });
  const endsSoon = async () => {
    const timer = setTimeout(() => child.kill(), 10_000);
    const code = await ended;
    clearTimeout(timer);
    return code;
  };
  return {
    child,
    port,
    stderr: () => stderr,
    ended,
    crash: () => {
      assert.ok(port !== undefined, `it did not start: ${stderr}`);
      fs.writeFileSync(now, '');
    },
    stop: () => {
      child.stdin.end();
      return endsSoon();
    },
    remove: async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await ended;
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
