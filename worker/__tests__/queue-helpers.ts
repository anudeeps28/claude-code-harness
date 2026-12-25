// What the Up next tests share: the board and the queue as the API gives them, projects with an origin or a blocker, the
// stand-ins for the harness scripts and a run that finishes when the test says so (not a test file).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, NO_AUTO_MAINTENANCE, request, tempDir } from './helpers.js';
import { taskFile, writeFeature, writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { featureState } from './sse.js';
import { DONE } from './step-helpers.js';
import type { StubRun } from './stub.js';

export const READY = 'Ready · starts at the next free slot';
export const NOT_QUEUED = 'Approved · not in Up next';
export const NO_PR = 'Finished, no PR · close its task to complete it';
export const STOPPED = 'Stopped before it finished · holds a slot · start it again';

// Far longer than any step takes, so that a slow machine does not decide a test.
const LIMIT_MS = 20000;

// Polls `read` until it returns a value; `seen` says what was last read when it never does.
export async function eventually<T>(read: () => Promise<T | undefined> | T | undefined, what: string, seen: () => string = () => ''): Promise<T> {
  const deadline = Date.now() + LIMIT_MS;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) assert.fail(`${what} (not seen within ${LIMIT_MS} ms) ${seen()}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export interface Card {
  readonly column: string;
  readonly project: string;
  readonly fid: string;
  readonly status: string;
  readonly position?: number | null;
}

interface BoardView {
  readonly cards: readonly Card[];
  readonly slots: unknown;
}

export async function board(port: number): Promise<BoardView> {
  const reply = await request(port, 'GET', '/api/board');
  assert.equal(reply.status, 200, `GET /api/board: ${reply.text}`);
  const json = reply.json as { columns: Record<string, readonly Card[]>; completed: readonly Card[]; slots?: unknown };
  const columns = Object.entries({ ...json.columns, completed: json.completed });
  return { cards: columns.flatMap(([column, cards]) => cards.map((c) => ({ ...c, column }))), slots: json.slots };
}

export async function cardOf(port: number, project: string, fid: string): Promise<Card> {
  const found = (await board(port)).cards.find((c) => c.project === project && c.fid === fid);
  assert.ok(found, `the board has no card for ${project}/${fid}`);
  return found;
}

// Waits until the card's status matches, and returns the card.
export async function cardSaying(port: number, project: string, fid: string, status: string | RegExp): Promise<Card> {
  let last = '';
  return eventually(
    async () => {
      const card = await cardOf(port, project, fid);
      last = card.status;
      return (typeof status === 'string' ? card.status === status : status.test(card.status)) ? card : undefined;
    },
    `${project}/${fid} says ${String(status)}`,
    () => `; it says "${last}"`,
  );
}

export interface QueueItem {
  readonly project: string;
  readonly fid: string;
  readonly position?: number;
  readonly reason?: unknown;
}

export async function queueItems(port: number): Promise<readonly QueueItem[]> {
  const reply = await request(port, 'GET', '/api/queue');
  assert.equal(reply.status, 200, `GET /api/queue: ${reply.text}`);
  return (reply.json as { items: readonly QueueItem[] }).items;
}

export function putQueue(port: number, body: unknown, token?: null) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return request(port, 'PUT', '/api/queue', {
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) },
    body: text,
    ...(token === undefined ? {} : { token }),
  });
}

// `<home>/queue.json` as it is on disk; '' when there is none.
export function queueFile(home: string): string {
  const file = path.join(home, 'queue.json');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

// A change to the queue that changes nothing: the scheduler looks again.
export async function wake(port: number): Promise<void> {
  const items = (await queueItems(port)).map(({ project, fid }) => ({ project, fid }));
  const reply = await putQueue(port, { items });
  assert.equal(reply.status, 200, `PUT /api/queue with the same order: ${reply.text}`);
}

// Puts a Feature in Up next; it must be accepted. Returns the position in the answer.
export async function queue(rig: Rig, project: string, fid: string): Promise<number> {
  const reply = await rig.start(project, fid);
  assert.equal(reply.status, 202, `${project}/${fid} goes into Up next: ${reply.text}`);
  return (reply.json as { position: number }).position;
}

// What is left of Up next once the scheduler has looked at all of it, so that "has not started" is a decision and not a
// round that is still to come. `marker` is an approved Feature that must not be queued yet. It goes in last and is then
// built "in a terminal", so it leaves the list when a round reaches it, and a round takes the entries one after another,
// each start finished before the next entry.
export async function lookedAt(rig: Rig, project: string, folder: string, marker: string): Promise<readonly string[]> {
  await queue(rig, project, marker);
  const log = path.join(folder, 'tasks', 'features', marker, 'progress.log');
  fs.writeFileSync(log, `[harness] ts=2026-12-23T10:00:00Z feature=${marker} event=pr-opened phase=shipping detail="PR #9"\n`);
  const listed = () => (JSON.parse(queueFile(rig.home)) as { items: readonly QueueItem[] }).items.map((item) => item.fid);
  return eventually(() => (listed().includes(marker) ? undefined : listed()), `${marker} leaves Up next`, () => `; listed: ${listed().join(', ')}`);
}

// The program told to build `fid`, if one has been started.
export function runOf(rig: Rig, fid: string): StubRun | undefined {
  return rig.stub.runs().find((r) => rig.stub.stdin(r).includes(`/implement --resume ${fid}"`));
}

export const built = (rig: Rig, fid: string): Promise<StubRun> => eventually(() => runOf(rig, fid), `a build of ${fid} is started`);

// The Features a program has been started for.
export function builtFids(rig: Rig, fids: readonly string[]): readonly string[] {
  return fids.filter((fid) => runOf(rig, fid) !== undefined);
}

// A run that waits for `finish(rig, fid)`, writes `event` to its Feature's progress log as /implement does, and ends
// its turn. With `event` null it ends its turn and writes nothing.
export function finishingScript(event: 'pr-opened' | 'run-finished' | null = 'pr-opened'): readonly unknown[] {
  const line = `[harness] ts=2026-12-23T10:00:00Z feature=$FID event=${event} phase=shipping detail="PR #1"\n`;
  return [{ gate: 'finish-$FID' }, ...(event === null ? [] : [{ append: 'tasks/features/$FID/progress.log', text: line }]), DONE];
}

export const finish = (rig: Rig, fid: string): void => rig.stub.signal(`finish-${fid}`);

export interface Origin {
  readonly folder: string;
  // Adds one commit to origin's main, from another clone; returns it.
  push(name: string): string;
}

// Gives the project a bare `origin` that its main tracks.
export function addOrigin(project: string): Origin {
  const folder = tempDir('worker-origin-');
  const bare = path.join(folder, 'origin.git');
  const other = path.join(folder, 'other');
  const clone = (from: string, to: string, ...flags: string[]) => execFileSync('git', [...NO_AUTO_MAINTENANCE, 'clone', '-q', ...flags, from, to]);
  clone(project, bare, '--bare');
  git(project, ['remote', 'add', 'origin', bare]);
  git(project, ['fetch', '-q', 'origin']);
  git(project, ['branch', '-q', '--set-upstream-to=origin/main', 'main']);
  clone(bare, other);
  return {
    folder,
    push: (name) => {
      fs.writeFileSync(path.join(other, name), `${name}\n`);
      // -f: a test may push a file that the project ignores.
      git(other, ['add', '-f', name]);
      git(other, ['commit', '-q', '-m', name]);
      git(other, ['push', '-q', 'origin', 'HEAD:main']);
      return git(other, ['rev-parse', 'HEAD']);
    },
  };
}

// An approved Feature `fid` whose task file names `blockers`.
export function blockedFeature(folder: string, fid: string, blockers: readonly string[]): void {
  writeFeature(folder, fid);
  const text = fs.readFileSync(taskFile(folder, fid), 'utf8').replace('blocked_by: []', `blocked_by: [${blockers.join(', ')}]`);
  fs.writeFileSync(taskFile(folder, fid), text);
}

// The story's save on the Feature's branch: a real commit that is not on main, and no checkout changes.
function storyCommit(folder: string, fid: string, sid: string): string {
  if (!fs.existsSync(path.join(folder, '.git'))) return 'abc1234';
  const sha = git(folder, ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', `Work\n\nStory: #${sid}`]);
  git(folder, ['branch', '-f', `feature/${fid}-live`, sha]);
  return sha;
}

// A built Feature that others wait for. With `pr` its PR was opened; its branch is feature/<fid>-live and holds the
// save of its one story, S-<fid>.
export function blockerFeature(folder: string, fid: string, title: string, pr: boolean): void {
  const dir = path.join(folder, 'tasks', 'features', fid);
  fs.mkdirSync(dir, { recursive: true });
  const sid = `S-${fid}`;
  const story = `story ${sid}: status=committed title=First story blockers= commit=${storyCommit(folder, fid, sid)} attempts=1`;
  fs.writeFileSync(path.join(dir, 'feature-state.md'), featureState([story]).replace(/F1/g, fid).replace('title: Live feature', `title: ${title}`));
  const line = (event: string) => `[harness] ts=2026-12-10T10:00:00Z feature=${fid} event=${event} phase=shipping detail="PR #7"\n`;
  fs.writeFileSync(path.join(dir, 'progress.log'), line('run-started') + (pr ? line('pr-opened') : ''));
  writeTask(folder, fid, title);
}

function script(file: string, lines: readonly string[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ['#!/bin/bash', ...lines, ''].join('\n'), { mode: 0o755 });
}

const linesOf = (file: string): readonly string[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

function tipOf(project: string, branch: string): string {
  if (!fs.existsSync(path.join(project, '.git')) || git(project, ['branch', '--list', branch]) === '') return 'abc1234';
  return git(project, ['rev-parse', `refs/heads/${branch}`]);
}

// The project's installed get-merged-pr.sh, standing in for the code platform: no PR is merged until the test says so.
export function lookupStandIn(project: string) {
  const dir = path.join(project, '.claude', 'code-platform', 'active');
  const marker = (name: string): string => path.join(dir, name);
  const mergedMarker = (branch: string): string => marker(`merged-${branch.split('/').join('_')}`);
  script(marker('get-merged-pr.sh'), [
    'here="$(dirname "$0")"',
    'echo "$1" >> "$here/calls.log"',
    'if [ -f "$here/fail" ]; then echo \'{"error": "the lookup failed"}\' >&2; exit 1; fi',
    'if [ -f "$here/slow" ]; then sleep 1; fi',
    'name="$(echo "$1" | tr / _)"',
    'pr=\'[{"number":7,"headSha":"%s","mergedAt":"2026-12-10T10:00:00Z"}]\\n\'',
    'if [ -f "$here/merged-$name" ]; then printf "$pr" "$(cat "$here/merged-$name")"; else echo \'[]\'; fi',
  ]);
  return {
    calls: (): readonly string[] => linesOf(marker('calls.log')),
    fail: (on: boolean): void => (on ? fs.writeFileSync(marker('fail'), '') : fs.rmSync(marker('fail'), { force: true })),
    // Every answer takes a second.
    slow: (): void => fs.writeFileSync(marker('slow'), ''),
    // `headSha` is the PR's last commit; without it the branch's own, when the project has that branch.
    merged: (branch: string, headSha = tipOf(project, branch)): void => fs.writeFileSync(mergedMarker(branch), headSha),
  };
}

// What a squash merge on GitHub leaves on main: one commit more, with the PR's number in its subject. The number is that
// of lookupStandIn's PR. No checkout changes.
export function squashOnMain(project: string): void {
  git(project, ['update-ref', 'refs/heads/main', git(project, ['commit-tree', 'main^{tree}', '-p', 'main', '-m', 'Work (#7)'])]);
}

// The project's installed get-blockers.sh: it records that it was called.
export function blockersStandIn(project: string) {
  const file = path.join(project, '.claude', 'trackers', 'active', 'get-blockers.sh');
  script(file, ['echo "$1" >> "$(dirname "$0")/blockers-calls.log"', "echo '[]'"]);
  return { file, calls: (): readonly string[] => linesOf(path.join(path.dirname(file), 'blockers-calls.log')) };
}
