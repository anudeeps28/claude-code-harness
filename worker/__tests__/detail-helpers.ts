// Fixtures for the Feature detail tests: a temp git project holding Feature F1 (not a test file).
import fs from 'node:fs';
import path from 'node:path';
import { git, makeFolder, tempDir, tempHome, spawnWorker, request, cleanup } from './helpers.js';
import type { Worker } from './helpers.js';
import { featureState, writeProjectsFile } from './sse.js';

export const PLAN_TEXT = '# Plan\n\n## Story #S1\n\nBuild the first thing.\n';

export interface PlanProjectOptions {
  // true: a .gitignore holding `tasks/features/`; false: no ignore rule of any kind.
  readonly ignored: boolean;
  readonly gate: boolean;
  readonly plan?: string;
  // Version copies that already exist, by file name.
  readonly copies?: Readonly<Record<string, string>>;
}

export function featureDir(folder: string, fid = 'F1'): string {
  return path.join(folder, 'tasks', 'features', fid);
}

// A real repo on main with one commit; Feature F1 sits in its working tree, untracked or ignored.
export function planProject(options: PlanProjectOptions): string {
  const folder = makeFolder(tempDir('worker-detail-'), 'proj');
  git(folder, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(folder, 'README.md'), 'readme\n');
  if (options.ignored) fs.writeFileSync(path.join(folder, '.gitignore'), 'tasks/features/\n');
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-q', '-m', 'base']);
  const dir = featureDir(folder);
  fs.mkdirSync(dir, { recursive: true });
  const state = featureState(['story S1: status=pending title=First story blockers= attempts=0']);
  fs.writeFileSync(path.join(dir, 'feature-state.md'), options.gate ? state : state.replace('gate-shown: yes\n', ''));
  fs.writeFileSync(path.join(dir, 'plan.md'), options.plan ?? PLAN_TEXT);
  for (const [name, text] of Object.entries(options.copies ?? {})) fs.writeFileSync(path.join(dir, name), text);
  return folder;
}

// An empty file the child reads as its global git config, so a developer's own ignore rules cannot hide a path.
function emptyGitConfig(): string {
  const file = path.join(tempDir('worker-gitcfg-'), 'config');
  fs.writeFileSync(file, '');
  return file;
}

export interface Started {
  readonly worker: Worker;
  readonly home: string;
}

// Registers `folder` as project "proj" in a fresh home and spawns the real worker on it.
export async function startOn(folder: string, home: string = tempHome()): Promise<Started> {
  writeProjectsFile(home, [{ id: 'proj', path: folder }]);
  const worker = await spawnWorker({ home, env: { GIT_CONFIG_GLOBAL: emptyGitConfig(), GIT_CONFIG_NOSYSTEM: '1' } });
  return { worker, home };
}

export interface Detail {
  readonly fid: string;
  readonly title: string;
  readonly branch: string;
  readonly base: string;
  readonly started: string;
  readonly stories: readonly { sid: string; title: string; status: string; commit: string; started: string; finished: string }[];
  readonly commits: unknown;
  readonly plan: { readonly version: number; readonly text: string };
  readonly changes: unknown;
  readonly readOnly: boolean;
  readonly contextUsed?: unknown;
  readonly warnings: readonly string[];
}

export async function getDetail(worker: Worker, project = 'proj', fid = 'F1'): Promise<Detail> {
  const reply = await request(worker.port, 'GET', `/api/features/${project}/${fid}`);
  if (reply.status !== 200) throw new Error(`GET detail answered ${reply.status}: ${reply.text}`);
  return reply.json as Detail;
}

export function versionFiles(folder: string): string[] {
  return fs.readdirSync(featureDir(folder)).filter((n) => /^plan\.v\d+\.md$/.test(n)).sort();
}

export function cleanAll(folder: string, home: string): void {
  cleanup(path.dirname(folder), path.dirname(home));
}
