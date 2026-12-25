#!/usr/bin/env node
// Stand-in for the `claude` program. A test copies this file into a temp folder: everything it is told (stub.json)
// and everything it records sits next to the copy, so no environment variable has to survive the worker.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const dir = path.dirname(script);
// Windows soon gives the id of a program that has ended to another one, so there a program that ends by itself says so.
const WINDOWS = process.platform === 'win32';
const endedFile = (pid) => path.join(dir, `ended-${pid}`);
const at = (name) => path.join(dir, name);
const config = fs.existsSync(at('stub.json')) ? JSON.parse(fs.readFileSync(at('stub.json'), 'utf8')) : {};
const args = process.argv.slice(2);
// `pid` in stub.json is recorded in place of the real id, so that a test can give two runs one id.
const PID = config.pid ?? process.pid;
// How many runs had this id before: a run's files are named <pid>.<nth>, so a reused id never touches an ended run's.
const NTH = fs.readdirSync(dir).filter((name) => name.startsWith(`run-${PID}.`) && name.endsWith('.json')).length;
const ID = `${PID}.${NTH}`;

// A stub never outlives its test by much.
const LIFETIME_MS = 60000;

if (args.includes('--version')) {
  process.stdout.write(`${config.version ?? '2.1.347'} (Claude Code)\n`);
} else {
  run();
}

// The commit checked out in the working folder at this moment, or null when it is no git repo.
function head() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

// The other recorded runs whose program is still there.
function othersAlive() {
  const names = fs.readdirSync(dir).filter((name) => /^run-\d+\.\d+\.json$/.test(name));
  return [...new Set(names.map((name) => Number(name.split(/[-.]/)[1])))]
    .filter((pid) => {
      if (pid === PID) return false;
      if (WINDOWS && fs.existsSync(endedFile(pid))) return false;
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return error.code === 'EPERM';
      }
    });
}

// The Feature named by the one message this run is sent; `$FID` in a script step stands for it.
let fid = '';
const named = (text) => text.split('$FID').join(fid);

function run() {
  const env = process.env;
  if (WINDOWS) {
    fs.rmSync(endedFile(process.pid), { force: true });
    process.on('exit', () => fs.writeFileSync(endedFile(process.pid), ''));
  }
  const atStart = { head: head(), alive: othersAlive() };
  if (config.stubborn) process.on('SIGTERM', () => {});
  if (config.witness) witness();
  const grandchild = config.grandchild ? spawn(process.execPath, ['-e', stay()], childOptions()) : null;
  // With `deep`, a child that starts a child of its own; their ids are written to deep-<pid>.<nth>.txt.
  if (config.deep) deep();
  const record = {
    pid: PID,
    nth: NTH,
    ppid: process.ppid,
    script,
    argv: args,
    cwd: process.cwd(),
    env: {
      safetyAllow: env.SAFETY_ALLOW_GIT_COMMIT_PUSH ?? null,
      unlistedAccepted: env.HARNESS_UNLISTED_COMMANDS_ACCEPTED ?? null,
      sessionStateEvents: env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS ?? null,
      // Only a hash: the key itself is never written down.
      keyHash: env.ANTHROPIC_API_KEY === undefined ? null : createHash('sha256').update(env.ANTHROPIC_API_KEY).digest('hex'),
    },
    grandchildPid: grandchild?.pid ?? null,
    ...atStart,
  };
  fs.writeFileSync(at(`run-${ID}.tmp`), JSON.stringify(record));
  fs.renameSync(at(`run-${ID}.tmp`), at(`run-${ID}.json`));

  let input = '';
  let began = false;
  let done = false;
  let inputEnded = false;
  // With `stayAlive` the stub never ends by itself, whatever happens to its pipes: only a kill ends it.
  const maybeExit = () => {
    if (done && inputEnded && !config.stayAlive) process.exit(0);
  };
  setInterval(() => {}, 1000);
  setTimeout(() => process.exit(0), LIFETIME_MS);
  process.stdout.on('error', () => {});
  process.stdin.on('error', () => {});
  process.stdin.on('data', (chunk) => {
    fs.appendFileSync(at(`stdin-${ID}.txt`), chunk);
    input += chunk;
    if (!began && input.includes('\n')) {
      began = true;
      fid = /\/implement (?:--resume )?([A-Za-z0-9._-]+)/.exec(input)?.[1] ?? '';
      void script_().then(() => {
        done = true;
        // Lets the last lines reach the pipe before the process goes.
        process.stdout.write('', maybeExit);
      });
    }
  });
  process.stdin.on('end', () => {
    inputEnded = true;
    fs.writeFileSync(at(`closed-${ID}.txt`), '');
    maybeExit();
  });
}

// What a child of the stub runs: it stays. With `stubborn` it ignores SIGTERM.
function stay() {
  const ignore = config.stubborn ? "process.on('SIGTERM', () => {});" : '';
  return `${ignore}setInterval(() => {}, 1000); setTimeout(() => process.exit(0), ${LIFETIME_MS});`;
}

// With `detached`, each child leads a process group of its own, as the real claude starts every shell command.
function childOptions() {
  return { stdio: 'ignore', detached: config.detached === true, windowsHide: true };
}

function deep() {
  const middle = `const fs = require('node:fs');
const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(stay())}], ${JSON.stringify(childOptions())});
fs.writeFileSync(process.argv[1] + '.tmp', JSON.stringify([process.pid, c.pid]));
fs.renameSync(process.argv[1] + '.tmp', process.argv[1]);
${stay()}`;
  spawn(process.execPath, ['-e', middle, at(`deep-${ID}.txt`)], childOptions());
}

// With `witness`, what the progress log held when the program was asked to end is kept in term-<pid>.<nth>.txt. Windows ends
// a program without asking.
function witness() {
  process.on('SIGTERM', () => {
    const log = path.resolve('tasks', 'features', fid, 'progress.log');
    fs.writeFileSync(at(`term-${ID}.txt`), fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
    process.exit(0);
  });
}

const featureState = () => path.resolve('.claude', 'skills', 'implement', 'bin', 'feature-state.js');

// What /implement does first: claims the Feature for this run's session with the project's own feature-state.js.
// What it printed (free, or busy) is kept in claim-<pid>.<nth>.txt.
function claim() {
  const session = args[args.indexOf(args.includes('--resume') ? '--resume' : '--session-id') + 1];
  let said;
  try {
    said = execFileSync(process.execPath, [featureState(), 'claim', '--feature', fid, '--session', session, '--root', '.'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    said = `${error.stdout}${error.stderr}`;
  }
  fs.writeFileSync(at(`claim-${ID}.tmp`), said);
  fs.renameSync(at(`claim-${ID}.tmp`), at(`claim-${ID}.txt`));
}

async function gate(name) {
  while (!fs.existsSync(at(name))) await new Promise((resolve) => setTimeout(resolve, 10));
}

// As the real program: the session state is told only when it is asked for.
const told = (line) => line?.subtype !== 'session_state_changed' || process.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS === '1';

function emit(lines) {
  for (const line of (lines ?? []).filter(told)) process.stdout.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`);
}

// `lines`, then (with `hold`) a wait for the file `release`, then `tail`. With `go`, nothing before the file `go`.
async function script_() {
  if (config.go) await gate('go');
  emit(config.lines);
  await play(config.script);
  if (config.hold) await gate('release');
  emit(config.tail);
}

// `script`: lines to print mixed with things the program does while it runs, one step after another.
// {emit: line} prints it, {pause: ms} waits, {write: file, text} writes and {remove: file} deletes (from the working folder),
// {lines: file, count} waits until the file holds that many lines. {gate: name} waits for the test's signal of that name
// and {append: file, text} adds to a file; in both, `$FID` is the Feature this run was told to build.
async function play(steps) {
  for (const step of steps ?? []) {
    if (step.claim !== undefined) claim();
    // {state: [args]} runs the project's feature-state.js as a child, as /implement does.
    if (step.state !== undefined) execFileSync(process.execPath, [featureState(), ...step.state.map(named), '--root', '.'], { stdio: 'ignore' });
    if (step.emit !== undefined) emit([step.emit]);
    // {fail: text} writes it to stderr and exits 1, as a program that cannot go on.
    if (step.fail !== undefined) await new Promise(() => process.stderr.write(named(step.fail), () => process.exit(1)));
    if (step.pause !== undefined) await new Promise((resolve) => setTimeout(resolve, step.pause));
    if (step.write !== undefined) {
      fs.mkdirSync(path.dirname(path.resolve(named(step.write))), { recursive: true });
      fs.writeFileSync(named(step.write), step.text);
    }
    // {questions: [entries]} records each with the project's own questions.js, as /implement does.
    for (const entry of step.questions ?? []) {
      const script = path.resolve('.claude', 'skills', 'implement', 'bin', 'questions.js');
      execFileSync(process.execPath, [script, 'add', '-', '--feature', fid, '--root', '.'], { input: JSON.stringify(entry), stdio: ['pipe', 'ignore', 'pipe'] });
    }
    if (step.remove !== undefined) fs.rmSync(step.remove, { force: true });
    if (step.lines !== undefined) await linesIn(step.lines, step.count);
    if (step.gate !== undefined) await gate(named(step.gate));
    if (step.append !== undefined) fs.appendFileSync(named(step.append), named(step.text));
  }
}

// Waits until the file holds `count` whole lines.
async function linesIn(file, count) {
  const read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').length - 1 : 0);
  while (read() < count) await new Promise((resolve) => setTimeout(resolve, 10));
}
