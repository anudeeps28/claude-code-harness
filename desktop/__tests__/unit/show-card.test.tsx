// A click on a notification puts "card=<project>/<fid>" after the "#" of the page's address. The page then
// shows that card on the Board.
import { act, cleanup, fireEvent, render, screen as page, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { App } from '../../lib/renderer/App.js';
import { board, boardWorker, card, column, counts, needs, one, project, tidy } from './support/board-worker.js';
import { liveWorker } from './support/live-worker.js';

let close: (() => Promise<void>) | undefined;
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  await close?.();
  close = undefined;
  window.location.hash = '';
});

const waiting = card('shop', 'umbrellas', 'Pretend umbrella rental', { lane: 'running', dot: 'ask', need: {
  kind: 'question', text: 'Which colour?', body: '1 of 1 open question', answers: [], ids: ['shop/umbrellas/question:q1'],
} });
// Its need has been settled: it is only in its column.
const settled = card('shop', 'kites', 'Pretend kite shop', { lane: 'running', dot: 'live' });

const WORLD = board({
  projects: [
    project('shop', 'ask', 2, counts(1, 0, 2, 0, 0)),
    project('other', 'done', 0, counts(0, 0, 0, 0, 0)),
  ],
  all: { dot: 'ask', open: 2, counts: counts(1, 0, 2, 0, 0) },
  needsYou: [waiting],
  running: [settled],
});

const until = (check: () => void, timeout = 5_000) => waitFor(check, { timeout });
// Timing is the criterion: how long the outline stays.
const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));

// The app on Focus, filtered to the project that holds neither Feature.
async function elsewhere(): Promise<(name: string) => void> {
  const worker = await boardWorker(WORLD);
  close = worker.close;
  window.location.hash = worker.ready;
  render(createElement(App));
  await until(() => expect(page.queryByRole('region', { name: 'Board' })).not.toBeNull(), 10_000);
  fireEvent.click(within(page.getByRole('navigation', { name: 'Projects' })).getByRole('button', { name: /other/ }));
  fireEvent.click(page.getByRole('button', { name: 'Focus' }));
  expect(page.queryByRole('region', { name: 'Board' }), 'companion: Focus is in front').toBeNull();
  return (name) => {
    act(() => { window.location.hash = `${worker.ready}&card=${encodeURIComponent(name)}`; });
  };
}

const onBoard = () => expect(page.queryByRole('region', { name: 'Board' }), 'the Board is in front').not.toBeNull();
const chosen = () => tidy(one('nav[aria-label="Projects"] [aria-current="true"]').textContent);
const outlined = () => Array.from(document.querySelectorAll('main .is-moved'), (e) => tidy(e.textContent));

test('filter, settled need and unknown card: a card the filter hides is shown, focused and outlined for 4.4 s (AC2)', async () => {
  const click = await elsewhere();
  click('shop/umbrellas');
  await until(onBoard);
  expect(chosen()).toContain('All projects');
  const found = one('article', needs());
  await until(() => expect(found.contains(document.activeElement), 'the card has the keyboard').toBe(true));
  expect(found.classList.contains('is-moved'), 'the blue outline').toBe(true);
  await wait(3_000);
  expect(found.classList.contains('is-moved'), 'still outlined after 3 s').toBe(true);
  await until(() => expect(found.classList.contains('is-moved')).toBe(false), 4_000);
});

test('filter, settled need and unknown card: a need settled meanwhile shows the card in its column (AC2)', async () => {
  const click = await elsewhere();
  click('shop/kites');
  await until(onBoard);
  expect(chosen()).toContain('All projects');
  const found = Array.from(column('Running').querySelectorAll('button'))
    .find((b) => tidy(b.textContent).includes('Pretend kite shop'))!;
  await until(() => expect(document.activeElement).toBe(found));
  expect(outlined()).toHaveLength(1);
  expect(outlined()[0]).toContain('Pretend kite shop');
});

test('filter, settled need and unknown card: an unknown card opens the Board (AC2)', async () => {
  const click = await elsewhere();
  click('shop/nothing');
  await until(onBoard);
  expect(needs().querySelectorAll('article').length + column('Running').querySelectorAll('button').length,
    'companion: the board has its cards').toBeGreaterThan(0);
  expect(outlined()).toEqual([]);
});

test('a card with a name the board does not have, however written, opens the Board (AC2)', async () => {
  const click = await elsewhere();
  click('shop/no such "card"? <b>');
  await until(onBoard);
  expect(chosen()).toContain('All projects');
  expect(outlined()).toEqual([]);
});

// The app on the Board after a click on the umbrellas' notification, its outline over.
async function afterClick() {
  const click = await elsewhere();
  click('shop/umbrellas');
  await until(onBoard);
  const found = () => one('article', needs());
  await until(() => expect(found().contains(document.activeElement), 'the first click').toBe(true));
  await until(() => expect(found().classList.contains('is-moved')).toBe(false), 7_000);
  return { click, found };
}

// What Electron writes when no card was clicked.
const plain = () => window.location.hash.slice(1).replace(/&card=[^&]*/, '');
const toldWithoutCard = (address: string) => act(async () => {
  window.location.hash = address;
  // The page hears of a change of address a turn later.
  await new Promise((done) => setTimeout(done, 50));
});

test('a second click for the same card shows it again (AC2)', async () => {
  const { click, found } = await afterClick();
  fireEvent.click(page.getByRole('button', { name: 'Focus' }));
  expect(page.queryByRole('region', { name: 'Board' }), 'companion: Focus is in front').toBeNull();
  await toldWithoutCard(plain());
  click('shop/umbrellas');
  await until(onBoard);
  await until(() => expect(found().contains(document.activeElement), 'the card has the keyboard again').toBe(true));
  expect(found().classList.contains('is-moved'), 'the blue outline again').toBe(true);
});

test('after a click, neither a reload of the page nor a worker restart jumps back to the card (AC2)', async () => {
  const { found } = await afterClick();
  const still = () => {
    expect(found().contains(document.activeElement), 'the card is not focused again').toBe(false);
    expect(outlined(), 'nothing is outlined').toEqual([]);
  };

  // A reload: the page starts again on whatever its address now is.
  cleanup();
  render(createElement(App));
  await until(onBoard, 10_000);
  await wait(1_000);
  still();

  // The worker restarts: Electron says so, and then where it is, with no card.
  const ready = plain();
  await toldWithoutCard('state=reconnecting');
  await toldWithoutCard(ready);
  await until(() => expect(needs().querySelectorAll('article')).toHaveLength(1), 10_000);
  await wait(1_000);
  still();
});

const calm = card('shop', 'umbrellas', 'Pretend umbrella rental', { lane: 'running', dot: 'live' });
// The boards before and after the umbrellas ask.
const CALM = board({ ...WORLD, needsYou: [], running: [calm, settled] });
const ASKING = board({ ...WORLD, needsYou: [waiting], running: [settled] });
const inRunning = () => Array.from(column('Running').querySelectorAll('button'))
  .find((b) => tidy(b.textContent).includes('Pretend umbrella rental'))!;

// The app on that board after a click on the umbrellas' notification, before the next board has come.
async function clickedOver(first: typeof CALM) {
  const worker = await liveWorker(first);
  close = worker.close;
  window.location.hash = worker.ready;
  render(createElement(App));
  await until(onBoard, 10_000);
  await until(() => expect(worker.streams()).toBe(1));
  act(() => { window.location.hash = `${worker.ready}&card=${encodeURIComponent('shop/umbrellas')}`; });
  return (next: typeof CALM) => {
    worker.set(next);
    worker.send('board', next);
  };
}

test('a click before the board has the need: the Needs-you card gets the keyboard once it comes (AC2)', async () => {
  const send = await clickedOver(CALM);
  await until(() => expect(document.activeElement, 'companion: shown in its column first').toBe(inRunning()));
  send(ASKING);
  await until(() => expect(needs().querySelectorAll('article')).toHaveLength(1));
  const found = one('article', needs());
  await until(() => expect(found.contains(document.activeElement), 'the card has the keyboard').toBe(true), 1_000);
  expect(found.classList.contains('is-moved'), 'the blue outline').toBe(true);
});

test('a click just before the need is settled: the card in its column gets the keyboard (AC2)', async () => {
  const send = await clickedOver(ASKING);
  await until(() => expect(document.activeElement, 'companion: the Needs-you card first').toBe(one('article', needs())));
  send(CALM);
  await until(() => expect(needs().querySelectorAll('article')).toHaveLength(0));
  await until(() => expect(document.activeElement, 'the card has the keyboard').toBe(inRunning()), 1_000);
});

test('a need that comes after a click takes the keyboard from nothing the person went to (AC2)', async () => {
  const send = await clickedOver(CALM);
  await until(() => expect(document.activeElement, 'companion: the card had it').toBe(inRunning()));
  const theirs = page.getByRole('button', { name: 'Focus' });
  act(() => theirs.focus());
  send(ASKING);
  await until(() => expect(needs().querySelectorAll('article'), 'companion: the need came').toHaveLength(1));
  await wait(300);
  expect(document.activeElement).toBe(theirs);
});
