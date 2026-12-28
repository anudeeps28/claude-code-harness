import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempHome, useToken } from './helpers.js';
import type { Worker } from './helpers.js';
import { startServer } from '../lib/server.js';
import { waitFor, writeProjectsFile } from './sse.js';
import { syncPlanVersions } from '../lib/plan-versions.js';
import { PLAN_TEXT, planProject, startOn, getDetail, featureDir, versionFiles, cleanAll } from './detail-helpers.js';

const PLAN_EDIT_1 = `${PLAN_TEXT}\nAdded after the gate.\n`;
const PLAN_EDIT_2 = `${PLAN_EDIT_1}\nAdded again.\n`;
// Timing itself is the criterion where the worker must stay quiet: how long a no-op is watched before it is called a no-op.
const ARM_MS = 300;
const QUIET_MS = 800;

const planPath = (folder: string) => path.join(featureDir(folder), 'plan.md');
const versionPath = (folder: string, n: number) => path.join(featureDir(folder), `plan.v${n}.md`);
async function warningsNaming(worker: Parameters<typeof getDetail>[0], text: string): Promise<readonly string[]> {
  const deadline = Date.now() + 3000;
  for (;;) {
    const found = (await getDetail(worker)).warnings;
    if (found.some((w) => w.includes(text))) return found;
    if (Date.now() > deadline) assert.fail(`no warning naming ${text} within 3 s: ${JSON.stringify(found)}`);
    await pause(50);
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function bytesOf(file: string): Buffer {
  return fs.readFileSync(file);
}

// Waits until the copy holds the expected full content (not just exists), so a read never races the write.
async function untilFile(file: string, what: string, expected: string): Promise<void> {
  const read = (): boolean | undefined => {
    try {
      return fs.readFileSync(file).equals(Buffer.from(expected)) ? true : undefined;
    } catch {
      return undefined;
    }
  };
  await waitFor(read, 2000, what);
}

// The server in this process with none of the watcher's refreshes, so that only what the OS watch reports is copied.
// Git is kept from a developer's own ignore rules, as for a spawned worker.
async function watchingServer(folder: string, home: string): Promise<Worker> {
  writeProjectsFile(home, [{ id: 'proj', path: folder }]);
  const before = { ...process.env };
  process.env['GIT_CONFIG_GLOBAL'] = path.join(home, 'no-git-config');
  fs.writeFileSync(process.env['GIT_CONFIG_GLOBAL'], '');
  process.env['GIT_CONFIG_NOSYSTEM'] = '1';
  const server = await startServer({ home, port: 0, timings: { catchUpMs: [] } });
  useToken(server.port, home);
  // Timing is the criterion: the OS watch needs a moment to be live, and with no refresh a write before that is lost.
  await pause(ARM_MS);
  const stop = async () => {
    await server.close();
    for (const name of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  };
  return { port: server.port, stop } as Worker;
}

test('a plan change after the gate writes plan.v2.md and detail reports version 2 (AC2)', async () => {
  const folder = planProject({ ignored: true, gate: true, copies: { 'plan.v1.md': PLAN_TEXT } });
  const home = tempHome();
  const worker = await watchingServer(folder, home);
  try {
    // The edit is made on disk, under the running worker; the test never calls syncPlanVersions.
    fs.writeFileSync(planPath(folder), PLAN_EDIT_1);
    await untilFile(versionPath(folder, 2), 'plan.v2.md within 2 s of the edit', PLAN_EDIT_1);
    assert.ok(bytesOf(versionPath(folder, 2)).equals(Buffer.from(PLAN_EDIT_1)), 'plan.v2.md is byte-equal to the new plan.md');
    assert.ok(bytesOf(versionPath(folder, 1)).equals(Buffer.from(PLAN_TEXT)), 'plan.v1.md still holds the old plan');
    const detail = await getDetail(worker);
    assert.equal(detail.plan.version, 2, 'the detail reports version 2');
    assert.equal(detail.plan.text, PLAN_EDIT_1, 'the detail holds the newest plan text');

    // Every later change writes the next number.
    fs.writeFileSync(planPath(folder), PLAN_EDIT_2);
    await untilFile(versionPath(folder, 3), 'plan.v3.md within 2 s of the second edit', PLAN_EDIT_2);
    assert.ok(bytesOf(versionPath(folder, 3)).equals(Buffer.from(PLAN_EDIT_2)), 'plan.v3.md is byte-equal to the second new plan.md');
    assert.ok(bytesOf(versionPath(folder, 2)).equals(Buffer.from(PLAN_EDIT_1)), 'plan.v2.md was not rewritten');
    assert.equal((await getDetail(worker)).plan.version, 3);
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('no copy before the gate; a copy on start for edits made while off (AC3)', async () => {
  // 1. No gate: edits write nothing. The gate shown afterwards writes v1, which proves the worker was watching all along.
  const early = planProject({ ignored: true, gate: false });
  const earlyHome = tempHome();
  const first = await watchingServer(early, earlyHome);
  try {
    fs.writeFileSync(planPath(early), PLAN_EDIT_1);
    await pause(QUIET_MS);
    fs.writeFileSync(planPath(early), PLAN_EDIT_2);
    await pause(QUIET_MS);
    assert.deepEqual(versionFiles(early), [], 'no plan.v*.md before the gate is shown');
    const statePath = path.join(featureDir(early), 'feature-state.md');
    fs.writeFileSync(statePath, `${fs.readFileSync(statePath, 'utf8').replace('phase: coding\n', 'phase: coding\ngate-shown: yes\n')}`);
    await untilFile(versionPath(early, 1), 'plan.v1.md once the gate is shown', PLAN_EDIT_2);
    assert.ok(bytesOf(versionPath(early, 1)).equals(Buffer.from(PLAN_EDIT_2)), 'v1 is a copy of the plan as it was when the gate was first seen');
  } finally {
    await first.stop();
    cleanAll(early, earlyHome);
  }

  // 2. Gate shown, no copies, no worker running: a start writes v1; edits made while it is off give v2 at the next start.
  const folder = planProject({ ignored: true, gate: true });
  const home = tempHome();
  assert.deepEqual(versionFiles(folder), [], 'the fixture starts with no copies');
  let run = await startOn(folder, home);
  try {
    await untilFile(versionPath(folder, 1), 'plan.v1.md on start', PLAN_TEXT);
    assert.ok(bytesOf(versionPath(folder, 1)).equals(Buffer.from(PLAN_TEXT)));
    await run.worker.stop();
    fs.writeFileSync(planPath(folder), PLAN_EDIT_1);
    assert.deepEqual(versionFiles(folder), ['plan.v1.md'], 'nothing is written while the worker is off');
    run = await startOn(folder, home);
    await untilFile(versionPath(folder, 2), 'plan.v2.md on the next start', PLAN_EDIT_1);
    assert.ok(bytesOf(versionPath(folder, 2)).equals(Buffer.from(PLAN_EDIT_1)), 'v2 is the plan as edited while the worker was off');
    // An unchanged plan writes nothing new.
    await run.worker.stop();
    run = await startOn(folder, home);
    await pause(QUIET_MS);
    assert.deepEqual(versionFiles(folder), ['plan.v1.md', 'plan.v2.md'], 'a start with an unchanged plan adds no copy');
  } finally {
    await run.worker.stop();
    cleanAll(folder, home);
  }

  // 3. An existing v1 is never rewritten, even when it differs from plan.md.
  const kept = planProject({ ignored: true, gate: true, plan: PLAN_EDIT_1, copies: { 'plan.v1.md': 'ORIGINAL v1 bytes\n' } });
  const keptHome = tempHome();
  const third = await startOn(kept, keptHome);
  try {
    await untilFile(versionPath(kept, 2), 'plan.v2.md beside the old v1', PLAN_EDIT_1);
    assert.ok(bytesOf(versionPath(kept, 2)).equals(Buffer.from(PLAN_EDIT_1)), 'v2 is a copy of plan.md');
    assert.equal(bytesOf(versionPath(kept, 1)).toString('utf8'), 'ORIGINAL v1 bytes\n', 'plan.v1.md was not rewritten');
  } finally {
    await third.worker.stop();
    cleanAll(kept, keptHome);
  }
});

test('a version file git would track is not written (AC5)', async () => {
  // No .gitignore at all: git would see a new plan.v*.md as untracked. No `*` rule, so nothing is hidden.
  const folder = planProject({ ignored: false, gate: true });
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const warnings = await warningsNaming(worker, 'plan.v1.md');
    const warning = warnings.find((x) => x.includes('plan.v1.md')) ?? '';
    assert.match(warning, /tasks\/features\//, 'the warning says what to add to .gitignore');

    fs.writeFileSync(planPath(folder), PLAN_EDIT_1);
    await pause(QUIET_MS);
    assert.deepEqual(versionFiles(folder), [], 'no plan.v*.md was written');
    const status = execFileSync('git', ['-C', folder, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
    // The companion: git does see the Feature's other files here, so a version file would have shown up too.
    assert.match(status, /tasks\/features\/F1\/plan\.md/, 'git status lists plan.md, so the folder is not hidden');
    assert.doesNotMatch(status, /plan\.v\d+\.md/, 'git status shows no version file');
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('outside a git repository the warning says so and no version file is written (AC5)', async () => {
  const folder = planProject({ ignored: true, gate: true });
  fs.rmSync(path.join(folder, '.git'), { recursive: true, force: true });
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const deadline = Date.now() + 3000;
    let found: readonly string[] = [];
    while (Date.now() < deadline && !found.some((w) => /plan\.v1\.md|git repo/i.test(w))) {
      await pause(50);
      found = (await getDetail(worker)).warnings;
    }
    const warning = found.find((w) => /plan\.v1\.md|git repo/i.test(w)) ?? '';
    assert.match(warning, /not a git repository/i, `the warning says the folder is not a git repository: ${JSON.stringify(found)}`);
    assert.doesNotMatch(warning, /add tasks\/features\/ to \.gitignore/, 'it does not tell the person to edit .gitignore');
    await pause(QUIET_MS);
    assert.deepEqual(versionFiles(folder), [], 'no plan.v*.md was written');
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

test('before the gate the detail reports plan version 0 and the plan.md text (AC1)', async () => {
  const folder = planProject({ ignored: true, gate: false });
  const home = tempHome();
  const { worker } = await startOn(folder, home);
  try {
    const detail = await getDetail(worker);
    assert.deepEqual(detail.plan, { version: 0, text: PLAN_TEXT });
  } finally {
    await worker.stop();
    cleanAll(folder, home);
  }
});

// A read error that is not "missing" (finding A): a warning naming the file, and nothing is written.
const CHMOD_SKIP = process.platform === 'win32' ? 'chmod 000 does not block reads on Windows' : process.getuid?.() === 0 ? 'running as root: chmod 000 does not block reads' : false;

async function withUnreadable(
  file: string,
  options: Parameters<typeof planProject>[0],
  check: (folder: string, result: Awaited<ReturnType<typeof syncPlanVersions>>) => void,
): Promise<void> {
  const folder = planProject(options);
  const target = path.join(featureDir(folder), file);
  fs.chmodSync(target, 0o000);
  try {
    check(folder, await syncPlanVersions(folder, 'F1'));
  } finally {
    fs.chmodSync(target, 0o644);
    cleanAll(folder, tempHome());
  }
}

test('an unreadable plan.md gives a warning naming plan.md and writes nothing (AC2)', { skip: CHMOD_SKIP }, async () => {
  await withUnreadable('plan.md', { ignored: true, gate: true }, (folder, result) => {
    assert.ok(result.warnings.some((w) => w.includes('plan.md')), `a warning names plan.md: ${JSON.stringify(result.warnings)}`);
    assert.deepEqual(versionFiles(folder), [], 'no plan.v*.md was written');
  });
});

test('an unreadable newest copy gives a warning and no duplicate plan.v2.md (AC2)', { skip: CHMOD_SKIP }, async () => {
  await withUnreadable('plan.v1.md', { ignored: true, gate: true, copies: { 'plan.v1.md': PLAN_TEXT } }, (folder, result) => {
    assert.ok(result.warnings.some((w) => w.includes('plan.v1.md')), `a warning names plan.v1.md: ${JSON.stringify(result.warnings)}`);
    assert.deepEqual(versionFiles(folder), ['plan.v1.md'], 'no duplicate plan.v2.md was written');
  });
});

test('an unreadable feature-state.md gives a warning, not a silent "gate not shown" (AC2)', { skip: CHMOD_SKIP }, async () => {
  await withUnreadable('feature-state.md', { ignored: true, gate: true }, (folder, result) => {
    assert.ok(result.warnings.some((w) => w.includes('feature-state.md')), `a warning names feature-state.md: ${JSON.stringify(result.warnings)}`);
    assert.deepEqual(versionFiles(folder), [], 'no plan.v*.md was written');
  });
});
