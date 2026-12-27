// Everything the page asks for is the app's own file or the worker's answer, and it can ask nothing else.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { openApp, startedPids } from './support/launch.js';
import { program } from './support/standins.js';
import { freePort, removeDir, startWorker, tempDir } from './support/world.js';

const readAll = (folder: string): string => fs.readdirSync(folder)
  .map((name) => fs.readFileSync(path.join(folder, name), 'utf8')).join('\n');

test("the board is read with the worker's key, which the page and the logs never hold (AC4)", async () => {
  const home = tempDir('harness-home-');
  const file = path.join(home, 'token');
  try {
    // The app starts the worker, which makes the key only then.
    expect(fs.existsSync(file), 'no key before').toBe(false);
    const opened = await openApp({ home, port: await freePort() });
    try {
      const page = await opened.app.firstWindow();
      const board = page.locator('main section[aria-label="Board"]');
      await expect(board).toBeVisible();
      const key = fs.readFileSync(file, 'utf8').trim();
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      const address = new URLSearchParams(new URL(page.url()).hash.slice(1)).get('worker');
      expect((await fetch(`${address}/api/board`)).status, 'without the key').toBe(401);

      // Its worker dies, and the next one is asked with the key as well.
      process.kill(startedPids(opened.output())[0]!, 'SIGKILL');
      await expect.poll(() => startedPids(opened.output()).length, { timeout: 20_000 }).toBe(2);
      await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(board).toBeVisible();
      await expect.poll(() => opened.output().split('notifications: listening to').length - 1, { timeout: 20_000 }).toBe(2);

      const held = await page.evaluate(() => [
        window.location.href, document.documentElement.outerHTML, JSON.stringify({ ...localStorage, ...sessionStorage }),
      ].join('\n'));
      const logs = readAll(path.join(home, 'logs'));
      expect(held, 'companion: this is the page').toContain('app://harness/');
      expect(logs, 'companion: these are the logs').toContain('worker-started');
      for (const [where, text] of [['page', held], ['logs', logs], ['output', opened.output()]] as const) {
        expect(text.includes(key), `the key is in the ${where}`).toBe(false);
      }
    } finally {
      await opened.close();
    }
  } finally {
    removeDir(home);
  }
});

test('every request goes to the app itself or the worker (AC2)', async () => {
  const home = tempDir('harness-home-');
  const worker = await startWorker(home);
  const other = await program(200, 'text/plain', 'elsewhere', { 'access-control-allow-origin': '*' });
  const address = `http://127.0.0.1:${worker.port}`;
  try {
    const opened = await openApp({ home, port: worker.port });
    try {
      const page = await opened.app.firstWindow();
      const asked: string[] = [];
      page.on('request', (request) => asked.push(request.url()));
      // Loaded again once it is connected, so that every request of a load is seen.
      await expect(page.getByText('Connected', { exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByText('Connected', { exact: true })).toBeVisible();
      console.log('requests of the page:\n ', asked.join('\n  '));
      console.log('the values the page was given:', new URL(page.url()).hash);
      expect(asked, "the worker's health").toContain(`${address}/api/health`);
      expect(asked.filter((url) => url.startsWith('app://harness/')).length, "the app's own files").toBeGreaterThan(1);
      expect(asked.filter((url) => !url.startsWith('app://harness/') && !url.startsWith(`${address}/`))).toEqual([]);
      const told = [...new URLSearchParams(new URL(page.url()).hash.slice(1)).keys()].sort();
      expect(told).toEqual(['state', 'worker']);

      expect(await (await fetch(`http://127.0.0.1:${other.port}/from-test`)).text()).toBe('elsewhere');
      for (const url of [`http://127.0.0.1:${other.port}/from-page`, `http://localhost:${other.port}/from-page`]) {
        const reached = await page.evaluate((u) => fetch(u).then(() => 'reached', () => 'refused'), url);
        expect(reached, url).toBe('refused');
      }
      expect(other.asked, 'nothing of the page arrived there').toEqual(['GET /from-test']);
    } finally {
      await opened.close();
    }
  } finally {
    await other.close();
    await worker.stop();
    removeDir(home);
  }
});

const NEED = 'proj/B1/finished:sample';
const ROUTE = '/api/features/proj/B1/finished';

// A board with one card that asks "Is it finished?", in the shape of worker/README.md's Interface.
function askingBoard(text: string, need: string) {
  const counts = { needsYou: 1, upNext: 0, running: 0, inPr: 0, merged: 1 };
  const card = {
    project: 'proj', fid: 'B1', title: 'Feature 1', status: text, dot: 'ask', stories: [], readOnly: false,
    readOnlyReason: null, stale: false, line: text, lane: 'merged', waitsOn: null, position: null, control: null,
    lastMessage: null, started: [],
    need: {
      kind: 'finished', text, body: '', ids: [need],
      answers: [
        { id: 'yes', label: 'Yes, start Feature 2', recommended: false },
        { id: 'more', label: 'No, I want to add more', recommended: false },
      ],
    },
  };
  return {
    projects: [{ id: 'proj', path: '/sample', dot: 'ask', open: 0, counts }], all: { dot: 'ask', open: 0, counts },
    slots: { inUse: 0, total: 5 }, columns: { needsYou: [card], upNext: [], running: [], inPr: [], merged: [] },
    completed: [], counts, warnings: [],
  };
}

// A worker that counts every request, sends its board on the stream, and treats a POST as the test says: a dropped
// connection, or a refusal with a new card.
async function countingWorker() {
  const asked: string[] = [];
  const streams = new Set<http.ServerResponse>();
  const state = { board: askingBoard('Feature 1 is merged. Is it finished?', NEED), post: 'drop' as 'drop' | 'refuse' };
  const headers = { 'access-control-allow-origin': 'app://harness', vary: 'Origin' };
  const send = (res: http.ServerResponse) => res.write(`event: board\ndata: ${JSON.stringify(state.board)}\n\n`);
  const server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'POST') {
      if (state.post === 'drop') {
        req.socket.destroy();
        return;
      }
      res.writeHead(409, { ...headers, 'content-type': 'application/json' }).end('{"error":"sample: the card has changed"}');
      state.board = askingBoard('Feature 1 has a new story', `${NEED}2`);
      streams.forEach(send);
      return;
    }
    if (pathname === '/api/events') {
      res.writeHead(200, { ...headers, 'content-type': 'text/event-stream' });
      streams.add(res);
      res.on('close', () => streams.delete(res));
      send(res);
      return;
    }
    const body = pathname === '/api/health' ? { ok: true, version: '0.1.0' }
      : pathname === '/api/board' ? state.board : pathname === '/api/activity' ? { events: [] } : undefined;
    res.writeHead(body ? 200 : 404, { ...headers, 'content-type': 'application/json' })
      .end(JSON.stringify(body ?? { error: 'stand-in' }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const close = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  const posts = () => asked.filter((line) => line.startsWith('POST '));
  return { port: (server.address() as AddressInfo).port, asked, posts, state, close };
}

test('nothing but GET until a button is pressed (AC14)', async () => {
  const home = tempDir('harness-home-');
  const worker = await countingWorker();
  try {
    const opened = await openApp({ home, port: worker.port });
    try {
      const page = await opened.app.firstWindow();
      const card = page.locator('main section[aria-label="Needs you"] article').filter({ hasText: 'Feature 1' });
      const yes = card.getByRole('button', { name: 'Yes, start Feature 2' });
      await expect(yes).toBeEnabled();
      // "For a while": until the app has asked for the worker's health several times more.
      const health = () => worker.asked.filter((line) => line === 'GET /api/health').length;
      const before = health();
      await expect.poll(health, { timeout: 60_000 }).toBeGreaterThanOrEqual(before + 3);
      expect(worker.asked.filter((line) => !line.startsWith('GET ')), 'nothing but GET').toEqual([]);

      // Gone: the connection is dropped under the request. A slow worker is in __tests__/unit/post.test.ts.
      worker.state.post = 'drop';
      await yes.click();
      await expect.poll(() => worker.posts().length).toBe(1);
      expect(worker.posts()[0]).toMatch(new RegExp(`^POST ${ROUTE}\\?need=`));
      expect(new URL(worker.posts()[0]!.slice(5), 'http://127.0.0.1').searchParams.get('need')).toBe(NEED);
      await expect(card).toContainText('No answer yet. Look at the card again before you press once more.');
      await expect(yes).toBeEnabled();

      // Refused: the reason and the new card.
      worker.state.post = 'refuse';
      await yes.click();
      await expect(card).toContainText('sample: the card has changed');
      await expect(card).toContainText('Feature 1 has a new story');
      const then = health();
      await expect.poll(health, { timeout: 60_000 }).toBeGreaterThanOrEqual(then + 2);
      expect(worker.posts(), 'two presses, two requests').toHaveLength(2);
    } finally {
      await opened.close();
    }
  } finally {
    await worker.close();
    removeDir(home);
  }
});
