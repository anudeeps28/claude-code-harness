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
    assert.deepEqual(listFiles(home), ['projects.json', 'settings.json']);
  } finally {
    await worker.stop();
    cleanup(path.dirname(home), path.dirname(project), path.dirname(other));
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(workerDir, 'package.json'), 'utf8')) as Record<string, unknown>;
  assert.equal('dependencies' in manifest, false, 'worker/package.json has no dependencies key');
  assert.ok('devDependencies' in manifest, 'companion: it is the real worker manifest');

  const libDir = path.join(workerDir, 'dist', 'lib');
  const compiled = fs.readdirSync(libDir).filter((name) => name.endsWith('.js'));
  assert.ok(compiled.includes('main.js') && compiled.includes('server.js'), 'companion: the compiled worker is there');
  for (const name of compiled) {
    for (const spec of importSpecifiers(fs.readFileSync(path.join(libDir, name), 'utf8'))) {
      if (spec.startsWith('./') || spec.startsWith('../')) continue;
      assert.ok(spec.startsWith('node:'), `${name} imports the non-built-in ${spec}`);
      assert.notEqual(spec, 'node:sqlite', `${name} imports a database`);
    }
  }
});
