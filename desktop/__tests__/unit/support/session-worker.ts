// A real program on a free port stands in for the worker under the run screen's tabs: the board, one Feature's detail,
// its saved steps a page at a time, and both event streams, which the test writes and drops. Step records and events
// are written by hand in the shapes of worker/README.md's Interface. And the parts of the tabs the tests look at
// (not a test file).
import { fireEvent, render, screen as page, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from 'vitest';
import { App } from '../../../lib/renderer/App.js';
import { board, card, cardIn, type CardData, needs, one, tidy } from './board-worker.js';
import { detailOf, onRun, runScreen } from './run-worker.js';

export type StepData = Readonly<Record<string, unknown>> & { readonly n: number };

// 10:36:40 UTC; step n finished n seconds after 10:36:39 unless the test says otherwise.
const at = (n: number) => new Date(Date.UTC(2026, 11, 28, 10, 36, 39) + n * 1000).toISOString();

export function step(n: number, more: Readonly<Record<string, unknown>> = {}): StepData {
  const agent = typeof more['agent'] === 'string' ? more['agent'] : 'orchestrator';
  return {
    v: 1, n, ts: at(n), run: 'run-1', agent, agentId: agent === 'orchestrator' ? null : `${agent}-1`, story: 'S1',
    step: 'code', kind: 'tool', tool: 'Bash', input: { command: `echo call-${n}` }, result: 'ok', trimmed: false,
    isError: false, files: [], thinking: null, ms: 10, ...more,
  };
}

export const message = (n: number, text: string, more: Readonly<Record<string, unknown>> = {}): StepData =>
  step(n, { kind: 'message', tool: null, input: null, result: text, ...more });

export const story = (sid: string, title: string, more: Readonly<Record<string, unknown>> = {}) =>
  ({ sid, title, status: 'running', commit: '', started: '', finished: '', ...more });

export const STORIES = [
  story('S1', 'Add the plan table', { status: 'committed', commit: 'abc1234', started: at(0), finished: at(100) }),
  story('S2', 'Meter the usage', { started: at(100) }),
];

export const AGENTS = [
  { agent: 'orchestrator', name: 'Orchestrator', state: 'live', line: 'handed off to story-builder' },
  { agent: 'story-builder', name: 'story-builder', state: 'live', line: 'working · write the code' },
  { agent: 'suite-runner', name: 'suite-runner', state: 'done', line: 'show them red · 4m 20s ago' },
  { agent: 'story-reviewer', name: 'story-reviewer', state: 'todo', line: 'not used yet' },
];

export const RUNNING = card('shop', 'usage', 'Usage billing',
  { lane: 'running', dot: 'live', status: 'Building · Meter', line: 'Building · Meter' });

export interface Setup {
  readonly card?: CardData;
  // Where the card stands on the Board.
  readonly where?: 'running' | 'needsYou';
  readonly detail?: Readonly<Record<string, unknown>>;
  readonly steps?: readonly StepData[];
  // With it, GET .../steps answers 500 with these words.
  readonly stepsError?: string;
  // Runs once, after the first page is read and before it is answered.
  readonly onFirstPage?: (worker: Worker) => void;
}

export interface Worker {
  // Saves a step; `told` also sends it on the Feature's stream.
  readonly save: (record: StepData, told: boolean) => void;
  // `event: run` on the Feature's stream.
  readonly run: (event: Readonly<Record<string, unknown>>) => void;
  // `event: detail` about the Feature, on the worker's own stream, after the detail has become `next`.
  readonly changed: (next?: Readonly<Record<string, unknown>>) => void;
  // Ends every stream of the Feature.
  readonly drop: () => void;
  readonly listening: () => number;
  // The queries GET .../steps was asked with, in order.
  readonly stepsAsked: URLSearchParams[];
  readonly detailAsked: () => number;
  readonly posted: string[];
  readonly close: () => Promise<void>;
}

const CORS = { 'access-control-allow-origin': '*' };
const frame = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

const json = (res: http.ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { ...CORS, 'content-type': 'application/json' }).end(JSON.stringify(body));

function openSse(res: http.ServerResponse, streams: Set<http.ServerResponse>): void {
  res.writeHead(200, { ...CORS, 'content-type': 'text/event-stream' });
  res.write(': ping\n\n');
  streams.add(res);
  res.on('close', () => streams.delete(res));
}

function pageOf(steps: readonly StepData[], query: URLSearchParams) {
  const after = Number(query.get('after') ?? 0);
  const limit = Number(query.get('limit') ?? 200);
  const found = steps.filter((s) => s.n > after).slice(0, limit);
  const last = found[found.length - 1]?.n ?? after;
  return { steps: found, next: steps.some((s) => s.n > last) ? last : null, total: steps.length };
}

async function standIn(setup: Setup, shown: CardData) {
  const data = board({ [setup.where ?? 'running']: [shown] });
  let detail = detailOf(shown, { stories: STORIES, agents: AGENTS, ...setup.detail });
  let steps: readonly StepData[] = setup.steps ?? [];
  let detailAsked = 0;
  let firstPage = setup.onFirstPage;
  const posted: string[] = [];
  const stepsAsked: URLSearchParams[] = [];
  const board_ = new Set<http.ServerResponse>();
  const feature = new Set<http.ServerResponse>();
  const base = `/api/features/${shown.project}/${shown.fid}`;
  const send = (streams: Set<http.ServerResponse>, text: string) => streams.forEach((res) => res.write(text));

  const worker: Omit<Worker, 'close'> = {
    save: (record, told) => {
      steps = [...steps, record];
      if (told) send(feature, frame('step', record));
    },
    run: (event) => send(feature, frame('run', {
      ts: at(9000), project: shown.project, fid: shown.fid, run: 'run-1', agent: 'orchestrator', agentId: null, ...event,
    })),
    changed: (next) => {
      if (next !== undefined) detail = { ...detail, ...next };
      send(board_, frame('detail', { project: shown.project, fid: shown.fid }));
    },
    drop: () => {
      feature.forEach((res) => res.end());
      feature.clear();
    },
    listening: () => feature.size,
    stepsAsked,
    detailAsked: () => detailAsked,
    posted,
  };

  const answerSteps = (res: http.ServerResponse, query: URLSearchParams) => {
    stepsAsked.push(query);
    if (setup.stepsError !== undefined) return void json(res, 500, { error: setup.stepsError });
    const answer = pageOf(steps, query);
    const hook = firstPage;
    firstPage = undefined;
    hook?.({ ...worker, close: async () => undefined });
    json(res, 200, answer);
  };

  const server = http.createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'POST') posted.push(pathname);
    if (pathname === '/api/events') {
      openSse(res, board_);
      return void res.write(frame('board', data));
    }
    if (pathname === `${base}/stream`) return openSse(res, feature);
    if (pathname === `${base}/steps`) return answerSteps(res, searchParams);
    if (pathname === base) {
      detailAsked += 1;
      return void json(res, 200, detail);
    }
    const bodies: Record<string, unknown> = {
      '/api/health': { ok: true, version: '0.1.0' }, '/api/board': data, '/api/activity': { events: [] },
    };
    const body = bodies[pathname];
    json(res, body === undefined ? 404 : 200, body ?? { error: 'no' });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  return { address, data, worker: { ...worker, close } };
}

// The app on the stand-in, on the run screen of its one Feature. `closers` is filled before anything can fail.
export async function openSession(setup: Setup, closers: (() => Promise<void>)[]): Promise<Worker> {
  const shown = setup.card ?? RUNNING;
  const { address, worker } = await standIn(setup, shown);
  closers.push(worker.close);
  window.location.hash = `state=ready&worker=${encodeURIComponent(address)}`;
  render(createElement(App));
  await waitFor(() => expect(page.queryByRole('region', { name: 'Board' })).not.toBeNull(), { timeout: 10_000 });
  if (setup.where === 'needsYou') fireEvent.click(one('.need-name', needs()));
  else fireEvent.click(cardIn('Running', shown.title));
  await onRun(`${shown.project}/${shown.fid}`);
  return worker;
}

export const until = (check: () => void, timeout = 3_000) => waitFor(check, { timeout });

export const words = () => tidy(runScreen().textContent);

export async function tab(name: 'Session' | 'Changes' | 'Plan'): Promise<HTMLElement> {
  await until(() => expect(within(runScreen()).queryByRole('tab', { name }), `the ${name} tab`).not.toBeNull());
  return within(runScreen()).getByRole('tab', { name });
}

export const openTab = async (name: 'Session' | 'Changes' | 'Plan') => fireEvent.click(await tab(name));

// The tool calls on screen: rows that open to their detail (prototype lines 597-604).
export const toolRows = () => Array.from(runScreen().querySelectorAll('details'));

export const rowsWith = (text: string) =>
  toolRows().filter((row) => tidy(row.querySelector('summary')?.textContent).includes(text));

// Where in the screen's text each of these first stands, to check their order.
export function placesOf(...texts: readonly (string | RegExp)[]): number[] {
  const all = words();
  return texts.map((text) => (typeof text === 'string' ? all.indexOf(text) : all.search(text)));
}

export function expectInOrder(...texts: readonly (string | RegExp)[]): void {
  const places = placesOf(...texts);
  expect(places.every((place) => place >= 0), `all of ${texts.join(' | ')} are shown: ${places.join(',')}`).toBe(true);
  expect(places, `the order of ${texts.join(' | ')}`).toEqual([...places].sort((a, b) => a - b));
}
