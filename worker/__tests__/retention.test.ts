// The cleanup at start: what goes after `historyDays`, and what never does (story 6j2VRfxPc5RRR6W2: AC2, AC5).
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanHistory } from '../lib/retention.js';
import { readHistoryDays } from '../lib/settings.js';
import { cleanup, git, repoRoot, request, tempDir, tempHome, tempRepoWithBranch } from './helpers.js';
import type { GitProject } from './helpers.js';
import { claimFeature, startRig, writeTask } from './run-helpers.js';
import { waitFor } from './sse.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const RUN_STARTED = '2026-12-09T08:00:00Z';
const HISTORY = ['evidence/shot.png', 'side-chat.jsonl', 'steps.jsonl'];
const SUMMARY = ['feature-state.md', 'plan.md', 'plan.v1.md', 'progress.log'];

// A repo on main whose branch feature/work is merged, with a second branch that is not.
function repo(): GitProject & { readonly openSha: string } {
  const project = tempRepoWithBranch({ '.gitignore': 'tasks/\n.claude/\n' }, true);
  git(project.folder, ['checkout', '-q', '-b', 'feature/open']);
  fs.writeFileSync(path.join(project.folder, 'open.txt'), 'open\n');
  git(project.folder, ['add', 'open.txt']);
  git(project.folder, ['commit', '-q', '-m', 'open']);
  const openSha = git(project.folder, ['rev-parse', 'HEAD']);
  git(project.folder, ['checkout', '-q', 'main']);
  return { ...project, openSha };
}

const featureDir = (folder: string, fid: string): string => path.join(folder, 'tasks', 'features', fid);

function write(dir: string, name: string, text = `${name}\n`): void {
  const file = path.join(dir, ...name.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// Sets the real file times of a path and of everything below it; a link's target is left as it is.
function age(file: string, days: number): void {
  const at = new Date(Date.now() - days * DAY_MS);
  const info = fs.lstatSync(file);
  if (info.isSymbolicLink()) return fs.lutimesSync(file, at, at);
  if (info.isDirectory()) for (const name of fs.readdirSync(file)) age(path.join(file, name), days);
  fs.utimesSync(file, at, at);
}

// Every file below `dir`, by its path with "/"; a link is listed, not entered.
function listing(dir: string, prefix = ''): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? listing(path.join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]))
    .sort();
}

// A Feature whose one story is committed; with `pr` its PR was opened.
function writeShipped(dir: string, fid: string, sha: string, pr = true): void {
  write(dir, 'feature-state.md', [
    `# Feature state - ${fid}`, '', `feature: ${fid}`, `title: Shipped ${fid}`, 'plan-approved: yes', 'base: main', 'feature-branch: feature/work',
    'phase: shipping', 'updated: 2026-12-10T10:00:00Z', 'gate-shown: yes', '', '## Stories', '',
    `story S1: status=committed title=First story blockers= commit=${sha} attempts=1`, '',
  ].join('\n'));
  const line = (ts: string, event: string) => `[harness] ts=${ts} feature=${fid} event=${event}`;
  write(dir, 'progress.log', [
    line(RUN_STARTED, 'run-started phase=coding'),
    ...(pr ? [line('2026-12-10T11:00:00Z', 'pr-opened phase=shipping detail="PR #212"')] : []),
    '',
  ].join('\n'));
  write(dir, 'plan.md', '# Plan\n');
  // The same text, so that the worker's own plan copy sync adds nothing to the folder.
  write(dir, 'plan.v1.md', '# Plan\n');
}

const writeHistory = (dir: string): void => HISTORY.forEach((name) => write(dir, name));

// An idle, merged, very old Feature whose name sorts after the others: the cleanup takes Features in turn, so once
// its history is gone the ones before it have been decided.
const LAST = 'zz_last';

// A step file 91 days old beside proof with one file of 91 days and one of 1 day.
function writeMixedProof(dir: string, sha: string): void {
  writeShipped(dir, 'mixed', sha);
  for (const name of ['evidence/old.png', 'evidence/young.png', 'steps.jsonl']) write(dir, name);
  age(dir, 91);
  age(path.join(dir, 'evidence', 'young.png'), 1);
}

// The cleanup called here and awaited, with these settings: when it returns it has decided everything.
async function cleanNow(folder: string, settings: Record<string, unknown>): Promise<void> {
  const home = tempHome();
  try {
    write(home, 'settings.json', JSON.stringify(settings));
    await cleanHistory({ projects: [{ id: 'proj', path: folder }], days: readHistoryDays(home), active: () => false });
  } finally {
    cleanup(home);
  }
}

// Story 6jG5GQHcrpg29Qp2: the board's new rule for Merged deletes nothing more.
test('AC10 history goes by the old rule only', async () => {
  const { folder, sha } = repo();
  // Both are merged by git, both as old; only the log of one names a PR.
  writeShipped(featureDir(folder, 'named'), 'named', sha);
  writeShipped(featureDir(folder, 'silent'), 'silent', sha, false);
  for (const fid of ['named', 'silent']) {
    writeHistory(featureDir(folder, fid));
    age(featureDir(folder, fid), 400);
  }
  try {
    await cleanNow(folder, {});
    assert.deepEqual(listing(featureDir(folder, 'named')), SUMMARY, 'companion: its twin of the same age goes');
    assert.deepEqual(listing(featureDir(folder, 'silent')), [...HISTORY, ...SUMMARY].sort(), 'no PR in the log: all stays');
  } finally {
    cleanup(path.dirname(folder));
  }
});

interface BoardReply {
  readonly completed: readonly { fid: string; title: string; status: string; stories: readonly { sid: string; title: string }[] }[];
}

const SETTINGS: ReadonlyArray<{ readonly name: string; readonly settings: Record<string, unknown>; readonly days: number }> = [
  { name: 'the default (90 days)', settings: {}, days: 90 },
  { name: '30', settings: { historyDays: 30 }, days: 30 },
  { name: '90', settings: { historyDays: 90 }, days: 90 },
  { name: '365', settings: { historyDays: 365 }, days: 365 },
  { name: 'forever', settings: { historyDays: 'forever' }, days: Infinity },
];

test('AC2 91 days goes, 89 stays, for each setting; the summary remains', async () => {
  for (const { name, settings, days } of SETTINGS) {
    const { folder, sha } = repo();
    // 91 and 89 days, and a day each side of this setting's own limit.
    const over = Number.isFinite(days) ? days + 1 : 4000;
    const under = Number.isFinite(days) ? days - 1 : 2000;
    const sentinel: Readonly<Record<string, number>> = Number.isFinite(days) ? { [LAST]: 4000 } : {};
    const ages: Readonly<Record<string, number>> = { old91: 91, young89: 89, over, under, ...sentinel };
    for (const [fid, old] of Object.entries(ages)) {
      const dir = featureDir(folder, fid);
      writeShipped(dir, fid, sha);
      writeHistory(dir);
      age(dir, old);
    }
    const before = Object.fromEntries(Object.keys(ages).map((fid) => [fid, SUMMARY.map((file) => fs.readFileSync(path.join(featureDir(folder, fid), file), 'utf8'))]));
    const gone = Object.entries(ages).filter(([, old]) => old > days).map(([fid]) => fid);
    const mixed = featureDir(folder, 'mixed');
    writeMixedProof(mixed, sha);
    if (!Number.isFinite(days)) await cleanNow(folder, settings);

    const rig = await startRig({ settings, projects: { proj: folder } });
    try {
      await waitFor(
        () => (gone.every((fid) => HISTORY.every((file) => !fs.existsSync(path.join(featureDir(folder, fid), file)))) ? true : undefined),
        10000,
        `${name}: the step, proof and side-chat files of ${gone.join(', ')} are deleted at start`,
      );
      for (const [fid, old] of Object.entries(ages)) {
        const dir = featureDir(folder, fid);
        const expected = old > days ? SUMMARY : [...HISTORY, ...SUMMARY].sort();
        assert.deepEqual(listing(dir), expected, `${name}: the files of a Feature ${old} days old`);
        assert.equal(fs.existsSync(path.join(dir, 'evidence')), old <= days, `${name}: the evidence folder, ${old} days old`);
        assert.deepEqual(SUMMARY.map((file) => fs.readFileSync(path.join(dir, file), 'utf8')), before[fid], `${name}: the summary of ${fid} is as it was`);
      }
      // Proof is old only as a whole: one young file keeps the old one too.
      const stepsStay = days >= 91 ? ['steps.jsonl'] : [];
      const mixedLeft = ['evidence/old.png', 'evidence/young.png', 'feature-state.md', 'plan.md', 'plan.v1.md', 'progress.log', ...stepsStay];
      assert.deepEqual(listing(mixed), mixedLeft.sort(), `${name}: proof with one young file`);
      const board = (await request(rig.worker.port, 'GET', '/api/board')).json as BoardReply;
      for (const fid of Object.keys(ages)) {
        const card = board.completed.find((c) => c.fid === fid);
        assert.ok(card, `${name}: ${fid} is in completed`);
        assert.equal(card.title, `Shipped ${fid}`);
        assert.match(card.status, /^Merged/);
        assert.deepEqual(card.stories.map((s) => [s.sid, s.title]), [['S1', 'First story']]);
        const reply = await request(rig.worker.port, 'GET', `/api/features/proj/${fid}`);
        const detail = reply.json as { started: string; stories: { sid: string; commit: string }[]; commits: { story?: string }[] };
        assert.equal(detail.started, RUN_STARTED, `${name}: the date of ${fid}`);
        assert.deepEqual(detail.stories.map((s) => [s.sid, s.commit]), [['S1', sha]]);
        assert.ok(detail.commits.some((c) => c.story === 'S1'), `${name}: the commits of ${fid}`);
      }
    } finally {
      await rig.dispose();
    }
  }
});

// A link as the platform allows it; false, with the test skipped, where it does not.
function link(t: TestContext, target: string, at: string, type: 'junction' | 'file'): boolean {
  try {
    fs.symlinkSync(target, at, type);
    return true;
  } catch (error) {
    t.skip(`symlink creation failed: ${(error as NodeJS.ErrnoException).code ?? 'ERROR'}`);
    return false;
  }
}

const KEPT_FILES = [
  'brief.md', 'claim.md', 'decisions-log.md', 'feature-state.md', 'heartbeat', 'notes/keep.txt', 'phase.md', 'plan.md',
  'plan.v1.md', 'progress.log', 'questions.json',
];

function writeEveryKind(dir: string, fid: string, sha: string): void {
  for (const name of KEPT_FILES) write(dir, name);
  write(dir, 'claim.md', 'session: old-session\nclaimed: 2025-01-01T00:00:00Z\n');
  write(dir, 'questions.json', '[]\n');
  writeShipped(dir, fid, sha);
  writeHistory(dir);
}

test('AC5 everything else is left alone: other files, a Feature with a run, an open one, and anything behind a link', async (t) => {
  const { folder, sha, openSha } = repo();
  fs.cpSync(path.join(repoRoot, 'skills', 'implement', 'bin'), path.join(folder, '.claude', 'skills', 'implement', 'bin'), { recursive: true });
  const outside = tempDir('worker-outside-');
  writeShipped(featureDir(folder, 'running'), 'running', sha);
  // A build starts only with a task file.
  writeTask(folder, 'running');
  const rig = await startRig({ stub: { hold: true }, projects: { proj: folder } });
  try {
    // Written after the first worker's start, so that only the second one's cleanup sees them.
    await rig.started('proj', 'running');
    writeHistory(featureDir(folder, 'running'));
    age(featureDir(folder, 'running'), 400);

    writeEveryKind(featureDir(folder, 'idle'), 'idle', sha);
    age(featureDir(folder, 'idle'), 400);

    // A terminal session holds this one's claim now.
    writeShipped(featureDir(folder, 'F1'), 'F1', sha);
    writeHistory(featureDir(folder, 'F1'));
    age(featureDir(folder, 'F1'), 400);
    claimFeature(folder, 'terminal-session');

    writeShipped(featureDir(folder, 'open'), 'open', openSha);
    writeHistory(featureDir(folder, 'open'));
    age(featureDir(folder, 'open'), 400);

    writeShipped(featureDir(folder, 'nopr'), 'nopr', sha, false);
    writeHistory(featureDir(folder, 'nopr'));
    age(featureDir(folder, 'nopr'), 400);

    // Links that leave the project: an evidence folder, a step file, a folder inside evidence and a whole Feature.
    const targets = path.join(outside, 'targets');
    write(targets, 'proof/shot.png');
    write(targets, 'steps-target.jsonl');
    write(targets, 'inner/deep.png');
    writeShipped(path.join(targets, 'feature'), 'linked', sha);
    writeHistory(path.join(targets, 'feature'));
    age(targets, 400);

    const linked = featureDir(folder, 'links');
    writeShipped(linked, 'links', sha);
    write(linked, 'side-chat.jsonl');
    if (!link(t, path.join(targets, 'proof'), path.join(linked, 'evidence'), 'junction')) return;
    if (process.platform !== 'win32' && !link(t, path.join(targets, 'steps-target.jsonl'), path.join(linked, 'steps.jsonl'), 'file')) return;
    age(linked, 400);
    const inner = featureDir(folder, 'inner');
    writeShipped(inner, 'inner', sha);
    write(inner, 'evidence/own.png');
    if (!link(t, path.join(targets, 'inner'), path.join(inner, 'evidence', 'elsewhere'), 'junction')) return;
    age(inner, 400);
    writeShipped(featureDir(folder, LAST), LAST, sha);
    writeHistory(featureDir(folder, LAST));
    age(featureDir(folder, LAST), 400);
    if (!link(t, path.join(targets, 'feature'), featureDir(folder, 'linked'), 'junction')) return;
    const outsideBefore = listing(targets);

    const second = await rig.again();
    try {
      const idle = featureDir(folder, 'idle');
      await waitFor(
        () => (HISTORY.every((file) => !fs.existsSync(path.join(idle, file))) ? true : undefined),
        10000,
        'the cleanup runs at start: the idle merged Feature loses its old step, proof and side-chat files',
      );
      await waitFor(
        () => (HISTORY.every((file) => !fs.existsSync(path.join(featureDir(folder, LAST), file))) ? true : undefined),
        10000,
        'the cleanup gets to the last Feature, so it has been through every other one',
      );
      assert.equal(fs.existsSync(path.join(linked, 'side-chat.jsonl')), false, 'the Feature that holds links was cleaned');
      assert.equal(fs.existsSync(path.join(inner, 'evidence', 'own.png')), false, 'so was the one with a link inside its proof');
      assert.deepEqual(listing(idle), KEPT_FILES, 'questions, plans, logs, decisions and every other file stay');
      for (const fid of ['running', 'F1', 'open', 'nopr']) {
        for (const file of HISTORY) assert.ok(fs.existsSync(path.join(featureDir(folder, fid), file)), `${fid} keeps ${file}`);
      }
      assert.deepEqual(listing(targets), outsideBefore, 'nothing reached through a link is touched');
    } finally {
      await second.stop();
    }
  } finally {
    await rig.dispose();
    cleanup(outside);
  }
});
