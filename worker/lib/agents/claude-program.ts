// Where the `claude` program is, and what starts it without a shell.
import fs from 'node:fs';
import path from 'node:path';
import { nodeEnv } from '../child-env.js';
import { findOnPath } from '../git.js';

interface Program {
  readonly program: string;
  readonly prefix: readonly string[];
}

const isFile = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

// npm installs a .cmd file on Windows, which only a shell can start: the program it points to is run instead.
function unwrapShim(shim: string): string | null {
  const targets = [...fs.readFileSync(shim, 'utf8').matchAll(/"%~?dp0%?\\?([^"]+\.(?:exe|js|mjs|cjs))"/gi)];
  const last = targets[targets.length - 1]?.[1];
  return last === undefined ? null : path.join(path.dirname(shim), ...last.split('\\'));
}

// `claudePath` is an absolute path, or the bare name `claude` for the one on PATH.
export function programOf(claudePath: string): Program | null {
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const found = claudePath === 'claude' ? findOnPath(names, process.env.PATH ?? '') : claudePath;
  if (found === null || !path.isAbsolute(found) || !isFile(found)) return null;
  const file = /\.(cmd|bat)$/i.test(found) ? unwrapShim(found) : found;
  if (file === null || !isFile(file)) return null;
  return /\.[cm]?js$/i.test(file) ? { program: process.execPath, prefix: [file] } : { program: file, prefix: [] };
}

// A `claude` that is a script is run by the worker's own program, as any Node script of the worker's.
export const envFor = ({ program }: Program, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  (program === process.execPath ? nodeEnv(env) : env);
