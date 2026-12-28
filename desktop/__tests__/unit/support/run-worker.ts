// A real program on a free port stands in for the worker on the run screen: its board, the detail of the Features
// given here, written by hand in the shape of worker/README.md's Interface, and an event stream that stays open.
// And the parts of the run screen the tests look at (not a test file).
import { fireEvent, render, screen as page, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from 'vitest';
import { App } from '../../../lib/renderer/App.js';
import { type board, type CardData, one, tidy } from './board-worker.js';

export function detailOf(card: CardData, more: Readonly<Record<string, unknown>> = {}) {
  return {
    fid: card.fid, title: card.title, branch: `feature/${card.fid}-work`, base: 'main', started: '',
    stories: [], commits: [], plan: { version: 0, text: '' }, changes: null, readOnly: false, contextUsed: null,
    gate: { shown: true, approved: true, unanswered: [], needsRevision: false, canApprove: false }, questions: [], warnings: [],
    card, featureLine: [], tests: null, agents: [], ...more,
  };
}

// The app on the stand-in, once its board has arrived. `details` answers by "<project>/<fid>"; a Feature that is not
// in it is answered 404, as one with no folder is.
export async function openRunApp(data: ReturnType<typeof board>, details: Readonly<Record<string, unknown>>) {
  const asked: string[] = [];
  const posted: string[] = [];
  const cors = { 'access-control-allow-origin': '*' };
  const streams: http.ServerResponse[] = [];
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (pathname === '/api/events') {
      res.writeHead(200, { ...cors, 'content-type': 'text/event-stream' });
      res.write(`event: board\ndata: ${JSON.stringify(data)}\n\n`);
      streams.push(res);
      return;
    }
    if (req.method === 'POST') posted.push(pathname);
    const feature = /^\/api\/features\/([^/]+\/[^/]+)$/.exec(pathname)?.[1];
    if (feature !== undefined) asked.push(feature);
    const body = req.method === 'POST' ? {}
      : feature !== undefined ? details[feature]
        : pathname === '/api/health' ? { ok: true, version: '0.1.0' }
          : pathname === '/api/board' ? data
            : pathname === '/api/activity' ? { events: [] } : undefined;
    const status = body === undefined ? 404 : req.method === 'POST' ? 202 : 200;
    res.writeHead(status, { ...cors, 'content-type': 'application/json' })
      .end(JSON.stringify(body ?? { error: `unknown feature: ${feature?.split('/')[1] ?? pathname}` }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  window.location.hash = `state=ready&worker=${encodeURIComponent(address)}`;
  const view = render(createElement(App));
  await waitFor(() => expect(page.queryByRole('region', { name: 'Board' })).not.toBeNull(), { timeout: 10_000 });
  const close = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  // The stream tells of a new board.
  const tell = (next: ReturnType<typeof board>) => streams.forEach((res) => res.write(`event: board\ndata: ${JSON.stringify(next)}\n\n`));
  return { ...view, asked, posted, tell, close };
}

export const runScreen = () => one('main [data-screen="run"]');
export const screenIs = () => one('main [data-screen]').getAttribute('data-screen');

// Waits until the run screen of the Feature is in front.
export async function onRun(run: string): Promise<HTMLElement> {
  await waitFor(() => {
    expect(screenIs()).toBe('run');
    expect(one('main [data-screen]').getAttribute('data-run')).toBe(run);
  }, { timeout: 5_000 });
  return runScreen();
}

export const buttonsNamed = (name: string, within: ParentNode) =>
  Array.from(within.querySelectorAll('button')).filter((b) => tidy(b.textContent) === name);

export function press(name: string, within: ParentNode) {
  const found = buttonsNamed(name, within);
  expect(found.length, `one button "${name}"`).toBe(1);
  fireEvent.click(found[0]!);
}

export const glance = () => one('aside[aria-label="At a glance"]', runScreen());

// At a glance as name and value.
export const facts = (): Readonly<Record<string, string>> => Object.fromEntries(
  Array.from(glance().querySelectorAll('dt'), (dt) => [tidy(dt.textContent), tidy(dt.nextElementSibling?.textContent)]),
);
