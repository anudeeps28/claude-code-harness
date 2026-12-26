// The environment that loads one of the fixtures/*.cjs hooks into a worker under test (not a test file).
import path from 'node:path';
import { workerDir } from './helpers.js';

// NODE_OPTIONS reads a backslash as an escape, so the path is given with "/".
export function requireHook(name: string): string {
  const file = path.join(workerDir, '__tests__', 'fixtures', name);
  return `--require "${file.split(path.sep).join('/')}"`;
}
