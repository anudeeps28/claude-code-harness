// What the merge-proof tests share: real repositories with a commit for each story, Feature folders that say nothing is
// done, a stand-in for get-branch-prs.sh, and a worker in this process with its waits made short (not a test file).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { startServer } from '../lib/server.js';
import { cleanup, defaultStub, makeFolder, NO_AUTO_MAINTENANCE, request, tempDir, tempHome, useToken } from './helpers.js';
import { writeProjectsFile } from './sse.js';

export const MINUTE = 60 * 1000;
export const DAY = 24 * 60 * MINUTE;

// So that no script installed for the person who runs the tests is ever found. For workers and boards in this process.
export function isolateHome(): string {
  const home = tempDir('worker-user-');
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  return home;
}

export function gitAt(folder: string, args: readonly string[], when: number = Date.now()): string {
  const date = new Date(when).toISOString();
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...NO_AUTO_MAINTENANCE];
  return execFileSync('git', ['-C', folder, ...identity, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

// A repo on main with one base commit; tasks/ and .claude/ are ignored.
export function repo(name = 'proj'): string {
  const folder = makeFolder(tempDir('worker-proof-'), name);
  gitAt(folder, ['init', '-q', '-b', 'main'], Date.now() - 30 * DAY);
  fs.writeFileSync(path.join(folder, '.gitignore'), 'tasks/\n.claude/\n');
  gitAt(folder, ['add', '.gitignore'], Date.now() - 30 * DAY);
  gitAt(folder, ['commit', '-q', '-m', 'base'], Date.now() - 30 * DAY);
  return folder;
}

export const branchOf = (fid: string): string => `feature/${fid}-work`;

let files = 0;

// One commit on `branch` (made from main when it is new), with the story's line unless `sid` is null. Leaves main
// checked out.
export function save(folder: string, branch: string, sid: string | null, when: number = Date.now() - 10 * DAY): string {
  const known = gitAt(folder, ['branch', '--list', branch]) !== '';
  gitAt(folder, known ? ['checkout', '-q', branch] : ['checkout', '-q', '-b', branch, 'main']);
  files += 1;
  const name = `work-${files}.txt`;
  fs.writeFileSync(path.join(folder, name), `${name}\n`);
  gitAt(folder, ['add', name], when);
  gitAt(folder, ['commit', '-q', '-m', sid === null ? 'A fix' : `Work\n\nStory: #${sid}`], when);
  const sha = gitAt(folder, ['rev-parse', 'HEAD']);
  gitAt(folder, ['checkout', '-q', 'main']);
  return sha;
}

// A folder of its own for `branch`, beside the project, as `git worktree add` makes it; a new branch starts at main.
export function worktree(folder: string, branch: string): string {
  files += 1;
  const at = path.join(path.dirname(folder), `folder-${files}`);
  const known = gitAt(folder, ['branch', '--list', branch]) !== '';
  gitAt(folder, ['worktree', 'add', '-q', ...(known ? [at, branch] : ['-b', branch, at, 'main'])]);
  return at;
}

// One commit in a branch's own folder, with the story's line unless `sid` is null.
export function saveIn(work: string, sid: string | null, when: number = Date.now() - MINUTE): string {
  files += 1;
  const name = `work-${files}.txt`;
  fs.writeFileSync(path.join(work, name), `${name}\n`);
  gitAt(work, ['add', name], when);
  gitAt(work, ['commit', '-q', '-m', sid === null ? 'A fix' : `Work\n\nStory: #${sid}`], when);
  return gitAt(work, ['rev-parse', 'HEAD']);
}

export const mergeCommit = (folder: string, what: string, when: number = Date.now() - MINUTE): void => {
  gitAt(folder, ['merge', '-q', '--no-ff', '-m', 'merge', what], when);
};

// As a squash merge on the code platform: main gets the work in one new commit, none of the branch's own.
export function squash(folder: string, what: string, message = 'Squashed work', when: number = Date.now() - MINUTE): void {
  gitAt(folder, ['merge', '-q', '--squash', what]);
  gitAt(folder, ['commit', '-q', '--allow-empty', '-m', message], when);
}

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

export interface FeatureSpec {
  // The stories of both plan.md and feature-state.md; each is pending and names no commit unless it is given here.
  readonly stories: readonly string[];
  // Only in plan.md, or only in feature-state.md.
  readonly planOnly?: readonly string[];
  readonly stateOnly?: readonly string[];
  readonly skipped?: readonly string[];
  // Stories the file says are committed, as this commit.
  readonly commits?: Readonly<Record<string, string>>;
  // What the file says of a story in place of "pending", such as 'stuck' or 'running step=tests'.
  readonly says?: Readonly<Record<string, string>>;
  // The `feature-worktree:` line.
  readonly folder?: string;
  readonly log?: readonly string[];
}

export const stateFile = (folder: string, fid: string): string => path.join(folder, 'tasks', 'features', fid, 'feature-state.md');

// An approved Feature whose log has no word of a PR or a finish unless `log` gives it.
export function feature(folder: string, fid: string, spec: FeatureSpec): void {
  const dir = path.dirname(stateFile(folder, fid));
  const line = (sid: string): string => {
    const commit = spec.commits?.[sid];
    const status = spec.says?.[sid] ?? (spec.skipped?.includes(sid) === true ? 'skipped' : commit === undefined ? 'pending' : 'committed');
    return `story ${sid}: status=${status} title=Story ${sid} blockers=${commit === undefined ? '' : ` commit=${commit}`} attempts=0`;
  };
  write(stateFile(folder, fid), [
    `# Feature state - ${fid}`, '', `feature: ${fid}`, `title: Feature ${fid}`, 'plan-approved: yes', 'base: main',
    `feature-branch: ${branchOf(fid)}`,
    ...(spec.folder === undefined ? [] : [`feature-worktree: ${spec.folder}`]), 'phase: coding', 'updated: 2026-12-10T10:00:00Z', 'gate-shown: yes', '', '## Stories', '',
    ...[...spec.stories, ...(spec.stateOnly ?? [])].map(line), '',
  ].join('\n'));
  const planned = [...spec.stories, ...(spec.planOnly ?? [])];
  write(path.join(dir, 'plan.md'), ['# Plan', '', ...planned.flatMap((sid) => [`## Story #${sid} — Story ${sid}`, '', 'Text.', ''])].join('\n'));
  const events = ['event=phase phase=coding detail="sample"', ...(spec.log ?? [])];
  write(path.join(dir, 'progress.log'), events.map((e) => `[harness] ts=2026-12-10T10:00:00Z feature=${fid} ${e}\n`).join(''));
}

// A line written just now, so that the Feature does not read as quiet.
export function stirs(folder: string, fid: string): void {
  const log = path.join(path.dirname(stateFile(folder, fid)), 'progress.log');
  fs.appendFileSync(log, `[harness] ts=${new Date().toISOString()} feature=${fid} event=phase phase=coding detail="sample"\n`);
}

export const prOpened = (number: number): string => `event=pr-opened phase=shipping detail="PR #${number}"`;

export interface Pr {
  readonly number: number;
  readonly state: 'open' | 'merged' | 'closed';
  readonly headSha: string;
  readonly base: string;
  readonly createdAt: string;
  readonly mergedAt: string | null;
}

export function pr(number: number, state: Pr['state'], headSha: string, more: { readonly base?: string; readonly mergedAt?: number } = {}): Pr {
  const at = more.mergedAt ?? Date.now() - MINUTE;
  return {
    number, state, headSha, base: more.base ?? 'main', createdAt: new Date(at - DAY).toISOString(),
    mergedAt: state === 'merged' ? new Date(at).toISOString() : null,
  };
}

const linesOf = (file: string): readonly string[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

// The project's installed get-branch-prs.sh, standing in for the code platform: a branch has the PRs the test gives it.
export function branchPrs(project: string) {
  const dir = path.join(project, '.claude', 'code-platform', 'active');
  const at = (name: string): string => path.join(dir, name);
  const listFile = (branch: string): string => at(`prs-${branch.split('/').join('_')}.json`);
  const flag = (name: string, text: string | null): void => (text === null ? fs.rmSync(at(name), { force: true }) : fs.writeFileSync(at(name), text));
  write(at('get-branch-prs.sh'), [
    '#!/bin/bash',
    'here="$(dirname "$0")"',
    'echo "$1" >> "$here/calls.log"',
    'mkdir -p "$here/on"',
    ': > "$here/on/$$"',
    'ls "$here/on" | wc -l >> "$here/counts.log"',
    'if [ -f "$here/slow" ]; then sleep "$(cat "$here/slow")"; fi',
    // Held until released, a minute at most, so that a test that fails leaves nothing behind for good.
    'i=0; while [ -f "$here/hold" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i+1)); done',
    'rm -f "$here/on/$$"',
    'if [ -f "$here/fail" ]; then echo \'{"error": "the lookup failed"}\' >&2; exit 1; fi',
    'name="$(echo "$1" | tr / _)"',
    'if [ -f "$here/prs-$name.json" ]; then cat "$here/prs-$name.json"; else echo \'[]\'; fi',
    '',
  ].join('\n'));
  return {
    set: (branch: string, list: readonly unknown[]): void => fs.writeFileSync(listFile(branch), `${JSON.stringify(list)}\n`),
    listed: (branch: string): readonly Pr[] => JSON.parse(fs.readFileSync(listFile(branch), 'utf8')) as Pr[],
    fail: (on: boolean): void => flag('fail', on ? '' : null),
    // As code-platform/none answers: the words are its own.
    none: (): void => write(at('get-branch-prs.sh'), [
      '#!/bin/bash',
      `echo '{"error": "No code platform configured — PR features need GitHub or Azure Repos. Re-run the installer."}' >&2`,
      'exit 1',
      '',
    ].join('\n')),
    slow: (seconds: number): void => flag('slow', String(seconds)),
    // Keeps every lookup from answering while it is on.
    hold: (on: boolean): void => flag('hold', on ? '' : null),
    // How many lookups have not ended yet; a folder cannot be deleted under one of them on Windows.
    running: (): number => (fs.existsSync(at('on')) ? fs.readdirSync(at('on')).length : 0),
    calls: (): readonly string[] => linesOf(at('calls.log')),
    // How many were on at once, for each call.
    counts: (): readonly number[] => linesOf(at('counts.log')).map(Number),
  };
}

export interface ShownCard {
  readonly column: string;
  readonly project: string;
  readonly fid: string;
  readonly status: string;
  readonly line: string;
  readonly lane: string;
  readonly stories: ReadonlyArray<{ readonly sid: string; readonly bar: string }>;
  readonly need: { readonly kind: string; readonly text: string } | null;
}

export interface ShownBoard {
  readonly cards: readonly ShownCard[];
  readonly slots: { readonly inUse: number };
  readonly warnings: readonly string[];
}

export async function shownBoard(port: number): Promise<ShownBoard> {
  const reply = await request(port, 'GET', '/api/board');
  assert.equal(reply.status, 200, `GET /api/board: ${reply.text}`);
  const json = reply.json as { columns: Record<string, ShownCard[]>; completed: ShownCard[]; slots: { inUse: number }; warnings: string[] };
  const columns = Object.entries({ ...json.columns, completed: json.completed });
  return { cards: columns.flatMap(([column, cards]) => cards.map((c) => ({ ...c, column }))), slots: json.slots, warnings: json.warnings };
}

export async function shownCard(port: number, project: string, fid: string): Promise<ShownCard> {
  const found = (await shownBoard(port)).cards.find((c) => c.project === project && c.fid === fid);
  assert.ok(found, `the board has no card for ${project}/${fid}`);
  return found;
}

const LIMIT_MS = 10000;

// Reads until the value is `expected`; the last one is then asserted, so that a failure shows the difference.
export async function settles<T>(read: () => Promise<T> | T, expected: T, what: string): Promise<void> {
  const deadline = Date.now() + LIMIT_MS;
  let last = await read();
  while (!isDeepStrictEqual(last, expected) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    last = await read();
  }
  assert.deepStrictEqual(last, expected, what);
}

export const columnsOf = async (port: number): Promise<Record<string, string>> =>
  Object.fromEntries((await shownBoard(port)).cards.map((c) => [`${c.project}/${c.fid}`, c.column]));

export interface LocalWorker {
  readonly port: number;
  readonly home: string;
  // Stops the worker and leaves the folders, for another worker on the same home.
  close(): Promise<void>;
  dispose(): Promise<void>;
}

// A worker in this process, the only way to shorten how long an answer is kept. `folders`: project id -> folder.
export async function localWorker(folders: Readonly<Record<string, string>>, keptMs?: number): Promise<LocalWorker> {
  const home = tempHome();
  writeProjectsFile(home, Object.entries(folders).map(([id, folder]) => ({ id, path: folder })));
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ claudePath: defaultStub().path }));
  const server = await startServer({ home, port: 0, ...(keptMs === undefined ? {} : { timings: { mergeKeptMs: keptMs } }) });
  useToken(server.port, home);
  let closed: Promise<void> | undefined;
  const close = (): Promise<void> => (closed ??= server.close());
  return {
    port: server.port,
    home,
    close,
    dispose: async () => {
      await close();
      cleanup(path.dirname(home), ...Object.values(folders).map((f) => path.dirname(f)));
    },
  };
}
