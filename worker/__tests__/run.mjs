// Cross-platform test runner: lists the compiled test files itself (cmd.exe does not expand globs, and
// Node 20's test runner takes no glob), then runs them with no shell.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiled = path.join(workerDir, 'dist', '__tests__');
const files = fs.existsSync(compiled)
  ? fs.readdirSync(compiled).filter((name) => name.endsWith('.test.js')).sort().map((name) => path.join(compiled, name))
  : [];
if (files.length === 0) {
  console.error(`no compiled test files found in ${compiled}`);
  process.exit(1);
}
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
