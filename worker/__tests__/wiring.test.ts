import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, tempDir, cleanup } from './helpers.js';

const ci = () => fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');

// The text of one top-level job of ci.yml: from "  <name>:" to the next two-space-indented key.
function jobText(yaml: string, name: string): string | null {
  const lines = yaml.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}[A-Za-z0-9_-]+:/.test(lines[i] ?? '')) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

test('root npm test and CI run the worker tests (AC7)', () => {
  const root = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const testScript = root.scripts['test'] ?? '';
  // "&&", not ";": a worker failure must fail the whole of npm test.
  assert.ok(testScript.endsWith(' && npm --prefix worker test'), `root test script is: ${testScript}`);
  assert.equal(root.scripts['test:worker'], 'npm --prefix worker test');
  assert.ok(testScript.includes('scripts/__tests__/*.test.js'), 'companion: the existing suites are still in the test script');

  const yaml = ci();
  assert.ok(yaml.includes('npm --prefix worker install'), 'CI installs the worker packages');
  assert.ok(yaml.includes('npm --prefix worker test'), 'CI runs the worker tests');
  const testJob = jobText(yaml, 'test');
  assert.ok(testJob !== null && testJob.includes('npm --prefix worker install') && testJob.includes('npm --prefix worker test'),
    'the Linux "test" job installs and runs the worker tests');
});

test('the installer never copies worker/ (AC7)', () => {
  const target = tempDir('worker-install-');
  try {
    execFileSync(process.execPath, [path.join(repoRoot, 'install', 'install.js'), '--project', target, '--yes'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 120000,
    });
    // Companion: the install really ran and wrote its .claude/ folder.
    assert.ok(fs.existsSync(path.join(target, '.claude')), 'the installer did not create .claude/');
    assert.equal(fs.existsSync(path.join(target, 'worker')), false, 'worker/ was copied into the target');
    assert.equal(fs.existsSync(path.join(target, '.claude', 'worker')), false, '.claude/worker was copied into the target');
  } finally {
    cleanup(target);
  }
});

test('CI runs the worker tests on Windows (AC9)', () => {
  const job = jobText(ci(), 'worker-windows');
  assert.ok(job !== null, 'ci.yml has no worker-windows job');
  assert.match(job, /runs-on:\s*windows-latest/);
  assert.match(job, /node:\s*\[\s*20\s*,\s*22\s*\]/);
  assert.ok(job.includes('npm --prefix worker install'), 'the Windows job installs the worker packages');
  assert.ok(job.includes('npm --prefix worker test'), 'the Windows job runs the worker tests');
});

test('the job reader accepts a CRLF checkout of ci.yml (finding 2)', () => {
  const crlf = ci().replace(/\r?\n/g, '\r\n');
  const job = jobText(crlf, 'worker-windows');
  assert.ok(job !== null && job.includes('npm --prefix worker test'), 'jobText cannot read CRLF text');
});
