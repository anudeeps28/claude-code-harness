// The screens follow the worker's stream: what is shown changes without a reload.
import { cleanup, fireEvent, render, screen as page, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from '../../lib/renderer/App.js';
import { board, card, cardsIn, column, counts, needs, one, project, tidy } from './support/board-worker.js';
import { liveWorker, type StandInBoard } from './support/live-worker.js';

let closers: (() => Promise<void>)[] = [];
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  for (const close of closers) await close();
  closers = [];
  window.location.hash = '';
});

const until = (check: () => void, timeout = 5_000) => waitFor(check, { timeout });
// Timing is the criterion: used only to give something that must not happen the time to happen.
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function standIn(data: StandInBoard) {
  const worker = await liveWorker(data);
  closers.push(worker.close);
  return worker;
}

// The app on the stand-in, once its board has arrived and its stream is open.
async function open(data: StandInBoard) {
  const worker = await standIn(data);
  window.location.hash = worker.ready;
  const view = render(createElement(App));
  await until(() => expect(page.queryByRole('region', { name: 'Board' })).not.toBeNull(), 10_000);
  await until(() => expect(worker.streams(), 'the app follows the stream').toBe(1));
  return { ...view, worker };
}

const moving = (lane: 'upNext' | 'running', more: Record<string, unknown> = {}) =>
  card('shop', 'mover', 'Mover', { lane, line: `Line in ${lane}`, ...more });
const staying = card('shop', 'stays', 'Stayer', { lane: 'running', dot: 'live', line: 'Story 1 · writing code' });

function world(mover: ReturnType<typeof moving>, asks = false): StandInBoard {
  const all = counts(asks ? 1 : 0, mover.lane === 'upNext' ? 1 : 0, mover.lane === 'upNext' ? 1 : 2, 0, 0);
  return board({
    projects: [project('shop', asks ? 'ask' : 'live', 2, all)],
    all: { dot: asks ? 'ask' : 'live', open: 2, counts: all },
    needsYou: asks ? [mover] : [],
    upNext: !asks && mover.lane === 'upNext' ? [mover] : [],
    running: !asks && mover.lane === 'running' ? [mover, staying] : [staying],
  });
}

const WAITING = world(moving('upNext'));
const RUNNING = world(moving('running', { dot: 'live' }));
const ASKING = world(moving('running', {
  dot: 'ask', need: { kind: 'question', text: 'Which way?', body: 'Body', answers: [] },
}), true);

const titlesIn = (title: string) => cardsIn(title).map((b) => tidy(b.textContent));
const has = (title: string, words: string) => titlesIn(title).some((t) => t.includes(words));
const header = () => tidy(one('header').textContent);
const headerWord = (word: string) => Array.from(one('header').querySelectorAll('*'))
  .filter((e) => tidy(e.textContent) === word).length;
const risen = () => Array.from(document.querySelectorAll('main section[aria-label="Board"] .rise, main section[aria-label="Needs you"] .rise'),
  (e) => tidy(e.textContent));

test('the header says Live while the stream runs, and Reconnecting once it is lost (AC5)', async () => {
  const { worker } = await open(WAITING);
  await until(() => expect(headerWord('Live'), header()).toBeGreaterThan(0));
  expect(headerWord('Reconnecting')).toBe(0);
  worker.drop(true);
  await until(() => expect(headerWord('Reconnecting'), header()).toBeGreaterThan(0), 10_000);
  expect(headerWord('Live')).toBe(0);
  worker.allow();
  await until(() => expect(headerWord('Live'), header()).toBeGreaterThan(0), 60_000);
  expect(headerWord('Reconnecting')).toBe(0);
});

test('a board from the stream is shown as it is (AC2)', async () => {
  const { worker } = await open(WAITING);
  expect(has('Up next', 'Mover')).toBe(true);
  // /api/board goes on answering the old board.
  worker.send('board', ASKING);
  await until(() => expect(tidy(needs().textContent)).toContain('Which way?'));
  expect(has('Running', 'Mover')).toBe(true);
  expect(has('Up next', 'Mover')).toBe(false);
  expect(header()).toContain('1 need you');
  expect(one('nav[aria-label="Projects"]').querySelectorAll('.dot-needs').length).toBeGreaterThan(0);
  await wait(600);
  expect(has('Running', 'Mover'), 'the older answer does not come back').toBe(true);
});

test.each(['feature', 'issue'])('the %s event asks for the board again (AC2)', async (name) => {
  const { worker } = await open(WAITING);
  worker.set(RUNNING);
  worker.send(name, { project: 'shop', fid: 'mover', id: 'mover', column: 'running', card: moving('running') });
  await until(() => expect(has('Running', 'Mover')).toBe(true));
});

test('a burst of events asks for the board at most every 250 ms, and ends with the newest (AC2)', async () => {
  const { worker } = await open(WAITING);
  await wait(400);
  const before = worker.boardAsked();
  const started = performance.now();
  for (let i = 0; i < 40; i += 1) {
    if (i === 39) worker.set(RUNNING);
    worker.send('feature', { project: 'shop', fid: 'mover', column: 'upNext', card: moving('upNext') });
    await wait(15);
  }
  await until(() => expect(has('Running', 'Mover')).toBe(true));
  await wait(600);
  const asked = worker.boardAsked() - before;
  const most = Math.floor((performance.now() - started - 600) / 250) + 2;
  expect(asked).toBeGreaterThan(0);
  expect(asked, `${asked} requests for 40 events`).toBeLessThanOrEqual(most);
});

test('a card that changes column rises, for about 4.4 s; nothing rises on the first board (AC1)', async () => {
  const { worker } = await open(WAITING);
  expect(cardsIn('Up next')).toHaveLength(1);
  expect(risen()).toEqual([]);
  worker.set(RUNNING);
  worker.send('board', RUNNING);
  await until(() => expect(has('Running', 'Mover')).toBe(true));
  await until(() => expect(column('Running').querySelectorAll('button.rise')).toHaveLength(1));
  expect(risen()).toHaveLength(1);
  expect(risen()[0]).toContain('Mover');
  await until(() => expect(risen()).toEqual([]), 15_000);
  expect(has('Running', 'Mover')).toBe(true);
});

test('a card that comes to need you rises in Needs you (AC1)', async () => {
  const { worker } = await open(RUNNING);
  worker.set(ASKING);
  worker.send('board', ASKING);
  await until(() => expect(tidy(needs().textContent)).toContain('Mover'));
  await until(() => expect(needs().querySelectorAll('article.rise')).toHaveLength(1));
});

test('after the stream is lost and back, the board is right and no card rises (AC5)', async () => {
  const { worker } = await open(WAITING);
  worker.drop(true);
  worker.set(RUNNING);
  await wait(1_500);
  worker.allow();
  await until(() => expect(worker.streams()).toBe(1), 60_000);
  await until(() => expect(has('Running', 'Mover')).toBe(true));
  await wait(300);
  expect(risen()).toEqual([]);
  // The next move rises as ever.
  worker.set(WAITING);
  worker.send('board', WAITING);
  await until(() => expect(column('Up next').querySelectorAll('button.rise')).toHaveLength(1));
});

test('a new address of the worker is followed at once, and closing the window ends the stream (AC5)', async () => {
  const { worker, unmount } = await open(WAITING);
  const next = await standIn(RUNNING);
  window.location.hash = next.ready;
  await until(() => expect(next.streams(), 'the new address has the stream').toBe(1), 3_000);
  await until(() => expect(worker.streams(), 'the old one is closed').toBe(0));
  next.send('board', ASKING);
  await until(() => expect(tidy(needs().textContent)).toContain('Which way?'));
  unmount();
  await until(() => expect(next.streams()).toBe(0));
});

const toFocus = () => fireEvent.click(page.getByRole('button', { name: 'Focus' }));
const since = () => tidy(one('main section[aria-label="Since you left"]').textContent);
const happened = (text: string) => ({ ts: '2026-12-15T10:00:00Z', project: 'shop', fid: 'mover', kind: 'done', text });

test.each(['board', 'feature', 'detail'])('Since you left is read again after a %s event (AC2)', async (name) => {
  const { worker } = await open(RUNNING);
  worker.setEvents([happened('Mover: story 1 committed')]);
  toFocus();
  await until(() => expect(since()).toContain('story 1 committed'));
  worker.setEvents([happened('Mover: story 2 committed'), happened('Mover: story 1 committed')]);
  worker.set(ASKING);
  const boardAsked = worker.boardAsked();
  worker.send(name, name === 'board' ? ASKING : { project: 'shop', fid: 'mover', column: 'needsYou', card: moving('running') });
  await until(() => expect(since()).toContain('story 2 committed'));
  if (name === 'detail') {
    await wait(600);
    expect(worker.boardAsked(), 'a detail event asks for no board').toBe(boardAsked);
  }
});

test('events that come faster than the activity answers do not keep the list from updating (AC2)', async () => {
  const { worker } = await open(RUNNING);
  worker.setEvents([happened('Mover: story 1 committed')]);
  toFocus();
  await until(() => expect(since()).toContain('story 1 committed'));
  worker.delayActivity(600);
  worker.setEvents([happened('Mover: story 2 committed')]);
  const sending = setInterval(
    () => worker.send('feature', { project: 'shop', fid: 'mover', column: 'running', card: moving('running') }), 150,
  );
  try {
    await until(() => expect(since()).toContain('story 2 committed'), 4_000);
    expect(worker.activityMostAtOnce(), 'one request at a time').toBe(1);
  } finally {
    clearInterval(sending);
  }
});

test('Since you left is asked again when a request is never answered (carried from story 7)', async () => {
  const { worker } = await open(RUNNING);
  worker.setEvents([happened('Mover: story 1 committed')]);
  worker.hangActivity(true);
  toFocus();
  await until(() => expect(worker.activityAsked(), 'the first request is on its way').toBe(1));
  worker.hangActivity(false);
  worker.send('detail', { project: 'shop', fid: 'mover' });
  // Timing is the criterion: the time limit of a request, at most 30 s, then it is asked again.
  await until(() => expect(since()).toContain('story 1 committed'), 40_000);
  expect(worker.activityAsked()).toBeGreaterThan(1);
  // It waits out a request's own time limit, 15 s.
}, 60_000);

test('a stream that never gave a board: Reconnecting from its first failure, and Since you left is read again (AC5)', async () => {
  const worker = await standIn(RUNNING);
  worker.setEvents([happened('Mover: story 1 committed')]);
  worker.hold();
  window.location.hash = worker.ready;
  render(createElement(App));
  await until(() => expect(page.queryByRole('region', { name: 'Board' })).not.toBeNull(), 10_000);
  await wait(500);
  expect(headerWord('Live') + headerWord('Reconnecting'), 'no word before any failure').toBe(0);

  worker.drop(true);
  await until(() => expect(headerWord('Reconnecting'), header()).toBeGreaterThan(0));
  expect(headerWord('Live')).toBe(0);
  expect(cardsIn('Running'), 'the board asked for stays').toHaveLength(2);
  toFocus();
  await until(() => expect(since()).toContain('story 1 committed'));
  worker.setEvents([happened('Mover: story 2 committed')]);
  await until(() => expect(since()).toContain('story 2 committed'), 20_000);

  worker.allow();
  await until(() => expect(headerWord('Live'), header()).toBeGreaterThan(0), 60_000);
  expect(headerWord('Reconnecting')).toBe(0);
});

const moverIn = (title: string) => {
  const found = cardsIn(title).find((b) => tidy(b.textContent).includes('Mover'));
  expect(found, `Mover in ${title}`).toBeDefined();
  return found!;
};

test.each([
  ['another screen', () => { toFocus(); fireEvent.click(page.getByRole('button', { name: 'Board' })); }],
  ['another project filter', () => fireEvent.click(
    Array.from(one('nav[aria-label="Projects"]').querySelectorAll('button')).find((b) => b.textContent?.includes('shop'))!,
  )],
] as const)('a marked card drawn again for %s keeps its outline and does not rise (AC1)', async (_name, change) => {
  const { worker } = await open(WAITING);
  worker.set(RUNNING);
  worker.send('board', RUNNING);
  await until(() => expect(moverIn('Running').classList).toContain('rise'));
  change();
  expect(Array.from(moverIn('Running').classList)).toContain('is-moved');
  expect(Array.from(moverIn('Running').classList)).not.toContain('rise');
});

test('a focused card that changes column keeps the keyboard (AC2)', async () => {
  const { worker } = await open(WAITING);
  moverIn('Up next').focus();
  expect(document.activeElement).toBe(moverIn('Up next'));
  worker.set(RUNNING);
  worker.send('board', RUNNING);
  await until(() => expect(has('Running', 'Mover')).toBe(true));
  expect(document.activeElement).toBe(moverIn('Running'));
});

test('scroll and keyboard focus come back with the board after a lost connection (AC5)', async () => {
  // jsdom does not scroll: the position is stood in for.
  let scrollY = 0;
  const scrollTo = vi.fn();
  const own = { y: Object.getOwnPropertyDescriptor(window, 'scrollY')!, to: window.scrollTo };
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollY });
  window.scrollTo = scrollTo;
  try {
    const { worker } = await open(RUNNING);
    moverIn('Running').focus();
    scrollY = 300;
    fireEvent.scroll(window);
    worker.drop(true);
    await until(() => expect(page.queryByRole('region', { name: 'Board' })).toBeNull(), 10_000);
    // What a shorter page does to the position.
    scrollY = 0;
    fireEvent.scroll(window);
    worker.allow();
    await until(() => expect(page.queryByRole('region', { name: 'Board' })).not.toBeNull(), 60_000);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 300);
    expect(document.activeElement).toBe(moverIn('Running'));
  } finally {
    Object.defineProperty(window, 'scrollY', own.y);
    window.scrollTo = own.to;
  }
});

const asking = (fid: string, title: string, question: string) => card('shop', fid, title, {
  lane: 'running', dot: 'ask', need: { kind: 'question', text: question, body: 'Body', answers: [] },
});

test('what was said after a move stays as said when the board changes by itself (AC2)', async () => {
  const first = asking('a', 'Alpha', 'Alpha question?');
  const second = asking('b', 'Beta', 'Beta question?');
  const { worker } = await open(board({ needsYou: [first, second] }));
  toFocus();
  const decision = () => one('main section[aria-label="Decision"]');
  const said = () => tidy(one('main [role="status"].sr-only').textContent);
  await until(() => expect(tidy(decision().textContent)).toContain('1 of 2'));
  fireEvent.click(one('button[aria-label="Next decision"]', decision()));
  expect(said()).toBe('2 of 2. Question, shop · Beta. Beta question?');
  // Beta moves to the first place and asks something else; nobody pressed anything.
  const changed = board({ needsYou: [asking('b', 'Beta', 'A newer question?'), first] });
  worker.set(changed);
  worker.send('board', changed);
  await until(() => expect(tidy(one('h2', decision()).textContent)).toBe('A newer question?'));
  expect(tidy(decision().textContent)).toContain('1 of 2');
  expect(said()).toBe('2 of 2. Question, shop · Beta. Beta question?');
});

test('while the stream is lost no old card is shown, even if the worker still answers (AC5)', async () => {
  const { worker } = await open(RUNNING);
  // What a person can see: a hidden screen has no role.
  const boardInSight = () => page.queryByRole('region', { name: 'Board' });
  const cardsInSight = () => page.queryAllByRole('button', { name: /Mover|Stayer/ }).length;
  const message = () => Array.from(document.querySelectorAll('main .connection-word:not(.sr-only)'), (e) => tidy(e.textContent));
  expect(boardInSight()).not.toBeNull();
  expect(cardsInSight()).toBe(2);
  expect(message()).toEqual([]);

  worker.drop(true);
  await until(() => expect(message()).toEqual(['Reconnecting']), 10_000);
  expect((await fetch(`${worker.address}/api/health`)).status, 'the worker still answers').toBe(200);
  // Longer than the page's own health check takes to come round again.
  await wait(2_500);
  expect(message()).toEqual(['Reconnecting']);
  expect(boardInSight()).toBeNull();
  expect(cardsInSight()).toBe(0);
  // Nor on Focus.
  toFocus();
  expect(page.queryByRole('region', { name: 'Running' })).toBeNull();
  expect(cardsInSight()).toBe(0);

  worker.allow();
  await until(() => expect(page.queryByRole('region', { name: 'Running' })).not.toBeNull(), 60_000);
  expect(message()).toEqual([]);
  expect(cardsInSight()).toBeGreaterThan(0);
});
