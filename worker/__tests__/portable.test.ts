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
  // Any value but `false`: a shell path or a variable is a shell too.
  { rule: 'a shell option on a child process', pattern: /\bshell\s*:(?!\s*false\b)/ },
];

// Why this is a rule about the import, not about the call: a shell string (exec, execSync, spawn('sh', ['-c', ...]))
// can be reached through any alias, namespace, require or dynamic import, and a regex over call sites misses some form
// each time (panel round 3, G4). So no file under worker/lib except lib/git.ts and lib/spawn.ts may name child_process
// at all, in any form and with or without the node: prefix. lib/git.ts may import only execFile and lib/spawn.ts only
// spawn (argv arrays, never a shell), each as one plain named import. RegExp .exec( is not a child process and stays
// allowed: it names no module.
const CHILD_PROCESS = /['"`](?:node:)?child_process['"`]/g;
const ALLOWED_IMPORT: Readonly<Record<string, RegExp>> = {
  'git.ts': /import\s*\{\s*execFile\s*\}\s*from\s*['"`](?:node:)?child_process['"`]/g,
  'spawn.ts': /import\s*\{\s*spawn\s*\}\s*from\s*['"`](?:node:)?child_process['"`]/g,
};
const CHILD_RULE = 'child_process named outside lib/git.ts and lib/spawn.ts, or more than one plain execFile or spawn import in them (no shell strings)';

// True when `text` (comments already stripped) breaks the child_process rule for the source at `name`.
function breaksChildRule(name: string, text: string): boolean {
  const mentions = (text.match(CHILD_PROCESS) ?? []).length;
  const allowed = ALLOWED_IMPORT[name];
  if (allowed === undefined) return mentions > 0;
  return mentions > 1 || mentions !== (text.match(allowed) ?? []).length;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

test('the portable check can fail: planted offenders are named (AC9)', () => {
  const planted: Record<string, string> = {
    'a path built by joining string literals with "/"': "const p = dir + '/projects.json';",
    'process.env.HOME or USERPROFILE (use os.homedir())': 'const h = process.env.HOME;',
    'a shell option on a child process': "spawn('git', [], { shell: true });",
  };
  for (const { rule, pattern } of FORBIDDEN) {
    assert.ok(pattern.test(planted[rule] ?? ''), `the check does not catch: ${rule}`);
  }
  assert.equal(FORBIDDEN.some(({ pattern }) => pattern.test("execFile('git', ['status']); path.join(a, b);")), false,
    'the check must allow execFile and path.join');
  assert.equal(FORBIDDEN.some(({ pattern }) => pattern.test('const m = KEY.exec(text);')), false,
    'the check must allow RegExp.exec (panel F4: the scan now reaches readers/, which parse with it)');
  assert.equal(breaksChildRule('readers/x.ts', 'const m = KEY.exec(text);'), false, 'RegExp.exec names no child_process module');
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
    if (breaksChildRule(name, text)) offences.push(`lib/${name}: ${CHILD_RULE}`);
  }
  return offences;
}

test('the portable scan reaches subfolders: planted offenders in readers/ are named (AC9, panel F4)', () => {
  const root = tempDir('worker-portable-');
  try {
    fs.mkdirSync(path.join(root, 'readers'));
    fs.writeFileSync(path.join(root, 'main.ts'), "import path from 'node:path';\nconst p = path.join('a', 'b');\n");
    fs.writeFileSync(path.join(root, 'readers', 'x.ts'), "const h = process.env.HOME;\nimport { execSync } from 'node:child_process';\n");
    const found = offencesUnder(root);
    assert.equal(found.some((f) => f.startsWith('lib/readers/x.ts') && f.includes('process.env.HOME')), true, `the home-folder read in a subfolder is named: ${found.join('; ')}`);
    assert.equal(found.some((f) => f.startsWith('lib/readers/x.ts') && f.includes('child_process')), true, `the child_process import in a subfolder is named: ${found.join('; ')}`);
    assert.equal(found.some((f) => f.startsWith('lib/main.ts')), false, 'companion: the clean top-level file is not named');
  } finally {
    cleanup(root);
  }
});

// Each form of reaching a shell, planted as its own file; `file` is where it sits under the scanned folder.
const CHILD_CASES: ReadonlyArray<{ readonly form: string; readonly file: string; readonly source: string; readonly flagged: boolean }> = [
  { form: 'proc.exec( through a default import', file: 'readers/a.ts', source: "import proc from 'node:child_process';\nproc.exec('ls');\n", flagged: true },
  { form: 'child.execSync( through a namespace import', file: 'readers/b.ts', source: "import * as child from 'child_process';\nchild.execSync('ls');\n", flagged: true },
  { form: "require('node:child_process').execSync(", file: 'readers/c.ts', source: "const out = require('node:child_process').execSync('ls');\n", flagged: true },
  { form: "(await import('node:child_process')).exec(", file: 'readers/d.ts', source: "const out = (await import('node:child_process')).exec('ls');\n", flagged: true },
  { form: 'import { exec as run }', file: 'readers/e.ts', source: "import { exec as run } from 'node:child_process';\nrun('ls');\n", flagged: true },
  { form: "spawn('sh', ['-c', ...])", file: 'readers/f.ts', source: "import { spawn } from 'node:child_process';\nspawn('sh', ['-c', 'ls']);\n", flagged: true },
  { form: 'a plain named import of exec', file: 'readers/g.ts', source: "import { exec } from 'child_process';\n", flagged: true },
  { form: 'a destructured require without the node: prefix', file: 'readers/h.ts', source: "const { execSync } = require('child_process');\n", flagged: true },
  { form: 'lib/git.ts importing execFile and exec', file: 'git.ts', source: "import { execFile, exec } from 'node:child_process';\n", flagged: true },
  { form: 'lib/git.ts importing spawn', file: 'git.ts', source: "import { spawn } from 'node:child_process';\n", flagged: true },
  { form: 'lib/git.ts importing execFile as another name', file: 'git.ts', source: "import { execFile as run } from 'node:child_process';\n", flagged: true },
  { form: 'lib/git.ts requiring child_process besides its import', file: 'git.ts', source: "import { execFile } from 'node:child_process';\nconst cp = require('node:child_process');\n", flagged: true },
  { form: 'lib/git.ts importing only execFile (allowed)', file: 'git.ts', source: "import { execFile } from 'node:child_process';\nexecFile('git', ['status']);\n", flagged: false },
  { form: 'lib/spawn.ts importing only spawn (allowed)', file: 'spawn.ts', source: "import { spawn } from 'node:child_process';\nspawn(program, args);\n", flagged: false },
  { form: 'lib/spawn.ts importing exec', file: 'spawn.ts', source: "import { exec } from 'node:child_process';\n", flagged: true },
  { form: 'lib/spawn.ts importing spawn and execSync', file: 'spawn.ts', source: "import { spawn, execSync } from 'node:child_process';\n", flagged: true },
  { form: 'lib/spawn.ts importing spawn twice', file: 'spawn.ts', source: "import { spawn } from 'node:child_process';\nimport { spawn } from 'child_process';\n", flagged: true },
  { form: 'lib/spawn.ts requiring child_process besides its import', file: 'spawn.ts', source: "import { spawn } from 'node:child_process';\nconst cp = require('node:child_process');\n", flagged: true },
  { form: 'spawn imported by a spawn.ts in a subfolder', file: 'agents/spawn.ts', source: "import { spawn } from 'node:child_process';\n", flagged: true },
  { form: 'RegExp .exec( with no child_process (allowed)', file: 'readers/i.ts', source: 'const m = /a/.exec(text);\nconst n = KEY.exec(text);\n', flagged: false },
  { form: 'a comment naming child_process (allowed)', file: 'readers/j.ts', source: "// not from 'node:child_process'\n", flagged: false },
];

test('the child_process rule can fail: each planted form is named, RegExp.exec is allowed (AC9, panel G4)', () => {
  for (const c of CHILD_CASES) {
    const root = tempDir('worker-portable-');
    try {
      const at = path.join(root, ...c.file.split('/'));
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, c.source);
      const found = offencesUnder(root).filter((f) => f.startsWith(`lib/${c.file}:`));
      assert.equal(found.length > 0, c.flagged, `${c.form}: ${c.flagged ? 'is not named' : 'is wrongly named'} (${found.join('; ')})`);
      if (c.flagged) assert.ok(found.some((f) => f.includes('child_process')), `${c.form}: named under the child_process rule (${found.join('; ')})`);
    } finally {
      cleanup(root);
    }
  }
});

test('AC12 a shell option is refused in lib/spawn.ts, whatever its value', () => {
  for (const option of ['shell: true', "shell: '/bin/sh'", 'shell: useShell']) {
    const root = tempDir('worker-portable-');
    try {
      fs.writeFileSync(path.join(root, 'spawn.ts'), `import { spawn } from 'node:child_process';\nspawn(program, args, { ${option} });\n`);
      assert.deepEqual(offencesUnder(root), ['lib/spawn.ts: a shell option on a child process'], option);
    } finally {
      cleanup(root);
    }
  }
});

test('AC12 lib/git.ts and lib/spawn.ts are the two files that start programs', () => {
  const starting = sourcesUnder(libDir).filter((name) => (stripComments(fs.readFileSync(path.join(libDir, ...name.split('/')), 'utf8')).match(CHILD_PROCESS) ?? []).length > 0);
  assert.deepEqual(starting, ['git.ts', 'spawn.ts']);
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
