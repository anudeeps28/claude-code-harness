// Runs a script of the project's installed harness (or of ~/.claude when the project has none) as a child process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runScript } from './spawn.js';
import type { ScriptResult } from './spawn.js';

const SCRIPT_TIMEOUT_MS = 15000;

// The installed `<skill>/bin/<script>`, or null when neither place has it.
export function findHarnessScript(projectDir: string, skill: string, script: string): string | null {
  const candidates = [projectDir, os.homedir()].map((root) => path.join(root, '.claude', 'skills', skill, 'bin', script));
  return candidates.find((file) => fs.existsSync(file)) ?? null;
}

export function runHarnessScript(projectDir: string, file: string, args: readonly string[]): Promise<ScriptResult> {
  return runScript(process.execPath, [file, ...args], { cwd: projectDir, timeoutMs: SCRIPT_TIMEOUT_MS });
}
