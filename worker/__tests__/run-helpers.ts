// A worker with approved Features and a stand-in claude, for the run tests (not a test file).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startRunIfUnchanged } from '../lib/runs-file.js';
import type { RunEntry } from '../lib/runs-file.js';
import { cleanup, git, makeFolder, repoRoot, request, spawnWorker, tempDir, tempHome } from './helpers.js';
import type { Reply, Worker } from './helpers.js';
import { featureState, issueText, openEvents, PENDING_S1, waitFor, writeProjectsFile } from './sse.js';
import type { SseClient } from './sse.js';
import { killQuietly, makeStub } from './stub.js';
import type { Stub, StubConfig, StubRun } from './stub.js';

interface FeatureSetup {
  readonly approved?: boolean;
  readonly story?: string;
  // false leaves the Feature without its tasks/issues/<fid>.md, so the worker must not start it.
  readonly task?: boolean;
}

export const taskFile = (folder: string, id: string): string => path.join(folder, 'tasks', 'issues', `${id}.md`);

// The Feature's local task file; one that is there already is left as it is.
export function writeTask(folder: string, id: string, title = 'Live feature'): void {
  fs.mkdirSync(path.dirname(taskFile(folder, id)), { recursive: true });
  if (!fs.existsSync(taskFile(folder, id))) fs.writeFileSync(taskFile(folder, id), issueText(id, title));
}

// Writes an approved (or not) Feature whose last activity is long past: no claim, no log, no heartbeat.
export function writeFeature(folder: string, fid: string, setup: FeatureSetup = {}): void {
  const file = path.join(folder, 'tasks', 'features', fid, 'feature-state.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = featureState([setup.story ?? PENDING_S1]).replace(/F1/g, fid);
  fs.writeFileSync(file, setup.approved === false ? text.replace('plan-approved: yes', 'plan-approved: no') : text);
  if (setup.task !== false) writeTask(folder, fid);
}

// The setup of `runProject` for approved Features with these ids.
export const features = (...fids: string[]): Record<string, FeatureSetup> => Object.fromEntries(fids.map((fid) => [fid, {}]));

// Saves the first run of a Feature in runs.json, the way a start saves it.
export function saveFirstRun(home: string, entry: RunEntry): void {
  assert.ok(startRunIfUnchanged(home, entry, undefined, undefined, () => entry), 'no run of the Feature was saved yet');
}

// Puts one process, the same on every system, in the place of what a crashed worker left behind: on Windows a crash
// leaves nothing (see runs.test.ts). Its command line carries the run's id, as the program's own does, but it starts
// after the run was saved: a worker that can read when it started may take it for a later process and leave it on. So it
// is for workers that cannot read it (fixtures/unread-command-line.cjs).
export function standInLeftover(home: string, record: StubRun): { readonly pid: number; stop(): void } {
  for (const pid of [record.pid, record.grandchildPid]) if (pid !== null) killQuietly(pid);
  const file = path.join(home, 'runs.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { runs: RunEntry[] };
  const run = saved.runs.find((entry) => entry.pid === record.pid);
  assert.ok(run, 'the run is saved with the id of its program');
  const script = 'setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 60000);';
  const child = spawn(process.execPath, ['-e', script, run.run], { stdio: 'ignore', detached: process.platform !== 'win32' });
  const { pid } = child;
  assert.ok(pid !== undefined, 'the stand-in has started');
  fs.writeFileSync(file, JSON.stringify({ ...saved, runs: saved.runs.map((entry) => (entry === run ? { ...entry, pid } : entry)) }));
  return { pid, stop: () => void child.kill('SIGKILL') };
}

// A project as the installer leaves it: a clean checkout of main, with the harness's own /implement scripts under
// .claude/skills/ and, like tasks/, ignored by git. It has no origin.
export function runProject(name: string, features: Readonly<Record<string, FeatureSetup>> = { F1: {} }): string {
  const folder = makeFolder(tempDir('worker-run-'), name);
  fs.cpSync(path.join(repoRoot, 'skills', 'implement', 'bin'), path.join(folder, '.claude', 'skills', 'implement', 'bin'), { recursive: true });
  for (const [fid, setup] of Object.entries(features)) writeFeature(folder, fid, setup);
  git(folder, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(folder, '.gitignore'), 'tasks/\n.claude/\n');
  git(folder, ['add', '.gitignore']);
  git(folder, ['commit', '-q', '-m', 'init']);
  return folder;
}

export interface Rig {
  readonly worker: Worker;
  readonly stub: Stub;
  readonly home: string;
  // The person's home folder as the worker sees it (empty, never the real one).
  readonly userHome: string;
  readonly projects: readonly string[];
  start(project: string, fid: string): Promise<Reply>;
  // Puts a Feature that may start into Up next, waits for its build, and returns its run id and the program's record.
  started(project: string, fid: string): Promise<{ readonly run: string; readonly record: StubRun }>;
  stream(project: string, fid: string): Promise<SseClient>;
  // Another worker on the same home; the caller stops it.
  again(): Promise<Worker>;
  dispose(): Promise<void>;
}

interface RigOptions {
  readonly stub?: StubConfig;
  // Extra keys of settings.json; `claudePath` is the stub unless it is given here.
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly env?: Readonly<Record<string, string | null>>;
  // Project id -> its folder. One project `proj` with an approved F1 by default.
  readonly projects?: Readonly<Record<string, string>>;
}

export async function startRig(options: RigOptions = {}): Promise<Rig> {
  const stub = makeStub(options.stub ?? {});
  const projects = options.projects ?? { proj: runProject('proj') };
  const home = tempHome();
  const userHome = tempDir('worker-user-');
  writeProjectsFile(home, Object.entries(projects).map(([id, folder]) => ({ id, path: folder })));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: stub.path, ...options.settings }));
  const env = { HOME: userHome, USERPROFILE: userHome, ...options.env };
  const worker = await spawnWorker({ home, env });
  const start = (project: string, fid: string) => request(worker.port, 'POST', `/api/features/${project}/${fid}/start`);
  return {
    worker,
    stub,
    home,
    userHome,
    projects: Object.values(projects),
    start,
    started: async (project, fid) => {
      const before = stub.runs().map((r) => r.pid);
      const reply = await start(project, fid);
      assert.equal(reply.status, 202, `start is accepted: ${reply.text}`);
      const position = (reply.json as { position?: unknown }).position;
      assert.ok(Number.isInteger(position) && (position as number) >= 1, `the answer gives the position in Up next: ${reply.text}`);
      const mine = () => stub.runs(before).find((r) => r.cwd === projects[project] && stub.stdin(r).includes(`/implement --resume ${fid}"`));
      const record = await waitFor(mine, 20000, `no claude was started for ${project}/${fid}`);
      const flag = record.argv.includes('--resume') ? '--resume' : '--session-id';
      const run = record.argv[record.argv.indexOf(flag) + 1];
      assert.ok(typeof run === 'string' && run !== '', `the program is given a session id: ${record.argv.join(' ')}`);
      assert.equal(stub.runs().length, before.length + 1, 'exactly one program per start');
      return { run, record };
    },
    stream: (project, fid) => openEvents(worker.port, `/api/features/${project}/${fid}/stream`),
    again: () => spawnWorker({ home, env }),
    dispose: async () => {
      await worker.stop();
      stub.dispose();
      cleanup(path.dirname(home), userHome, ...Object.values(projects).map((p) => path.dirname(p)));
    },
  };
}

// The `run` events a stream client has received.
export function runEvents(client: SseClient): ReadonlyArray<Record<string, unknown>> {
  return client.parser.frames.filter((f) => f.event === 'run').map((f) => f.data as Record<string, unknown>);
}

// A claim as a session writes it, through /implement's own feature-state.js.
export function claimFeature(project: string, session: string, now?: string): void {
  const script = path.join(repoRoot, 'skills', 'implement', 'bin', 'feature-state.js');
  const args = [script, 'claim', '--feature', 'F1', '--session', session, '--root', project];
  execFileSync(process.execPath, now === undefined ? args : [...args, '--now', now], { encoding: 'utf8' });
}
