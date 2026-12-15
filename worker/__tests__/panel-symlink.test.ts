// Panel finding F1: a Feature file or folder that is a symlink is never read or copied.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, request, tempDir, tempHome } from './helpers.js';
import { syncPlanVersions } from '../lib/plan-versions.js';
import { PLAN_TEXT, planProject, startOn, getDetail, featureDir, versionFiles, cleanAll } from './detail-helpers.js';

// Never a real secret: the target holds a marker string in a temp file.
const MARKER = 'SYMLINK-TARGET-MARKER-7f3a';
const MARKER_PLAN = `# Plan\n\n${MARKER}\n`;

// true when the link was made; otherwise the skip says why (Windows without developer mode).
function link(t: TestContext, target: string, at: string, type?: 'dir' | 'file'): boolean {
  try {
    fs.symlinkSync(target, at, type);
    return true;
  } catch (error) {
    const why = error as NodeJS.ErrnoException;
    console.log(`symlink case skipped: cannot create a symlink here (${why.code ?? 'ERROR'} ${why.message})`);
    t.skip(`symlink creation failed: ${why.code ?? 'ERROR'} ${why.message}`);
    return false;
  }
}

test('a symlinked plan.md is not served, not copied, and is named in a warning (17.x, panel F1)', async (t) => {
  const folder = planProject({ ignored: true, gate: true });
  const outside = tempDir('worker-link-target-');
  const home = tempHome();
  try {
    const target = path.join(outside, 'target.md');
    fs.writeFileSync(target, MARKER_PLAN);
    fs.rmSync(path.join(featureDir(folder), 'plan.md'));
    if (!link(t, target, path.join(featureDir(folder), 'plan.md'), 'file')) return;

    const sync = await syncPlanVersions(folder, 'F1');
    assert.ok(sync.warnings.some((w) => w.includes('plan.md')), `the sync names plan.md: ${JSON.stringify(sync.warnings)}`);
    assert.deepEqual(versionFiles(folder), [], 'no plan.v<n>.md is written from a symlink');

    const { worker } = await startOn(folder, home);
    try {
      const detail = await getDetail(worker);
      assert.equal(detail.plan.text.includes(MARKER), false, 'the symlink target text is not served as plan.text');
      assert.ok(detail.warnings.some((w) => w.includes('plan.md')), `a warning names plan.md: ${JSON.stringify(detail.warnings)}`);
      assert.equal((await request(worker.port, 'GET', `/api/features/proj/F1`)).text.includes(MARKER), false, 'the marker is nowhere in the response');
    } finally {
      await worker.stop();
    }

    // Companion: the same Feature with a regular plan.md is served and copied.
    fs.rmSync(path.join(featureDir(folder), 'plan.md'));
    fs.writeFileSync(path.join(featureDir(folder), 'plan.md'), PLAN_TEXT);
    await syncPlanVersions(folder, 'F1');
    assert.deepEqual(versionFiles(folder), ['plan.v1.md'], 'companion: a regular plan.md is copied');
  } finally {
    cleanAll(folder, home);
    cleanup(outside);
  }
});

test('a symlinked feature-state.md is not read as Feature state (17.x, panel F1)', async (t) => {
  const folder = planProject({ ignored: true, gate: true });
  const outside = tempDir('worker-link-target-');
  const home = tempHome();
  try {
    const target = path.join(outside, 'state.md');
    fs.writeFileSync(target, `# Feature state\n\nfeature: F1\ntitle: ${MARKER}\ngate-shown: yes\n`);
    fs.rmSync(path.join(featureDir(folder), 'feature-state.md'));
    if (!link(t, target, path.join(featureDir(folder), 'feature-state.md'), 'file')) return;

    const { worker } = await startOn(folder, home);
    try {
      const detail = await getDetail(worker);
      assert.notEqual(detail.title, MARKER, 'the title comes from no symlinked file');
      assert.ok(detail.warnings.some((w) => w.includes('feature-state.md')), `a warning names feature-state.md: ${JSON.stringify(detail.warnings)}`);
    } finally {
      await worker.stop();
    }
  } finally {
    cleanAll(folder, home);
    cleanup(outside);
  }
});

test('a Feature folder that is itself a symlink is refused by the detail and the sync (17.x, panel F1)', async (t) => {
  const folder = planProject({ ignored: true, gate: true });
  const outside = tempDir('worker-link-target-');
  const home = tempHome();
  try {
    const realDir = path.join(outside, 'F2');
    fs.mkdirSync(realDir);
    fs.writeFileSync(path.join(realDir, 'feature-state.md'), '# Feature state\n\nfeature: F2\ntitle: Linked\ngate-shown: yes\n');
    fs.writeFileSync(path.join(realDir, 'plan.md'), MARKER_PLAN);
    if (!link(t, realDir, path.join(folder, 'tasks', 'features', 'F2'), 'dir')) return;

    const sync = await syncPlanVersions(folder, 'F2');
    assert.deepEqual(fs.readdirSync(realDir).filter((n) => /^plan\.v\d+\.md$/.test(n)), [], 'nothing is written through the symlinked folder');
    assert.equal(sync.warnings.some((w) => w.includes(MARKER)), false, 'the sync warnings carry no target text');

    const { worker } = await startOn(folder, home);
    try {
      const reply = await request(worker.port, 'GET', '/api/features/proj/F2');
      assert.equal(reply.text.includes(MARKER), false, 'the linked plan text is not served');
      assert.equal(reply.status, 404, `a symlinked Feature folder is treated as missing, got ${reply.status}: ${reply.text}`);
      // Companion: the real Feature next to it is still served.
      assert.equal((await getDetail(worker)).plan.text, PLAN_TEXT, 'companion: F1 is served');
    } finally {
      await worker.stop();
    }
  } finally {
    cleanAll(folder, home);
    cleanup(outside);
  }
});
