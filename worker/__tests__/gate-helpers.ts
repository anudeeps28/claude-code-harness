// What the plan gate tests share: Features at their gate, the scripts of a planning run, the gate routes and what the
// worker shows of them (story 6j2VjG4g28qV4rH2; not a test file). Questions, gate-shown and approval are written by the
// harness's own questions.js and feature-state.js, never by hand.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { postJson, request } from './helpers.js';
import type { Reply } from './helpers.js';
import { featureState, messageOf, textOf } from './control-helpers.js';
import { board, eventually, queueItems } from './queue-helpers.js';
import { writeTask } from './run-helpers.js';
import type { Rig } from './run-helpers.js';
import { isAlive } from './stub.js';
import type { Stub, StubConfig, StubRun } from './stub.js';
import { INIT, sessionState, turnEndingWith } from './turn-helpers.js';

export const WRITING = /^Writing its plan · plan gate next/;
export const WAITS_FOR_SLOT = 'Plan waits for a free slot';
export const PLAN_GATE = 'Plan gate';

const option = (id: string, recommended: boolean) => ({
  id, label: `Label ${id}`, means: `means ${id}`, pros: [`pro of ${id}`], cons: [`con of ${id}`], pickIf: `pick ${id} if`, skipIf: `skip ${id} if`,
  ...(recommended ? { recommended: true } : {}),
});

export const question = (id: string, text: string, kind?: string) => ({
  id, text, ...(kind === undefined ? {} : { kind }), options: [option('a', true), option('b', false)],
});

export const Q1 = question('q1', 'Which table name?');
export const Q2 = question('q2', 'Which page name?');

const STORIES = JSON.stringify([{ id: 'S1', title: 'First story', state: 'OPEN', blockers: [] }]);

const SHOW_GATE = [{ gate: 'show-$FID' }, { state: ['set', '--feature', '$FID', 'gate-shown=yes'] }];
// A program that has claimed the Feature and is in its turn.
export const BUSY = [{ claim: true }, { emit: sessionState('running') }, { emit: INIT }];

// How the program goes on once it has shown the gate: its turn ends, or it stays in that turn.
export type After = 'turn' | 'open';
const afterGate = (after: After): readonly unknown[] => (after === 'turn' ? turnEndingWith('The plan gate is shown.') : [{ gate: 'never' }]);

// A first planning run: claims the Feature, writes its state, plan and questions, then waits for `show-<fid>` before it
// shows the gate.
export const planScript = (after: After = 'turn', questions: readonly unknown[] = [Q1, Q2]): readonly unknown[] => [
  ...BUSY,
  { write: 'tasks/features/$FID/stories.json', text: STORIES },
  { state: ['init', '--feature', '$FID', '--title', 'Planned feature', '--stories', 'tasks/features/$FID/stories.json'] },
  { write: 'tasks/features/$FID/plan.md', text: '# Plan\n\n## Story #S1\n\nBuild the first thing.\n' },
  { questions },
  ...SHOW_GATE,
  ...afterGate(after),
];

// A planning run of a Feature whose planning has begun: it shows the gate again.
export const replanScript = (after: After = 'turn'): readonly unknown[] => [...BUSY, ...SHOW_GATE, ...afterGate(after)];

// What the next program does: it reads stub.json as it starts.
export function nextRuns(stub: Stub, config: StubConfig): void {
  const file = path.join(stub.dir, 'stub.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(config));
  fs.renameSync(`${file}.tmp`, file);
}

// A Feature as /implement leaves it at its plan gate: state from init, gate shown, a plan, questions and a task file.
export function atGate(project: string, fid: string, questions: readonly unknown[] = [Q1, Q2]): void {
  const dir = path.join(project, 'tasks', 'features', fid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'stories.json'), STORIES);
  featureState(project, ['init', '--feature', fid, '--title', 'Gated feature', '--stories', path.join(dir, 'stories.json')]);
  featureState(project, ['set', '--feature', fid, 'gate-shown=yes']);
  fs.writeFileSync(path.join(dir, 'plan.md'), '# Plan\n\n## Story #S1\n\nBuild the first thing.\n');
  for (const entry of questions) addQuestion(project, fid, entry);
  writeTask(project, fid);
}

export function addQuestion(project: string, fid: string, entry: unknown): void {
  const script = path.join(project, '.claude', 'skills', 'implement', 'bin', 'questions.js');
  execFileSync(process.execPath, [script, 'add', '-', '--feature', fid, '--root', project], { input: JSON.stringify(entry), stdio: ['pipe', 'pipe', 'pipe'] });
}

export const stateOf = (project: string, fid: string): string => textOf(project, fid, 'feature-state.md');

export function answersOf(project: string, fid: string): Readonly<Record<string, unknown>> {
  const list = JSON.parse(textOf(project, fid, 'questions.json') || '[]') as { id: string; answer: unknown }[];
  return Object.fromEntries(list.map((q) => [q.id, q.answer]));
}

type GateAction = 'plan' | 'revise' | 'approve';

export const route = (fid: string, action: string, project = 'proj'): string => `/api/features/${project}/${fid}/${action}`;

export const post = (port: number, fid: string, action: GateAction): Promise<Reply> => request(port, 'POST', route(fid, action));

// The route takes it: 202 with a number in Up next.
export async function taken(port: number, fid: string, action: GateAction): Promise<number> {
  const reply = await post(port, fid, action);
  assert.equal(reply.status, 202, `${action} ${fid} is accepted: ${reply.text}`);
  const position = (reply.json as { position?: unknown }).position;
  assert.ok(Number.isInteger(position) && (position as number) >= 1, `${action} ${fid} gives the position in Up next: ${reply.text}`);
  return position as number;
}

export const errorOf = (reply: Reply): string => String((reply.json as { error?: unknown } | null)?.error ?? '');

export async function conflict(port: number, fid: string, action: GateAction, why: RegExp = /\S/): Promise<void> {
  const reply = await post(port, fid, action);
  assert.equal(reply.status, 409, `${action} ${fid} is refused: ${reply.text}`);
  assert.match(errorOf(reply), why, `${action} ${fid} says why`);
}

export const sendAnswer = (port: number, fid: string, body: unknown): Promise<Reply> => postJson(port, route(fid, 'answers'), body);

export interface Gate {
  readonly shown: boolean;
  readonly approved: boolean;
  readonly unanswered: readonly string[];
  readonly needsRevision: boolean;
  readonly canApprove: boolean;
}

export const gate = (shown: boolean, approved: boolean, unanswered: readonly string[], needsRevision: boolean, canApprove: boolean): Gate =>
  ({ shown, approved, unanswered, needsRevision, canApprove });

// Saves one answer: 200 with the new gate.
export async function answered(port: number, fid: string, body: { readonly question: string; readonly option?: string; readonly custom?: string }): Promise<Gate> {
  const reply = await sendAnswer(port, fid, body);
  assert.equal(reply.status, 200, `the answer to ${body.question} is saved: ${reply.text}`);
  return reply.json as Gate;
}

interface Listed {
  readonly id: string;
  readonly kind: unknown;
  readonly text: string;
  readonly options: readonly { readonly id: string }[];
  readonly answer: unknown;
}

export async function detailOf(port: number, fid: string): Promise<{ readonly gate: Gate; readonly questions: readonly Listed[] }> {
  const reply = await request(port, 'GET', `/api/features/proj/${fid}`);
  assert.equal(reply.status, 200, `the detail of ${fid}: ${reply.text}`);
  const body = reply.json as { gate?: Gate; questions?: readonly Listed[] };
  assert.ok(body.gate && body.questions, `the detail has gate and questions: ${Object.keys(body).join(', ')}`);
  return { gate: body.gate, questions: body.questions };
}

export const slotsOf = async (port: number): Promise<unknown> => (await board(port)).slots;

export async function slotsBecome(port: number, inUse: number, total: number): Promise<void> {
  let last = '';
  await eventually(
    async () => {
      const now = (await slotsOf(port)) as { inUse: number; total: number };
      last = JSON.stringify(now);
      return now.inUse === inUse && now.total === total ? true : undefined;
    },
    `${inUse} of ${total} slots are in use`,
    () => `; the board has ${last}`,
  );
}

// Up next as [fid, kind, position].
export async function upNext(port: number): Promise<readonly unknown[]> {
  return (await queueItems(port)).map((i) => [i.fid, (i as { kind?: unknown }).kind, i.position]);
}

// The program that was sent exactly `message` and is not one of `before`.
export async function told(rig: Pick<Rig, 'stub'>, message: string, before: readonly number[] = []): Promise<StubRun> {
  return eventually(
    () => rig.stub.runs().find((r) => !before.includes(r.pid) && rig.stub.stdin(r.pid).includes('\n') && messageOf(rig as Rig, r) === message),
    `a program is told "${message}"`,
    () => `; told so far: ${rig.stub.runs().map((r) => rig.stub.stdin(r.pid).split('\n')[0]).join(' | ')}`,
  );
}

export const programsOn = (rig: Pick<Rig, 'stub'>): number => rig.stub.runs().filter((r) => isAlive(r.pid)).length;
