import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, tempDir, workerDir } from './helpers.js';

// The sources live in worker/lib; this test runs from worker/dist/__tests__.
const libDir = path.join(workerDir, 'lib');

// Each rule is a pattern that must match nothing in worker/lib/*.ts, comments aside.
const FORBIDDEN: ReadonlyArray<{ readonly rule: string; readonly pattern: RegExp }> = [
  { rule: 'a path built by joining string literals with "/"', pattern: /['"`][^'"`\n]*\/['"`]\s*\+|\+\s*['"`]\/[^'"`\n]*['"`]|\$\{[^}]*\}\/[A-Za-z0-9_.-]/ },
  { rule: 'process.env.HOME or USERPROFILE (use os.homedir())', pattern: /process\.env\.(HOME|USERPROFILE)\b|process\.env\[\s*['"](HOME|USERPROFILE)['"]/ },
  { rule: 'exec( or execSync( (a shell string; use execFile with an argv array)', pattern: /(?<![A-Za-z0-9_.])(exec|execSync)\s*\(|\b(child_process|childProcess|cp)\.(exec|execSync)\s*\(/ },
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
  assert.ok(FORBIDDEN.some(({ pattern }) => pattern.test("childProcess.execSync('git status');")), 'the check catches a namespaced execSync');
  assert.equal(FORBIDDEN.some(({ pattern }) => pattern.test('const m = KEY.exec(text);')), false,
    'the check must allow RegExp.exec (panel F4: the scan now reaches readers/, which parse with it)');
});

// Every .ts source under `dir`, relative to it with "/" separators, subfolders included.
function sourcesUnder(dir: string): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) found.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return found.sort();
}

// One line per source under `dir` and rule it breaks.
function offencesUnder(dir: string): string[] {
  const offences: string[] = [];
  for (const name of sourcesUnder(dir)) {
    const text = stripComments(fs.readFileSync(path.join(dir, ...name.split('/')), 'utf8'));
    for (const { rule, pattern } of FORBIDDEN) {
      if (pattern.test(text)) offences.push(`lib/${name}: ${rule}`);
    }
  }
  return offences;
}

test('the portable scan reaches subfolders: planted offenders in readers/ are named (AC9, panel F4)', () => {
  const root = tempDir('worker-portable-');
  try {
    fs.mkdirSync(path.join(root, 'readers'));
    fs.writeFileSync(path.join(root, 'main.ts'), "import path from 'node:path';\nconst p = path.join('a', 'b');\n");
    fs.writeFileSync(path.join(root, 'readers', 'x.ts'), "const h = process.env.HOME;\nexecSync('git status');\n");
    const found = offencesUnder(root);
    assert.equal(found.some((f) => f.startsWith('lib/readers/x.ts') && f.includes('process.env.HOME')), true, `the home-folder read in a subfolder is named: ${found.join('; ')}`);
    assert.equal(found.some((f) => f.startsWith('lib/readers/x.ts') && f.includes('exec(')), true, `the shell string in a subfolder is named: ${found.join('; ')}`);
    assert.equal(found.some((f) => f.startsWith('lib/main.ts')), false, 'companion: the clean top-level file is not named');
  } finally {
    cleanup(root);
  }
});

test('no hard-coded path separators or home folder (AC9)', () => {
  const sources = sourcesUnder(libDir);
  // Companion: the scan saw the worker's own sources, not an empty folder, and walked into subfolders.
  assert.ok(sources.includes('main.ts') && sources.includes('server.ts') && sources.includes('projects.ts'), `scanned: ${sources.join(', ')}`);
  assert.ok(sources.some((name) => name.startsWith('readers/')), `the scan walks into subfolders: ${sources.join(', ')}`);
  const all = sources.map((name) => stripComments(fs.readFileSync(path.join(libDir, ...name.split('/')), 'utf8'))).join('\n');
  // Companion: the right way is really used (paths through node:path, the home folder through os.homedir()).
  assert.match(all, /from ['"]node:path['"]/, 'no source builds paths through node:path');
  assert.match(all, /\bhomedir\s*\(/, 'no source finds the home folder through os.homedir()');
  assert.deepEqual(offencesUnder(libDir), []);
});
