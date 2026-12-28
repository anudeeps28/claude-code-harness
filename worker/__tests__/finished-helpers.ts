// What the "Is it finished?" tests share: merged Features, the ones that wait for them, the card's question and the two
// buttons' routes (not a test file).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { request } from './helpers.js';
import type { Reply } from './helpers.js';
import { branchOf, feature, mergeCommit, save, shownCard, stateFile } from './proof-helpers.js';
import { blockedFeature, eventually } from './queue-helpers.js';
import { taskFile, writeTask } from './run-helpers.js';

export const DAY_MS = 24 * 60 * 60 * 1000;

export interface AskCard {
  readonly column: string;
  readonly lane: string;
  readonly status: string;
  readonly line: string;
  readonly started?: unknown;
  readonly control?: unknown;
  readonly need: {
    readonly kind: string;
    readonly text: string;
    readonly body: string;
    readonly answers: ReadonlyArray<{ readonly id: string; readonly label: string }>;
    readonly ids: readonly string[];
  } | null;
}

export const askCard = async (port: number, fid: string, project = 'proj'): Promise<AskCard> =>
  (await shownCard(port, project, fid)) as unknown as AskCard;

// The card once `wanted` holds for it.
export async function cardWhen(port: number, fid: string, what: string, wanted: (card: AskCard) => boolean, project = 'proj'): Promise<AskCard> {
  let last = '';
  return eventually(
    async () => {
      const card = await askCard(port, fid, project);
      last = JSON.stringify({ column: card.column, lane: card.lane, status: card.status, line: card.line, need: card.need });
      return wanted(card) ? card : undefined;
    },
    what,
    () => `; the card is ${last}`,
  );
}

// The card once it asks "Is it finished?".
export const asking = (port: number, fid: string, project = 'proj'): Promise<AskCard> =>
  cardWhen(port, fid, `${fid} asks if it is finished`, (card) => card.need?.kind === 'finished', project);

export const words = (card: AskCard): string => `${card.need?.text ?? ''}\n${card.need?.body ?? ''}`;

export const answerIds = (card: AskCard): readonly string[] => (card.need?.answers ?? []).map((a) => a.id);

export function press(port: number, fid: string, route: 'finished' | 'more', need: string, project = 'proj'): Promise<Reply> {
  return request(port, 'POST', `/api/features/${project}/${fid}/${route}?need=${encodeURIComponent(need)}`);
}

// The person's answer to the question that is on the card now.
export async function answer(port: number, fid: string, route: 'finished' | 'more', project = 'proj'): Promise<void> {
  const card = await asking(port, fid, project);
  const reply = await press(port, fid, route, card.need?.ids[0] ?? '', project);
  assert.equal(reply.status, 202, `${route} on ${fid} is accepted: ${reply.text}`);
}

export const sayYes = (port: number, fid: string, project = 'proj'): Promise<void> => answer(port, fid, 'finished', project);

// The Feature's title, in its state file and in its task file.
export function named(project: string, fid: string, title: string): void {
  const state = stateFile(project, fid);
  fs.writeFileSync(state, fs.readFileSync(state, 'utf8').replace(/^title: .*$/m, `title: ${title}`));
  const task = taskFile(project, fid);
  fs.writeFileSync(task, fs.readFileSync(task, 'utf8').replace(/^title: .*$/m, `title: ${title}`));
}

// A Feature with each of its stories saved on its branch and merged into main.
export function mergedFeature(project: string, fid: string, title: string, stories: readonly string[], when = Date.now() - 60_000): void {
  writeTask(project, fid, title);
  feature(project, fid, { stories });
  named(project, fid, title);
  const saves = stories.map((sid) => save(project, branchOf(fid), sid, when));
  mergeCommit(project, saves[saves.length - 1] as string, when);
}

// An approved Feature that has not started and waits for `blockers`.
export function waiter(project: string, fid: string, title: string, blockers: readonly string[]): void {
  blockedFeature(project, fid, blockers);
  named(project, fid, title);
}

export function closeTask(project: string, fid: string): void {
  const task = taskFile(project, fid);
  const text = fs.readFileSync(task, 'utf8');
  assert.ok(text.includes('state: open'), `the task of ${fid} is open`);
  fs.writeFileSync(task, text.replace('state: open', 'state: closed'));
}

// A terminal session's heartbeat, last written `minutes` ago.
export function heartbeat(project: string, fid: string, minutes: number): void {
  const file = path.join(path.dirname(stateFile(project, fid)), 'heartbeat');
  fs.writeFileSync(file, '');
  const at = new Date(Date.now() - minutes * 60_000);
  fs.utimesSync(file, at, at);
}
