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
const at = (name) => path.join(dir, name);
const config = fs.existsSync(at('stub.json')) ? JSON.parse(fs.readFileSync(at('stub.json'), 'utf8')) : {};
const args = process.argv.slice(2);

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
  return fs
    .readdirSync(dir)
    .filter((name) => /^run-\d+\.json$/.test(name))
    .map((name) => Number(name.slice(4, -5)))
    .filter((pid) => {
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
  const atStart = { head: head(), alive: othersAlive() };
  const grandchild = config.grandchild
    ? spawn(process.execPath, ['-e', `setInterval(() => {}, 1000); setTimeout(() => process.exit(0), ${LIFETIME_MS});`], { stdio: 'ignore' })
    : null;
  const record = {
    pid: process.pid,
    ppid: process.ppid,
    script,
    argv: args,
    cwd: process.cwd(),
    env: {
      safetyAllow: env.SAFETY_ALLOW_GIT_COMMIT_PUSH ?? null,
      unlistedAccepted: env.HARNESS_UNLISTED_COMMANDS_ACCEPTED ?? null,
      // Only a hash: the key itself is never written down.
      keyHash: env.ANTHROPIC_API_KEY === undefined ? null : createHash('sha256').update(env.ANTHROPIC_API_KEY).digest('hex'),
    },
    grandchildPid: grandchild?.pid ?? null,
    ...atStart,
  };
  fs.writeFileSync(at(`run-${process.pid}.tmp`), JSON.stringify(record));
  fs.renameSync(at(`run-${process.pid}.tmp`), at(`run-${process.pid}.json`));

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
    fs.appendFileSync(at(`stdin-${process.pid}.txt`), chunk);
    input += chunk;
    if (!began && input.includes('\n')) {
      began = true;
      fid = /\/implement --resume ([A-Za-z0-9._-]+)/.exec(input)?.[1] ?? '';
      void script_().then(() => {
        done = true;
        // Lets the last lines reach the pipe before the process goes.
        process.stdout.write('', maybeExit);
      });
    }
  });
  process.stdin.on('end', () => {
    inputEnded = true;
    fs.writeFileSync(at(`closed-${process.pid}`), '');
    maybeExit();
  });
}

async function gate(name) {
  while (!fs.existsSync(at(name))) await new Promise((resolve) => setTimeout(resolve, 10));
}

function emit(lines) {
  for (const line of lines ?? []) process.stdout.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`);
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
    if (step.emit !== undefined) emit([step.emit]);
    if (step.pause !== undefined) await new Promise((resolve) => setTimeout(resolve, step.pause));
    if (step.write !== undefined) {
      fs.mkdirSync(path.dirname(path.resolve(step.write)), { recursive: true });
      fs.writeFileSync(step.write, step.text);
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
