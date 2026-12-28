// The buttons on the cards, over a stand-in worker that sends one board and answers a press when the test says.
import { expect, type Page, test } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { healthBody, newSession } from '../unit/support/prover.js';
import { openApp, packaged } from './support/launch.js';
import { writeKey } from './support/proof.js';
import { desktopDir, removeDir, tempDir } from './support/world.js';

const kind = packaged ? 'packaged' : 'built';
const picture = (page: Page, name: string) => page.screenshot({
  path: path.join(desktopDir, 'dist', 'screenshots', `cards-${name}-${process.platform}-${kind}.png`), fullPage: true,
});

const card = (fid: string, title: string, more: object = {}) => ({
  project: 'proj', fid, title, status: 'sample', dot: 'live', stories: [], readOnly: false, readOnlyReason: null,
  stale: false, line: 'sample line', lane: 'running', waitsOn: null, position: null, control: null, lastMessage: null,
  started: [], need: null, ...more,
});
const started = (fid: string, title: string, canPause: boolean) => ({ project: 'proj', fid, title, canPause });

const asking = card('NEED', 'Asked feature', {
  dot: 'ask', lane: 'running', control: 'paused',
  need: {
    kind: 'finished', text: '2 stories left', body: '', ids: ['proj/NEED/finished:sample'],
    answers: [{ id: 'yes', label: 'Yes, finished without them', recommended: false }],
  },
});
const running = [
  card('PLAIN', 'Plain feature'),
  card('PAUSED', 'Paused feature', { control: 'paused' }),
  // Three builds of a terminal: one at work, one quiet, and the Features that wait on them.
  card('T1', 'Busy terminal', { readOnly: true }),
  card('T2', 'Quiet terminal', { readOnly: true, stale: true }),
  card('W1', 'Waited on by the busy one', { started: [started('T1', 'Busy terminal', false)] }),
  card('W2', 'Waited on by the quiet one', { started: [started('T2', 'Quiet terminal', false)] }),
  card('W3', 'Waited on by a paused one', { started: [started('PAUSED', 'Paused feature', false)] }),
];

function board() {
  const counts = { needsYou: 1, upNext: 0, running: running.length, inPr: 0, merged: 0 };
  return {
    projects: [{ id: 'proj', path: '/sample', dot: 'ask', open: 8, counts }], all: { dot: 'ask', open: 8, counts },
    slots: { inUse: 1, total: 5 }, columns: { needsYou: [asking], upNext: [], running, inPr: [], merged: [] },
    completed: [], counts, warnings: [],
  };
}

const headers = { 'access-control-allow-origin': 'app://harness', vary: 'Origin' };

// A press is held until the test answers it: with a refusal, or by dropping the connection.
async function standIn(home: string) {
  const key = writeKey(home);
  const session = newSession();
  const held: http.ServerResponse[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') {
      held.push(res);
      return;
    }
    const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (pathname === '/api/events') {
      res.writeHead(200, { ...headers, 'content-type': 'text/event-stream' });
      res.write(`event: board\ndata: ${JSON.stringify(board())}\n\n`);
      return;
    }
    if (pathname === '/api/health') {
      res.writeHead(200, { ...headers, 'content-type': 'application/json' }).end(healthBody(req, key, session));
      return;
    }
    const body = pathname === '/api/board' ? board() : { events: [] };
    res.writeHead(200, { ...headers, 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    port: (server.address() as AddressInfo).port,
    held,
    refuse: () => held.at(-1)!.writeHead(409, { ...headers, 'content-type': 'application/json' }).end('{"error":"sample: refused"}'),
    drop: () => held.at(-1)!.req.socket.destroy(),
    close: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

async function withCards(run: (page: Page, worker: Awaited<ReturnType<typeof standIn>>) => Promise<void>): Promise<void> {
  const home = tempDir('harness-home-');
  const worker = await standIn(home);
  try {
    const opened = await openApp({ home, port: worker.port });
    try {
      const page = await opened.app.firstWindow();
      await expect(page.getByText('Plain feature', { exact: true })).toBeVisible();
      await run(page, worker);
    } finally {
      await opened.close();
    }
  } finally {
    await worker.close();
    removeDir(home);
  }
}

const column = (page: Page) => page.locator('main section[aria-label="Board"] [aria-label="Running"]');
// A card of the column with all that stands in its frame.
const frame = (page: Page, title: string) => column(page).locator('.board-slot, .board-framed')
  .filter({ has: page.locator('.board-card-title', { hasText: title }) });
const box = (page: Page, title: string) => frame(page, title).evaluate((el) =>
  (getComputedStyle(el).display === 'contents' ? el.firstElementChild! : el).getBoundingClientRect().width);

test('a card with a button is as wide as one without', async () => {
  await withCards(async (page) => {
    await picture(page, 'widths');
    expect(await box(page, 'Paused feature')).toBe(await box(page, 'Plain feature'));
  });
});

test('the buttons of a Feature that needs you stand on its Needs you card only', async () => {
  await withCards(async (page) => {
    const need = page.locator('main section[aria-label="Needs you"] article');
    await expect(need.getByRole('button', { name: 'Resume' })).toHaveCount(1);
    await expect(frame(page, 'Asked feature').getByRole('button', { name: 'Resume' })).toHaveCount(0);
  });
});

test('a terminal build gets its line only while it is at work, and a build that cannot be paused no button', async () => {
  await withCards(async (page) => {
    await expect(frame(page, 'Waited on by the busy one')).toContainText('To pause Busy terminal, pause it in its terminal.');
    for (const title of ['Waited on by the quiet one', 'Waited on by a paused one']) {
      await expect(frame(page, title)).not.toContainText('To pause');
      await expect(frame(page, title).getByRole('button', { name: /^Pause/ })).toHaveCount(0);
    }
  });
});

test('a button keeps the keyboard while it is sent, and says plainly when there is no answer', async () => {
  await withCards(async (page, worker) => {
    const resume = frame(page, 'Paused feature').getByRole('button', { name: 'Resume' });
    await resume.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => worker.held.length).toBe(1);
    await expect(resume).toBeDisabled();
    await expect(resume).toBeFocused();
    await page.keyboard.press('Enter');
    worker.refuse();
    await expect(frame(page, 'Paused feature')).toContainText('sample: refused');
    await expect(resume).toBeFocused();
    expect(worker.held, 'a press while one is sent is ignored').toHaveLength(1);

    await page.keyboard.press('Enter');
    await expect.poll(() => worker.held.length).toBe(2);
    worker.drop();
    await expect(frame(page, 'Paused feature'))
      .toContainText('No answer yet. Look at the card again before you press once more.');
    await expect(frame(page, 'Paused feature')).not.toContainText('did not answer');
  });
});

test('the working buttons of Focus show that they can be pressed', async () => {
  await withCards(async (page) => {
    await page.getByRole('button', { name: 'Focus', exact: true }).click();
    const yes = page.getByRole('region', { name: 'Decision' }).getByRole('button', { name: 'Yes, finished without them' });
    await expect(yes).toHaveCSS('cursor', 'pointer');
  });
});
