// The git lock files that stand in a Feature's folders. They are only ever named, never removed.
import fs from 'node:fs';
import path from 'node:path';
import { loadFeature } from './board-files.js';
import { runGit } from './git.js';
import type { Project } from './projects.js';

const NAMES = ['index.lock', 'HEAD.lock', 'packed-refs.lock', 'config.lock'];

async function locksIn(folder: string, names: readonly string[]): Promise<readonly string[]> {
  if (!fs.existsSync(folder)) return [];
  const run = await runGit(folder, ['rev-parse', ...names.flatMap((name) => ['--git-path', name])]);
  if (run.code !== 0) {
    console.warn(`runs: the git lock files of ${folder} could not be looked for`);
    return [];
  }
  return run.stdout.split('\n').filter(Boolean).map((file) => path.resolve(folder, file)).filter((file) => fs.existsSync(file));
}

// Looks in the project folder and in the Feature's worktree.
export async function gitLocks(project: Project, fid: string): Promise<readonly string[]> {
  const header = loadFeature(project.path, project.id, fid).value?.state.header ?? {};
  const branch = header['feature-branch'];
  const names = branch ? [...NAMES, `refs/heads/${branch}.lock`] : NAMES;
  const worktree = header['feature-worktree'];
  const folders = [project.path, ...(worktree && path.isAbsolute(worktree) ? [worktree] : [])];
  const found = await Promise.all(folders.map((folder) => locksIn(folder, names)));
  return [...new Set(found.flat())];
}
