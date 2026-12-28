// Which cards are marked as just moved, and for how long (4.4 s).
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useMarks } from '../../lib/renderer/board/moved.js';
import type { Board } from '../../lib/worker-client/index.js';
import { board, type BoardData, card } from './support/board-worker.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const of = (data: BoardData) => board(data) as unknown as Board;
const later = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

const one = (lane: 'upNext' | 'running', more: Record<string, unknown> = {}) => card('p', 'one', 'One', { lane, ...more });
const two = (lane: 'upNext' | 'running', more: Record<string, unknown> = {}) => card('p', 'two', 'Two', { lane, ...more });

const START = of({ upNext: [one('upNext'), two('upNext')] });
const ONE_RUNS = of({ upNext: [two('upNext')], running: [one('running')] });
const BOTH_RUN = of({ running: [one('running'), two('running')] });

function watch(first: Board | undefined) {
  const view = renderHook((shown: Board | undefined) => useMarks(shown, 'board').moved, { initialProps: first });
  return {
    marked: () => [...view.result.current].sort(),
    show: (next: Board | undefined) => view.rerender(next),
  };
}

test('a card that changes column is marked for 4.4 s; the first board marks nothing (AC1)', () => {
  const { marked, show } = watch(START);
  expect(marked()).toEqual([]);
  show(ONE_RUNS);
  expect(marked()).toEqual(['p/one']);
  later(4_399);
  expect(marked()).toEqual(['p/one']);
  later(1);
  expect(marked()).toEqual([]);
});

test('each card is marked for its own 4.4 s (AC1)', () => {
  const { marked, show } = watch(START);
  show(ONE_RUNS);
  later(3_000);
  show(BOTH_RUN);
  expect(marked()).toEqual(['p/one', 'p/two']);
  later(1_400);
  expect(marked()).toEqual(['p/two']);
  later(3_000);
  expect(marked()).toEqual([]);
});

test('entering and leaving Needs you marks a card; a change of words does not (AC1)', () => {
  const calm = of({ running: [one('running')] });
  const asking = of({ needsYou: [one('running', { dot: 'ask' })] });
  const { marked, show } = watch(calm);
  show(of({ running: [one('running', { line: 'Story 2 · writing tests', dot: 'live' })] }));
  expect(marked()).toEqual([]);
  show(asking);
  expect(marked()).toEqual(['p/one']);
  later(4_400);
  expect(marked()).toEqual([]);
  show(calm);
  expect(marked()).toEqual(['p/one']);
});

test('the first board after a lost connection marks nothing (AC5)', () => {
  const { marked, show } = watch(START);
  show(undefined);
  show(ONE_RUNS);
  expect(marked()).toEqual([]);
  show(BOTH_RUN);
  expect(marked(), 'and the next move is marked again').toEqual(['p/two']);
});

test('a card new to the board is marked; not on the first board or after a lost connection (AC1)', () => {
  const card3 = card('p', 'three', 'Three', { lane: 'upNext' });
  const card4 = card('p', 'four', 'Four', { lane: 'upNext' });
  const { marked, show } = watch(of({ upNext: [one('upNext')] }));
  expect(marked()).toEqual([]);
  show(of({ upNext: [one('upNext'), two('upNext')] }));
  expect(marked()).toEqual(['p/two']);
  later(4_400);
  expect(marked()).toEqual([]);
  show(undefined);
  show(of({ upNext: [one('upNext'), two('upNext'), card3] }));
  expect(marked()).toEqual([]);
  show(of({ upNext: [one('upNext'), two('upNext'), card3, card4] }));
  expect(marked()).toEqual(['p/four']);
});
