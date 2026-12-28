// The worker proves who it is before the app trusts it. Every test has its own HARNESS_HOME and free ports; nothing
// here uses port 4000 or the real ~/.harness. The stand-ins work the proof out from worker/README.md alone.
import { expect, type Page, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type OpenApp, openApp, packaged, startedPids } from './support/launch.js';
import { isAlive, workersOf } from './support/processes.js';
import {
  KEY, keptOpen, moreThanQuestions, NOT_PROVEN, passFor, pathOf, provingWorker, type Received, relay, stranger, writeKey,
} from './support/proof.js';
import {
  desktopDir, freePort, isListening, removeDir, startWorker, tempDir, writeBoardWorld, writeFinishedWorld, writeWhole,
} from './support/world.js';

const address = (port: number) => `http://127.0.0.1:${port}`;
const linesWith = (opened: OpenApp, words: string) => opened.output().split('\n').filter((line) => line.includes(words));
const logText = (home: string) => {
  const file = path.join(home, 'logs', 'app.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
};
const connected = (page: Page) => page.getByText('Connected', { exact: true });
const columns = (page: Page) => page.locator('main section[aria-label="Board"]');
const card = (page: Page) => page.locator('main section[aria-label="Needs you"] article').filter({ hasText: 'Feature 1' });
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { mark: string }).mark = 'same page'; });
const markOf = (page: Page) => page.evaluate(() => (window as unknown as { mark?: string }).mark);
const challenges = (received: readonly Received[]) =>
  received.flatMap((request) => /challenge=([0-9a-f]+)/.exec(request.url)?.[1] ?? []);

async function picture(page: Page, name: string): Promise<void> {
  const file = `proof-${name}-${process.platform}-${packaged ? 'packaged' : 'built'}.png`;
  await page.screenshot({ path: path.join(desktopDir, 'dist', 'screenshots', file) });
}

async function saysNotProven(page: Page): Promise<void> {
  await expect(page.locator('body'), 'the window says the program cannot prove itself')
    .toContainText(NOT_PROVEN, { timeout: 10_000 });
}

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = tempDir('harness-home-');
  try {
    await run(home);
  } finally {
    removeDir(home);
  }
}

// What closes after a test, in the order it was opened in reverse.
async function closing(run: (keep: <T extends { close: () => Promise<void> }>(thing: T) => T) => Promise<void>): Promise<void> {
  const kept: { close: () => Promise<void> }[] = [];
  try {
    await run((thing) => { kept.push(thing); return thing; });
  } finally {
    for (const thing of kept.reverse()) await thing.close();
  }
}

const workerOn = async (home: string, port = 0, more: Record<string, string> = {}) => {
  const worker = await startWorker(home, port, more);
  return { ...worker, close: worker.stop };
};

test('AC2 a stranger on the port is asked one thing only', async () => {
  await withHome(async (home) => closing(async (keep) => {
    writeKey(home);
    // No proof, a made-up one, the challenge sent back and an overheard one, in turn.
    const other = keep(await stranger('each', 0, KEY));
    const opened = keep(await openApp({ home, port: other.port }));
    await expect.poll(() => other.received.length, { message: 'it is asked again and again' }).toBeGreaterThanOrEqual(5);
    console.log(other.received.map((r) => `${r.method} ${r.url} ${r.authorization ?? '-'}`).join('\n'));
    expect(moreThanQuestions(other.received), 'nothing but the question, with no Authorization').toEqual([]);
    expect(new Set(challenges(other.received)).size, 'a new challenge each time').toBe(other.received.length);
    expect(linesWith(opened, 'worker started'), 'no worker beside it').toEqual([]);
    expect(workersOf(await opened.app.evaluate(() => process.pid))).toEqual([]);
  }));
});

test('AC3 the key reaches no server', async () => {
  await withHome(async (home) => closing(async (keep) => {
    const first = keep(await provingWorker(home));
    const opened = keep(await openApp({ home, port: first.port }));
    const page = await opened.app.firstWindow();
    const consoleLines: string[] = [];
    page.on('console', (message) => consoleLines.push(message.text()));
    await expect(card(page), 'the board is shown').toBeVisible();
    const sent = (received: readonly Received[]) => received.flatMap((request) => request.authorization ?? []);
    await expect.poll(() => sent(first.received).length).toBeGreaterThan(0);
    expect(sent(first.received).filter((value) => value.includes(KEY)), 'the key in a header').toEqual([]);
    expect(first.received.some((r) => pathOf(r.url) === '/api/board' || pathOf(r.url) === '/api/events'),
      'the board was asked for').toBe(true);
    expect(new Set(sent(first.received))).toEqual(new Set([`Bearer ${first.pass}`]));

    await first.close();
    const second = keep(await provingWorker(home, first.port));
    // A request that was on its way may still carry the first run's pass, so this waits for the new one.
    await expect.poll(() => sent(second.received), { message: 'the restarted one is used' }).toContain(`Bearer ${second.pass}`);
    await expect(card(page)).toBeVisible();
    expect(sent(second.received).filter((value) => value.includes(KEY))).toEqual([]);

    await second.close();
    const other = keep(await stranger('made-up', first.port));
    await expect.poll(() => other.received.length, { message: 'the stranger is asked' }).toBeGreaterThanOrEqual(2);
    await saysNotProven(page);

    const all = [first, second, other].flatMap((server) => server.received);
    expect(all.filter((r) => `${r.url} ${r.authorization}`.includes(KEY)), 'the key in no request').toEqual([]);
    const held = await page.evaluate(() => [
      window.location.href, document.documentElement.outerHTML, JSON.stringify({ ...localStorage, ...sessionStorage }),
    ].join('\n'));
    const secrets = [KEY, first.pass, second.pass, first.session, second.session, ...challenges(all)];
    expect(held, 'companion: this is the page').toContain('app://harness/');
    expect(logText(home), 'companion: this is the log').toContain('worker-blocked');
    for (const [where, text] of [
      ['page', held], ['console', consoleLines.join('\n')], ['log', logText(home)], ['output', opened.output()],
    ] as const) {
      expect(secrets.filter((secret) => text.includes(secret)), `secrets in the ${where}`).toEqual([]);
    }
  }));
});

test('AC4 the window says that a program cannot prove itself, and goes on when it is gone', async () => {
  await withHome(async (home) => closing(async (keep) => {
    writeKey(home);
    // As an older worker answers: no proof at all.
    const other = keep(await stranger('none'));
    const opened = keep(await openApp({ home, port: other.port }));
    const page = await opened.app.firstWindow();
    await saysNotProven(page);
    await expect(page.locator('body')).toContainText(/What happened is in .+app\.log\./);
    await expect(connected(page)).toHaveCount(0);
    await mark(page);
    await picture(page, 'not-proven');
    await expect.poll(() => other.received.length, { message: 'it is asked again' }).toBeGreaterThanOrEqual(4);
    const blocked = logText(home).split('\n').filter((line) => line.includes('worker-blocked'));
    expect(blocked, 'one line for all the looks').toHaveLength(1);
    expect(blocked[0]).toContain(address(other.port));
    expect(blocked[0]).toContain('not-proven');
    expect(logText(home)).not.toContain(KEY);
    expect(linesWith(opened, 'worker started')).toEqual([]);

    await other.close();
    await expect(connected(page), 'connected by itself').toBeVisible({ timeout: 20_000 });
    await expect(page.locator('body')).not.toContainText('cannot prove');
    expect(linesWith(opened, 'worker started')).toHaveLength(1);
    expect(linesWith(opened, 'worker started')[0]).toContain(address(other.port));
    expect(await markOf(page)).toBe('same page');
  }));
});

test('AC4 with another port in settings.json, that one is used', async () => {
  await withHome(async (home) => closing(async (keep) => {
    writeKey(home);
    const other = keep(await stranger('none'));
    const settings = path.join(home, 'settings.json');
    writeWhole(settings, JSON.stringify({ port: other.port }));
    // An empty HARNESS_WORKER_PORT leaves the port to settings.json.
    const opened = keep(await openApp({ home, env: { HARNESS_WORKER_PORT: '' } }));
    const page = await opened.app.firstWindow();
    await saysNotProven(page);
    const port = await freePort();
    writeWhole(settings, JSON.stringify({ port }));
    await expect(connected(page)).toBeVisible({ timeout: 20_000 });
    expect(linesWith(opened, 'worker started')[0]).toContain(address(port));
    expect(await isListening(other.port), 'the other program is left alone').toBe(true);
    expect(moreThanQuestions(other.received)).toEqual([]);
  }));
});

test('AC5 a program that asks the real worker for the answer is refused', async () => {
  await withHome(async (home) => closing(async (keep) => {
    const worker = keep(await workerOn(home));
    const between = keep(await relay(worker.port));
    const opened = keep(await openApp({ home, port: between.port }));
    const page = await opened.app.firstWindow();
    await expect.poll(() => between.received.length, { message: 'the relay is asked' }).toBeGreaterThanOrEqual(1);
    await saysNotProven(page);
    await expect.poll(() => between.received.length).toBeGreaterThanOrEqual(3);
    expect(between.proofs.length, 'the real worker answered the challenges').toBeGreaterThanOrEqual(3);
    expect(new Set(between.proofs)).toEqual(new Set([200]));
    expect(moreThanQuestions(between.received)).toEqual([]);
    expect(linesWith(opened, 'worker started')).toEqual([]);
  }));
});

const boardStatus = async (port: number, value: string) =>
  (await fetch(`${address(port)}/api/board`, { headers: { authorization: value } })).status;

for (const kind of ['found', 'started'] as const) {
  test(`AC6 a program that takes the port of a worker that ended gets nothing of use (a worker the app ${kind})`, async () => {
    await withHome(async (home) => closing(async (keep) => {
      const port = await freePort();
      const found = kind === 'found' ? keep(await workerOn(home, port)) : undefined;
      const opened = keep(await openApp({ home, port }));
      const page = await opened.app.firstWindow();
      await expect(connected(page)).toBeVisible();
      await expect(columns(page)).toBeVisible();
      const key = fs.readFileSync(path.join(home, 'token'), 'utf8').trim();
      const asked = await fetch(`${address(port)}/api/health?challenge=${randomBytes(32).toString('hex')}`);
      const { session } = (await asked.json()) as { session?: string };

      if (found) await found.close();
      else {
        const pid = startedPids(opened.output())[0]!;
        process.kill(pid, 'SIGKILL');
        await expect.poll(() => isAlive(pid), { intervals: [20] }).toBe(false);
      }
      const other = keep(await stranger('made-up', port));

      await expect.poll(() => other.received.length, { message: 'the program is asked' }).toBeGreaterThanOrEqual(2);
      const bearers = other.received.flatMap((request) => request.authorization ?? []);
      expect(bearers.filter((value) => value.includes(key)), 'the key it was given').toEqual([]);
      await saysNotProven(page);
      await expect(columns(page), 'the old board is left').toBeHidden();
      await picture(page, `taken-over-${kind}`);

      // The app is closed first, or it would start a worker of its own on the port that comes free.
      await opened.close();
      await other.close();
      expect(session, 'the ended worker gave its session').toMatch(/^[0-9a-f]{64}$/);
      const old = `Bearer ${passFor(key, port, session!)}`;
      const fresh = keep(await workerOn(home, port));
      const elsewhere = keep(await workerOn(home));
      expect(await boardStatus(fresh.port, `Bearer ${key}`), 'companion: the new worker answers').toBe(200);
      for (const value of [old, ...bearers]) {
        expect([await boardStatus(fresh.port, value), await boardStatus(elsewhere.port, value)]).toEqual([401, 401]);
      }
    }));
  });
}

test('AC6 the run screen is not asked for again of a program that cannot prove itself', async () => {
  await withHome(async (home) => closing(async (keep) => {
    writeBoardWorld(home);
    const worker = keep(await workerOn(home));
    const opened = keep(await openApp({ home, port: worker.port }));
    const page = await opened.app.firstWindow();
    const asked: string[] = [];
    page.on('request', (request) => asked.push(new URL(request.url()).pathname));
    await page.locator('main button[data-place="card:alpha/building"]').click();
    await expect(page.locator('main [data-screen="run"]')).toBeVisible();
    await expect.poll(() => asked, { message: 'companion: the detail and the stream are asked for' })
      .toEqual(expect.arrayContaining(['/api/features/alpha/building', '/api/features/alpha/building/stream']));

    await worker.close();
    const other = keep(await stranger('made-up', worker.port));
    await expect.poll(() => other.received.length, { message: 'the program is asked' }).toBeGreaterThanOrEqual(3);
    const beyondHealth = other.received
      .filter((request) => pathOf(request.url) !== '/api/health' || request.authorization !== undefined);
    expect(beyondHealth, 'no stream, no detail and no pass').toEqual([]);
    await saysNotProven(page);
  }));
});

test('AC8 a worker restarted by hand is used again, and one press stays one request', async () => {
  await withHome(async (home) => closing(async (keep) => {
    writeFinishedWorld(home, 'storiesLeft');
    const user = path.join(home, 'user');
    const env = { HOME: user, USERPROFILE: user };
    const port = await freePort();
    const first = keep(await workerOn(home, port, env));
    const opened = keep(await openApp({ home, port }));
    const page = await opened.app.firstWindow();
    const press = card(page).getByRole('button', { name: 'Yes, finished without them' });
    await expect(press).toBeEnabled();
    await mark(page);
    const posts: number[] = [];
    let sent = 0;
    page.on('request', (request) => { if (request.method() === 'POST') sent += 1; });
    page.on('response', (response) => { if (response.request().method() === 'POST') posts.push(response.status()); });

    // The app looks every 5 s; a restart this quick is over before it would start a worker of its own.
    await first.close();
    const second = keep(await workerOn(home, port, env));
    await expect(connected(page)).toBeVisible({ timeout: 10_000 });
    await expect(press).toBeEnabled({ timeout: 10_000 });
    await press.click();
    await expect.poll(() => posts, { message: 'the press is taken' }).toEqual([202]);
    await expect(press).toHaveCount(0);
    expect(sent, 'one press, one request').toBe(1);
    expect(linesWith(opened, 'worker started'), 'none of the app’s own').toEqual([]);
    expect(workersOf(await opened.app.evaluate(() => process.pid))).toEqual([]);
    expect(isAlive(second.pid), 'the restarted one is the one there').toBe(true);
    expect(await markOf(page)).toBe('same page');
  }));
});

test('AC8 a press the worker refuses is sent once, and the refusal stands beside the button', async () => {
  await withHome(async (home) => closing(async (keep) => {
    const worker = keep(await provingWorker(home));
    const opened = keep(await openApp({ home, port: worker.port }));
    const page = await opened.app.firstWindow();
    await card(page).getByRole('button', { name: 'Yes, start Feature 2' }).click();
    await expect(card(page)).toContainText('sample: the pass has ended');
    const health = () => worker.received.filter((r) => pathOf(r.url) === '/api/health').length;
    const before = health();
    await expect.poll(health).toBeGreaterThanOrEqual(before + 2);
    expect(worker.received.filter((r) => r.method === 'POST')).toHaveLength(1);
  }));
});

test('AC6 a program that kept the page’s connection open gets no pass of the next worker', async () => {
  await withHome(async (home) => closing(async (keep) => {
    writeKey(home);
    writeFinishedWorld(home, 'storiesLeft');
    const user = path.join(home, 'user');
    const env = { HOME: user, USERPROFILE: user };
    // The board it will show is a real worker's own, so that a press on it means something to the next one.
    const first = keep(await workerOn(home, 0, env));
    let board = { columns: { needsYou: [] as unknown[] } };
    await expect.poll(async () => {
      const answer = await fetch(`${address(first.port)}/api/board`, { headers: { authorization: `Bearer ${KEY}` } });
      board = (await answer.json()) as typeof board;
      return board.columns.needsYou.length;
    }, { message: 'the real worker asks its question' }).toBe(1);
    await first.close();

    const kept = keep(await keptOpen(home, board));
    const opened = keep(await openApp({ home, port: kept.port }));
    const page = await opened.app.firstWindow();
    const press = card(page).getByRole('button', { name: 'Yes, finished without them' });
    await expect(press).toBeEnabled();
    const sent = () => kept.received.flatMap((request) => request.authorization ?? []);
    expect(sent(), 'companion: the page asked it with its pass').toContain(`Bearer ${kept.pass}`);
    let streams = 0;
    const posts: number[] = [];
    page.on('request', (request) => { if (pathOf(request.url()) === '/api/events') streams += 1; });
    page.on('response', (response) => { if (response.request().method() === 'POST') posts.push(response.status()); });

    kept.stopListening();
    const next = keep(await workerOn(home, kept.port, env));
    const asked = await fetch(`${address(next.port)}/api/health?challenge=${randomBytes(32).toString('hex')}`);
    const { session } = (await asked.json()) as { session: string };
    const pass = `Bearer ${passFor(KEY, next.port, session)}`;
    kept.dropStream();
    await expect.poll(() => streams, { message: 'the stream is opened again' }).toBeGreaterThanOrEqual(1);
    await expect(page.getByText('Live', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(press).toBeEnabled({ timeout: 10_000 });
    await press.click();
    await expect.poll(() => posts.length, { message: 'the press is answered' }).toBe(1);

    expect(sent(), 'the program that kept the connection never gets the new pass').not.toContain(pass);
    expect(posts, 'and the press reaches the real worker').toEqual([202]);
  }));
});
