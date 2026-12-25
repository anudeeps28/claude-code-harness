import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { spawnWorker, postJson, request, tempDir, tempHome, tempGitProject, makeFolder, workerDir, cleanup } from './helpers.js';

function gitStatus(project: string): string {
  // execFileSync throws on a non-zero exit, so an empty result is a real "clean", not a failed git.
  return execFileSync('git', ['-C', project, 'status', '--porcelain', '--ignored'], { encoding: 'utf8' });
}

function listFiles(folder: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.push(path.relative(folder, full));
    }
  };
  walk(folder);
  return found.sort();
}

function importSpecifiers(source: string): string[] {
  const specs: string[] = [];
  for (const m of source.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)) specs.push(m[1] ?? '');
  return specs;
}

// Every compiled .js file under `dir`, as a path relative to it with "/" separators, subfolders included.
function compiledFiles(dir: string): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) found.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return found.sort();
}

// One line per import in `dir` that is neither a relative file nor a node: built-in, or that is the database.
function foreignImports(dir: string): string[] {
  const offences: string[] = [];
  for (const name of compiledFiles(dir)) {
    for (const spec of importSpecifiers(fs.readFileSync(path.join(dir, ...name.split('/')), 'utf8'))) {
      if (spec.startsWith('./') || spec.startsWith('../')) continue;
      if (!spec.startsWith('node:')) offences.push(`${name} imports the non-built-in ${spec}`);
      else if (spec === 'node:sqlite') offences.push(`${name} imports a database (${spec})`);
    }
  }
  return offences;
}

test('writes only into HARNESS_HOME, nothing tracked in a project, no database (AC3)', async () => {
  const home = tempHome();
  const project = tempGitProject('tracked');
  const other = makeFolder(tempDir(), 'second');
  assert.equal(gitStatus(project), '', 'precondition: the project starts clean');
  const worker = await spawnWorker({ home });
  try {
    assert.equal((await postJson(worker.port, '/api/projects', { path: project })).status, 201);
    assert.equal((await postJson(worker.port, '/api/projects', { path: other })).status, 201);
    assert.equal((await request(worker.port, 'GET', '/api/projects')).status, 200);
    assert.equal(gitStatus(project), '', 'git must see no change in the project');
    // runs.json may or may not exist before a first run.
    assert.deepEqual(listFiles(home).filter((f) => f !== 'runs.json'),
      [path.join('logs', 'worker.log'), 'projects.json', 'settings.json', 'token']);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), path.dirname(project), path.dirname(other));
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(workerDir, 'package.json'), 'utf8')) as Record<string, unknown>;
  // No runtime dependency. An empty `dependencies: {}` counts as none: some npm versions on Windows add it when
  // `npm install` runs, and it changes nothing about what the worker needs at run time.
  assert.deepEqual(Object.keys((manifest['dependencies'] ?? {}) as Record<string, unknown>), [], 'worker/package.json declares no runtime dependency');
  assert.ok('devDependencies' in manifest, 'companion: it is the real worker manifest');

  const libDir = path.join(workerDir, 'dist', 'lib');
  const compiled = compiledFiles(libDir);
  assert.ok(compiled.includes('main.js') && compiled.includes('server.js'), 'companion: the compiled worker is there');
  assert.ok(compiled.some((name) => name.startsWith('readers/')), `companion: the scan walks into subfolders: ${compiled.join(', ')}`);
  assert.deepEqual(foreignImports(libDir), []);
});

test('the imports scan reaches subfolders: a planted import in readers/ is named (AC3, panel F4)', () => {
  const root = tempDir('worker-scan-');
  try {
    fs.mkdirSync(path.join(root, 'readers'));
    fs.writeFileSync(path.join(root, 'main.js'), "import fs from 'node:fs';\nimport './readers/x.js';\n");
    fs.writeFileSync(path.join(root, 'readers', 'x.js'), "import left from 'left-pad';\nimport { DatabaseSync } from 'node:sqlite';\n");
    const found = foreignImports(root);
    assert.ok(found.some((f) => f.includes('readers/x.js') && f.includes('left-pad')), `the third-party import in a subfolder is named: ${found.join('; ')}`);
    assert.ok(found.some((f) => f.includes('readers/x.js') && f.includes('node:sqlite')), `the database import in a subfolder is named: ${found.join('; ')}`);
    assert.equal(found.some((f) => f.startsWith('main.js')), false, 'companion: the clean top-level file is not named');
  } finally {
    cleanup(root);
  }
});
