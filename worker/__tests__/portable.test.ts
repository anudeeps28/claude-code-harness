import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { workerDir } from './helpers.js';

// The sources live in worker/lib; this test runs from worker/dist/__tests__.
const libDir = path.join(workerDir, 'lib');

// Each rule is a pattern that must match nothing in worker/lib/*.ts, comments aside.
const FORBIDDEN: ReadonlyArray<{ readonly rule: string; readonly pattern: RegExp }> = [
  { rule: 'a path built by joining string literals with "/"', pattern: /['"`][^'"`\n]*\/['"`]\s*\+|\+\s*['"`]\/[^'"`\n]*['"`]|\$\{[^}]*\}\/[A-Za-z0-9_.-]/ },
  { rule: 'process.env.HOME or USERPROFILE (use os.homedir())', pattern: /process\.env\.(HOME|USERPROFILE)\b|process\.env\[\s*['"](HOME|USERPROFILE)['"]/ },
  { rule: 'exec( or execSync( (a shell string; use execFile with an argv array)', pattern: /(?<![A-Za-z0-9_.])(exec|execSync)\s*\(|\.(exec|execSync)\s*\(/ },
  { rule: 'a shell option on a child process', pattern: /shell\s*:\s*true/ },
];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

test('the portable check can fail: planted offenders are named (AC9)', () => {
  const planted: Record<string, string> = {
    'a path built by joining string literals with "/"': "const p = dir + '/projects.json';",
    'process.env.HOME or USERPROFILE (use os.homedir())': 'const h = process.env.HOME;',
    'exec( or execSync( (a shell string; use execFile with an argv array)': "execSync('git status');",
    'a shell option on a child process': "spawn('git', [], { shell: true });",
  };
  for (const { rule, pattern } of FORBIDDEN) {
    assert.ok(pattern.test(planted[rule] ?? ''), `the check does not catch: ${rule}`);
  }
  assert.equal(FORBIDDEN.some(({ pattern }) => pattern.test("execFile('git', ['status']); path.join(a, b);")), false,
    'the check must allow execFile and path.join');
});

test('no hard-coded path separators or home folder (AC9)', () => {
  const sources = fs.readdirSync(libDir).filter((name) => name.endsWith('.ts'));
  // Companion: the scan saw the worker's own sources, not an empty folder.
  assert.ok(sources.includes('main.ts') && sources.includes('server.ts') && sources.includes('projects.ts'), `scanned: ${sources.join(', ')}`);
  const offences: string[] = [];
  const all = sources.map((name) => stripComments(fs.readFileSync(path.join(libDir, name), 'utf8'))).join('\n');
  // Companion: the right way is really used (paths through node:path, the home folder through os.homedir()).
  assert.match(all, /from ['"]node:path['"]/, 'no source builds paths through node:path');
  assert.match(all, /\bhomedir\s*\(/, 'no source finds the home folder through os.homedir()');
  for (const name of sources) {
    const text = stripComments(fs.readFileSync(path.join(libDir, name), 'utf8'));
    for (const { rule, pattern } of FORBIDDEN) {
      if (pattern.test(text)) offences.push(`lib/${name}: ${rule}`);
    }
  }
  assert.deepEqual(offences, []);
});
