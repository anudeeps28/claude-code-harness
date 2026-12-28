// What the Pause, Stop now, Park and Resume tests share: running builds, the four controls, and what they leave behind
// (not a test file).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, request, tempDir } from './helpers.js';
import type { Reply } from './helpers.js';
import { runProject } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { built, cardOf, eventually, queue } from './queue-helpers.js';
import type { Card } from './queue-helpers.js';
import { aliveOf } from './stub.js';
import type { RunRef, StubConfig, StubRun } from './stub.js';

export const AT_CODE = 'story S1: status=running step=code title=First story blockers= attempts=1 started=2026-12-10T10:00:00Z';
export const COMMITTED = 'story S1: status=committed title=First story blockers= commit=abc1234 attempts=1';

export const PAUSING_AT_CODE = 'Pausing · finishing write the code first';
export const PAUSED = 'Paused';
export const PARKED_AT_CODE = 'Parked by you · 0 of 1 stories done';
export const RESUMES = 'Resumes at the next free slot';

// A build that claims its Feature, then stays until it is ended: nothing but a kill makes it go.
export const HOLDING: StubConfig = { script: [{ claim: true }], hold: true, stayAlive: true };

// A project whose Features each have a story that is being built, at `step=code` unless another line is given.
export function building(fids: readonly string[], story: string = AT_CODE): string {
  return runProject('proj', Object.fromEntries(fids.map((fid) => [fid, { story }])));
}

interface ControlCard extends Card {
  readonly control?: unknown;
  readonly readOnly?: unknown;
}

export const card = (port: number, fid: string): Promise<ControlCard> => cardOf(port, 'proj', fid);

export type Action = 'pause' | 'stop' | 'park' | 'resume';

export const control = (port: number, fid: string, action: Action, project = 'proj'): Promise<Reply> =>
  request(port, 'POST', `/api/features/${project}/${fid}/${action}`);

// The control is taken: 202, and the answer is the Feature's card.
export async function accepted(port: number, fid: string, action: Action): Promise<ControlCard> {
  const reply = await control(port, fid, action);
  assert.equal(reply.status, 202, `${action} ${fid} is accepted: ${reply.text}`);
  const body = reply.json as ControlCard;
  assert.deepEqual([body.project, body.fid], ['proj', fid], `the answer of ${action} is the card: ${reply.text}`);
  return body;
}

export async function refused(port: number, fid: string, action: Action, status: number, why: RegExp = /\S/): Promise<void> {
  const reply = await control(port, fid, action);
  assert.equal(reply.status, status, `${action} ${fid}: ${reply.text}`);
  assert.match(String((reply.json as { error?: unknown } | null)?.error ?? ''), why, `${action} ${fid} says why`);
}

// Waits until the card's `control` and, when given, its status are these; returns it.
export async function until(port: number, fid: string, wanted: string, status?: string): Promise<ControlCard> {
  let last = '';
  return eventually(
    async () => {
      const now = await card(port, fid);
      last = `control ${String(now.control)}, status "${now.status}"`;
      return now.control === wanted && (status === undefined || now.status === status) ? now : undefined;
    },
    `${fid} is ${wanted}${status === undefined ? '' : ` and says "${status}"`}`,
    () => `; it has ${last}`,
  );
}

// The program of a build of `fid` that is not one of `before`, once it has claimed the Feature.
export async function newRun(rig: Rig, fid: string, before: readonly number[] = []): Promise<StubRun> {
  return eventually(
    () => {
      const mine = rig.stub.runs(before).find((r) => rig.stub.stdin(r).includes(`/implement --resume ${fid}"`));
      return mine !== undefined && rig.stub.claimOutput(mine) !== '' ? mine : undefined;
    },
    `a build of ${fid} is started and claims it`,
  );
}

export const pids = (rig: Rig): readonly number[] => rig.stub.runs().map((r) => r.pid);

// Queues each Feature and waits for its build.
export async function running(rig: Rig, ...fids: readonly string[]): Promise<readonly StubRun[]> {
  const runs: StubRun[] = [];
  for (const fid of fids) {
    await queue(rig, 'proj', fid);
    await built(rig, fid);
    runs.push(await newRun(rig, fid));
  }
  return runs;
}

export const gone = (...ids: readonly RunRef[]): Promise<void> => allGone(ids, 'every process of the run is gone');

export async function allGone(ids: readonly RunRef[], what: string): Promise<void> {
  let left = ids;
  await eventually(
    async () => {
      left = await aliveOf(ids);
      return left.length === 0 ? true : undefined;
    },
    what,
    () => `; alive: ${left.map((ref) => (typeof ref === 'number' ? ref : ref.pid)).join(', ')}`,
  );
}

export const sessionOf = (run: StubRun): string =>
  run.argv[run.argv.indexOf(run.argv.includes('--resume') ? '--resume' : '--session-id') + 1] as string;

// The one message the program was sent, as it received it.
export function messageOf(rig: Rig, run: StubRun): string {
  const line = rig.stub.stdin(run).split('\n')[0] as string;
  return (JSON.parse(line) as { message: { content: string } }).message.content;
}

const scriptOf = (project: string): string => path.join(project, '.claude', 'skills', 'implement', 'bin', 'feature-state.js');

// The project's own feature-state.js, as /implement calls it; returns what it printed.
export function featureState(project: string, args: readonly string[]): string {
  return execFileSync(process.execPath, [scriptOf(project), ...args, '--root', project], { encoding: 'utf8' });
}

export const saveStep = (project: string, fid: string, step: string): void => {
  featureState(project, ['set', '--feature', fid, '--story', 'S1', `step=${step}`]);
};

const featureFile = (project: string, fid: string, name: string): string => path.join(project, 'tasks', 'features', fid, name);

export function textOf(project: string, fid: string, name: string): string {
  try {
    return fs.readFileSync(featureFile(project, fid, name), 'utf8');
  } catch {
    return '';
  }
}

export const writeText = (project: string, fid: string, name: string, text: string): void =>
  fs.writeFileSync(featureFile(project, fid, name), text);

// One line of progress.log, written now, as progress.js writes it.
export function logLine(project: string, fid: string, event: string, detail = 'x'): void {
  const ts = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  fs.appendFileSync(featureFile(project, fid, 'progress.log'), `[harness] ts=${ts} feature=${fid} event=${event} phase=reviewing detail="${detail}"\n`);
}

// Gives the Feature a worktree of its own, holding an edited file and a new one, and names it in feature-state.md.
export function dirtyWorktree(project: string, fid: string): string {
  const folder = path.join(tempDir('worker-worktree-'), `proj-f${fid}`);
  git(project, ['worktree', 'add', '-q', '-b', `feature/${fid}-live`, folder]);
  fs.appendFileSync(path.join(folder, '.gitignore'), 'half-written\n');
  fs.mkdirSync(path.join(folder, 'src'));
  fs.writeFileSync(path.join(folder, 'src', 'new.txt'), 'half a file\n');
  const state = textOf(project, fid, 'feature-state.md').replace('gate-shown: yes', `gate-shown: yes\nfeature-worktree: ${folder}`);
  writeText(project, fid, 'feature-state.md', state);
  return folder;
}

// Every file of the worktree with its text, its git status and its HEAD.
export function snapshot(folder: string): unknown {
  const files = fs
    .readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((name) => fs.statSync(path.join(folder, name)).isFile())
    .sort()
    .map((name) => [name, fs.readFileSync(path.join(folder, name), 'utf8')]);
  return { files, status: git(folder, ['status', '--porcelain', '--untracked-files=all']), head: git(folder, ['rev-parse', 'HEAD']) };
}
