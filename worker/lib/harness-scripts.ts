// Runs a script of the project's installed harness (or of ~/.claude when the project has none) as a child process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nodeEnv } from './child-env.js';
import { findOnPath, gitExecutable } from './git.js';
import { runScript } from './spawn.js';
import type { ScriptResult } from './spawn.js';

const SCRIPT_TIMEOUT_MS = 15000;
// A platform script talks to the network and retries.
const SHELL_TIMEOUT_MS = 30000;
const END_WAIT_MS = 8000;

// The first of the project's and ~/.claude's `.claude` folders that has the file, or null.
function installed(projectDir: string, fileIn: (root: string) => string): string | null {
  return [projectDir, os.homedir()].map(fileIn).find((file) => fs.existsSync(file)) ?? null;
}

// The installed `<skill>/bin/<script>`, or null when neither place has it.
export function findHarnessScript(projectDir: string, skill: string, script: string): string | null {
  return installed(projectDir, (root) => path.join(root, '.claude', 'skills', skill, 'bin', script));
}

// The installed code platform's `<script>`, or null.
export function findPlatformScript(projectDir: string, script: string): string | null {
  return installed(projectDir, (root) => path.join(root, '.claude', 'code-platform', 'active', script));
}

// The first of `names` that the project's harness has, else the first that ~/.claude has, or null.
export function findFirstPlatformScript(projectDir: string, names: readonly string[]): string | null {
  const files = [projectDir, os.homedir()].flatMap((root) => names.map((name) => path.join(root, '.claude', 'code-platform', 'active', name)));
  return files.find((file) => fs.existsSync(file)) ?? null;
}

export function runHarnessScript(
  projectDir: string,
  file: string,
  args: readonly string[],
  timeoutMs: number = SCRIPT_TIMEOUT_MS,
): Promise<ScriptResult> {
  return runScript(process.execPath, [file, ...args], { cwd: projectDir, timeoutMs, env: nodeEnv() });
}

// On Windows it is Git for Windows' own bash, found next to git: `bash` on PATH may be another one.
export function bashProgram(): string | null {
  if (process.platform !== 'win32') return findOnPath(['bash'], process.env.PATH ?? '');
  const git = gitExecutable();
  if (git === null) return null;
  let folder = path.dirname(git);
  for (let up = 0; up < 3; up += 1) {
    folder = path.dirname(folder);
    const bash = path.join(folder, 'bin', 'bash.exe');
    if (fs.existsSync(bash)) return bash;
  }
  return null;
}

// Runs a shell script to its end. A program it left behind may keep the output open, so the wait has its own limit.
export async function runShellScript(
  projectDir: string,
  file: string,
  args: readonly string[],
  timeoutMs: number = SHELL_TIMEOUT_MS,
): Promise<ScriptResult> {
  const bash = bashProgram();
  if (bash === null) return { code: 127, stdout: '', stderr: 'bash was not found' };
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<ScriptResult>((resolve) => {
    // Past the time it takes to end the tree.
    timer = setTimeout(() => resolve({ code: 124, stdout: '', stderr: 'timed out' }), timeoutMs + END_WAIT_MS);
    timer.unref();
  });
  // The script finds its libraries from its own path, so it is given with `/` on Windows too.
  const run = runScript(bash, [file.split(path.sep).join('/'), ...args], { cwd: projectDir, timeoutMs, tree: true });
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
  }
}
