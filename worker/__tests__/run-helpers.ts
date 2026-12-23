// A worker with approved Features and a stand-in claude, for the run tests (not a test file).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, makeFolder, repoRoot, request, spawnWorker, tempDir, tempHome } from './helpers.js';
import type { Reply, Worker } from './helpers.js';
import { featureState, openEvents, PENDING_S1, waitFor, writeProjectsFile } from './sse.js';
import type { SseClient } from './sse.js';
import { makeStub } from './stub.js';
import type { Stub, StubConfig, StubRun } from './stub.js';

export interface FeatureSetup {
  readonly approved?: boolean;
  readonly story?: string;
}

// Writes an approved (or not) Feature whose last activity is long past: no claim, no log, no heartbeat.
export function writeFeature(folder: string, fid: string, setup: FeatureSetup = {}): void {
  const file = path.join(folder, 'tasks', 'features', fid, 'feature-state.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = featureState([setup.story ?? PENDING_S1]).replace(/F1/g, fid);
  fs.writeFileSync(file, setup.approved === false ? text.replace('plan-approved: yes', 'plan-approved: no') : text);
}

// A project as the installer leaves it: the harness's own /implement scripts under .claude/skills/.
export function runProject(name: string, features: Readonly<Record<string, FeatureSetup>> = { F1: {} }): string {
  const folder = makeFolder(tempDir('worker-run-'), name);
  fs.cpSync(path.join(repoRoot, 'skills', 'implement', 'bin'), path.join(folder, '.claude', 'skills', 'implement', 'bin'), { recursive: true });
  for (const [fid, setup] of Object.entries(features)) writeFeature(folder, fid, setup);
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
  // Starts a build that must be accepted, and returns its run id and the program's record.
  started(project: string, fid: string): Promise<{ readonly run: string; readonly record: StubRun }>;
  stream(project: string, fid: string): Promise<SseClient>;
  // Another worker on the same home; the caller stops it.
  again(): Promise<Worker>;
  dispose(): Promise<void>;
}

export interface RigOptions {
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
      const before = stub.runs().length;
      const reply = await start(project, fid);
      assert.equal(reply.status, 202, `start is accepted: ${reply.text}`);
      const run = (reply.json as { run?: unknown }).run;
      assert.ok(typeof run === 'string' && run !== '', `the answer names the run: ${reply.text}`);
      const record = await waitFor(() => stub.runs().find((r) => r.argv.includes(run)), 10000, `no claude was started with the session id ${run}`);
      assert.equal(stub.runs().length, before + 1, 'exactly one program per start');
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
