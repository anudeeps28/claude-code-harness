// Pointing at a waiting card names the feature it waits on. Two features here have the same title.
import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { board, card, cardIn, one, openBoard, tidy } from './support/board-worker.js';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  cleanup();
  await close?.();
  close = undefined;
  window.location.hash = '';
});

test('hover and keyboard focus name the blocker and what it blocks (AC4)', async () => {
  const view = await openBoard(board({
    upNext: [
      card('billing', 'waits', 'Waiting feature', {
        line: 'Starts after Base feature is merged', waitsOn: { project: 'billing', fid: 'base', title: 'Base feature' },
      }),
      card('billing', 'twin', 'Base feature', { line: 'the twin in the queue' }),
    ],
    running: [card('billing', 'base', 'Base feature', { lane: 'running', line: 'the one waited on' })],
    // Another project's feature with the same id is not the one waited on.
    merged: [card('docs', 'base', 'Base feature', { lane: 'merged', line: 'the other project' })],
  }));
  close = view.worker.close;
  const waiting = () => cardIn('Up next', 'Waiting feature');
  const blocker = () => cardIn('Running', 'the one waited on');
  const others = () => [cardIn('Up next', 'the twin in the queue'), cardIn('Merged', 'the other project')];
  const words = (e: Element) => tidy(e.textContent);

  const named = (how: string) => {
    expect(words(blocker()), how).toContain('Blocks Waiting feature');
    expect(words(waiting()), how).toContain('Waiting on Base feature');
    for (const other of others()) expect(words(other), how).not.toMatch(/Blocks |Waiting on /);
  };
  const quiet = (how: string) => {
    for (const each of [waiting(), blocker(), ...others()]) expect(words(each), how).not.toMatch(/Blocks |Waiting on /);
  };

  quiet('before');
  fireEvent.mouseEnter(waiting());
  named('hover');
  fireEvent.mouseLeave(waiting());
  quiet('after hover');
  act(() => waiting().focus());
  expect(document.activeElement, 'the card takes the focus').toBe(waiting());
  named('focus');
  act(() => waiting().blur());
  quiet('after focus');
});

// The queue: two cards wait on the running one, and one card has nothing to do with them.
const queue = () => {
  const waits = { project: 'billing', fid: 'base', title: 'Base feature' };
  return board({
    upNext: [
      card('billing', 'one', 'Waiting feature', { line: 'Starts after Base feature is merged', waitsOn: waits }),
      card('billing', 'two', 'Second waiting', { line: 'Starts after Base feature is merged', waitsOn: waits }),
      card('billing', 'free', 'Free feature'),
    ],
    running: [card('billing', 'base', 'Base feature', { lane: 'running', line: 'the one waited on' })],
  });
};
const LABEL = /Blocks |Blocking |Waits on this|Waiting on /;

test('a hovered blocker names what it blocks, and each of those says it waits on this (AC4)', async () => {
  const view = await openBoard(queue());
  close = view.worker.close;
  const blocker = () => cardIn('Running', 'the one waited on');
  const words = (e: Element) => tidy(e.textContent);
  const linked = (how: string) => {
    expect(words(blocker()), how).toContain('Blocking Waiting feature, Second waiting');
    expect(words(cardIn('Up next', 'Waiting feature')), how).toContain('Waits on this');
    expect(words(cardIn('Up next', 'Second waiting')), how).toContain('Waits on this');
    expect(words(cardIn('Up next', 'Free feature')), how).not.toMatch(LABEL);
  };

  fireEvent.mouseEnter(blocker());
  linked('hover');
  fireEvent.mouseLeave(blocker());
  expect(words(one('main section[aria-label="Board"]'))).not.toMatch(LABEL);
  act(() => blocker().focus());
  linked('focus');
  act(() => blocker().blur());
  expect(words(one('main section[aria-label="Board"]'))).not.toMatch(LABEL);
});

test('a blocker with no card on the board is still named (AC4)', async () => {
  const view = await openBoard(board({ upNext: [
    card('billing', 'waits', 'Waiting feature', { waitsOn: { project: 'billing', fid: 'gone', title: 'Unlisted feature' } }),
    card('billing', 'free', 'Free feature'),
  ] }));
  close = view.worker.close;
  const waiting = () => cardIn('Up next', 'Waiting feature');
  fireEvent.mouseEnter(waiting());
  expect(tidy(waiting().textContent)).toContain('Waiting on Unlisted feature');
  expect(waiting().classList.contains('is-faded')).toBe(false);
  expect(cardIn('Up next', 'Free feature').classList.contains('is-faded')).toBe(true);
});

test('a card others wait on still says what it waits on, when that has no card on the board (AC4)', async () => {
  const view = await openBoard(board({ upNext: [
    card('billing', 'middle', 'Middle feature', { waitsOn: { project: 'billing', fid: 'gone', title: 'Unlisted feature' } }),
    card('billing', 'last', 'Last feature', { waitsOn: { project: 'billing', fid: 'middle', title: 'Middle feature' } }),
  ] }));
  close = view.worker.close;
  fireEvent.mouseEnter(cardIn('Up next', 'Middle feature'));
  expect(tidy(cardIn('Up next', 'Middle feature').textContent)).toContain('Waiting on Unlisted feature');
  expect(tidy(cardIn('Up next', 'Last feature').textContent)).toContain('Waits on this');
});

test('a card with no relation changes nothing on the board when hovered (AC4)', async () => {
  const view = await openBoard(queue());
  close = view.worker.close;
  const columns = one('main section[aria-label="Board"]');
  const before = columns.innerHTML;
  expect(before, 'companion: the cards are there').toContain('Free feature');
  fireEvent.mouseEnter(cardIn('Up next', 'Free feature'));
  expect(columns.innerHTML).toBe(before);
});
