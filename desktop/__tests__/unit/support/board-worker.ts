// A real program on a free port stands in for the worker, with a board written by hand in the shape of
// worker/README.md's Interface. And the parts of the window the board tests look at.
import { render, screen as page, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect } from 'vitest';
import { App } from '../../../lib/renderer/App.js';

export interface CardData { readonly project: string; readonly fid: string; readonly title: string; readonly [key: string]: unknown }

export function card(project: string, fid: string, title: string, more: Readonly<Record<string, unknown>> = {}): CardData {
  return {
    project, fid, title, status: 'Ready', dot: 'hollow', stories: [], readOnly: false, readOnlyReason: null,
    stale: false, line: 'Ready · starts at the next free slot', lane: 'upNext', waitsOn: null, need: null, ...more,
  };
}

export const counts = (needsYou: number, upNext: number, running: number, inPr: number, merged: number, parked = 0) =>
  ({ needsYou, upNext, running, inPr, merged, parked });

export const project = (id: string, dot: string, open: number, byLane: ReturnType<typeof counts>) =>
  ({ id, path: `/tmp/sample/${id}`, dot, open, counts: byLane });

export interface BoardData {
  readonly projects?: readonly ReturnType<typeof project>[];
  readonly all?: { readonly dot: string; readonly open: number; readonly counts: ReturnType<typeof counts> };
  readonly slots?: { readonly inUse: number; readonly total: number };
  readonly needsYou?: readonly CardData[];
  readonly upNext?: readonly CardData[];
  readonly running?: readonly CardData[];
  readonly inPr?: readonly CardData[];
  readonly merged?: readonly CardData[];
  readonly parked?: readonly CardData[];
  // The worker's count of parked Features, when a test gives one that is not the length of the list.
  readonly parkedCount?: number;
  readonly completed?: readonly CardData[];
}

export function board(data: BoardData = {}) {
  const columns = {
    needsYou: data.needsYou ?? [], upNext: data.upNext ?? [], running: data.running ?? [], inPr: data.inPr ?? [],
    merged: data.merged ?? [], parked: data.parked ?? [],
  };
  return {
    projects: data.projects ?? [],
    all: data.all ?? { dot: 'done', open: 0, counts: counts(0, 0, 0, 0, 0) },
    slots: data.slots ?? { inUse: 0, total: 5 },
    columns,
    completed: data.completed ?? [],
    counts: counts(columns.needsYou.length, columns.upNext.length, columns.running.length, columns.inPr.length, columns.merged.length,
      data.parkedCount ?? columns.parked.length),
    warnings: [],
  };
}

export interface EventData {
  readonly ts: string;
  readonly project: string;
  readonly fid: string;
  readonly kind: string;
  readonly text: string;
}

// The events /api/activity answers with, for all projects (null) or for the one asked for.
// A promise holds the answer back until it settles; undefined answers 404.
export type Activity = (project: string | null) => readonly EventData[] | Promise<readonly EventData[]> | undefined;

const NO_EVENTS: Activity = () => [];

async function activityBody(activity: Activity, project: string | null) {
  const events = await activity(project);
  return events === undefined ? undefined : { events };
}

// What the worker answers a press with: each POST is listed, and accepted unless `refusal` gives the words.
export interface Presses { readonly posted: string[]; readonly refusal?: string }

// `data` answers /api/board; with `later` it answers only the first time, and `later` every time after.
export async function boardWorker(data: unknown, later: unknown = data, activity: Activity = NO_EVENTS, presses?: Presses) {
  let asked = 0;
  const cors = { 'access-control-allow-origin': '*' };
  const server = http.createServer(async (req, res) => {
    const { pathname: path, searchParams } = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (path === '/api/events') {
      res.writeHead(200, { ...cors, 'content-type': 'text/event-stream' });
      res.write(`event: board\ndata: ${JSON.stringify(data)}\n\n`);
      return;
    }
    if (presses !== undefined && req.method === 'POST') {
      presses.posted.push(path);
      res.writeHead(presses.refusal === undefined ? 202 : 409, { ...cors, 'content-type': 'application/json' })
        .end(JSON.stringify(presses.refusal === undefined ? {} : { error: presses.refusal }));
      return;
    }
    const body = path === '/api/health' ? { ok: true, version: '0.1.0' }
      : path === '/api/board' ? (asked++ === 0 ? data : later)
        : path === '/api/activity' ? await activityBody(activity, searchParams.get('project')) : undefined;
    res.writeHead(body === undefined ? 404 : 200, { ...cors, 'content-type': 'application/json' })
      .end(JSON.stringify(body ?? { error: 'unknown' }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  return { address, ready: `state=ready&worker=${encodeURIComponent(address)}`, close };
}

export const tidy = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

export function one(selector: string, within: ParentNode = document): HTMLElement {
  const found = within.querySelectorAll<HTMLElement>(selector);
  expect(found.length, `one ${selector}`).toBe(1);
  return found[0]!;
}

export const needs = () => one('main section[aria-label="Needs you"]');
export const column = (title: string) => one(`main section[aria-label="Board"] [aria-label="${title}"]`);

// The titles of a column's cards cannot be read apart from their other words, so each card is its whole text.
export const cardsIn = (title: string) => Array.from(column(title).querySelectorAll('button'));

export function cardIn(title: string, words: string): HTMLElement {
  const found = cardsIn(title).filter((b) => tidy(b.textContent).includes(words));
  expect(found.length, `one card with "${words}" in ${title}`).toBe(1);
  return found[0]!;
}

// The app, connected to the stand-in, once its board has arrived.
export async function openBoard(data: ReturnType<typeof board>, activity?: Activity, presses?: Presses) {
  const worker = await boardWorker(data, data, activity, presses);
  window.location.hash = worker.ready;
  const view = render(createElement(App));
  await waitFor(() => expect(page.queryByRole('region', { name: 'Board' })).not.toBeNull(), { timeout: 10_000 });
  return { ...view, worker };
}

// The app's own style sheets, which the tests do not load by themselves.
export function addStyles(): () => void {
  const renderer = path.join(import.meta.dirname, '..', '..', '..', 'lib', 'renderer');
  const files = (fs.readdirSync(renderer, { recursive: true, encoding: 'utf8' }) as string[]).filter((f) => f.endsWith('.css'));
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = files.map((f) => fs.readFileSync(path.join(renderer, f), 'utf8').replace(/^@import .*$/gm, '')).join('\n');
  return () => style.remove();
}
