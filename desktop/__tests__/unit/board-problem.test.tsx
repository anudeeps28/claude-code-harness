// An answer that is not a board this app understands: the window says so and asks again.
import { cleanup, render, screen as page, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, test } from 'vitest';
import { App } from '../../lib/renderer/App.js';
import { board, boardWorker, card, cardIn, tidy } from './support/board-worker.js';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  cleanup();
  await close?.();
  close = undefined;
  window.location.hash = '';
});

async function openOn(first: unknown, later?: unknown) {
  const worker = await boardWorker(first, later);
  close = worker.close;
  window.location.hash = worker.ready;
  render(createElement(App));
}

const PROBLEM = "The board cannot be read. Trying again. the worker's answer is not a board this app understands";
const shown = () => tidy(document.body.textContent);
const theBoard = () => page.queryByRole('region', { name: 'Board' });

test('an answer that is no board is said, and asked again (AC9)', async () => {
  const good = board({ running: [card('billing', 'r1', 'Feature r1', { lane: 'running' })] });
  await openOn({ hello: 'not a board' }, good);
  await waitFor(() => expect(shown()).toContain(PROBLEM), { timeout: 10_000 });
  expect(theBoard()).toBeNull();
  // The next request comes 2 s later.
  await waitFor(() => expect(theBoard()).not.toBeNull(), { timeout: 10_000 });
  cardIn('Running', 'Feature r1');
  expect(shown()).not.toContain('cannot be read');
  // Two waits of up to 10 s, and the app's start before them.
}, 30_000);

// The card without one of its fields, as a worker of another version could send it.
function without(field: string): Record<string, unknown> & { project: string; fid: string; title: string } {
  const { [field]: _, ...rest } = card('billing', 'old', 'Feature old', { dot: 'ask' });
  return rest as ReturnType<typeof without>;
}

test.each([
  ['need', 'needsYou'], ['waitsOn', 'upNext'],
] as const)('a card with no "%s" field makes the answer no board (AC9)', async (field, column) => {
  await openOn(board({ [column]: [without(field)] }));
  await waitFor(() => expect(shown()).toContain(PROBLEM), { timeout: 5_000 });
  expect(theBoard()).toBeNull();
});
