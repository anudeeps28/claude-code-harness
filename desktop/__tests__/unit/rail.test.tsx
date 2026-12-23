// The project rail: a row per project, and what choosing one filters.
import { cleanup, fireEvent, screen as page, waitFor } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import {
  board, card, cardsIn, column, counts, needs, one, openBoard, project, tidy,
} from './support/board-worker.js';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  cleanup();
  await close?.();
  close = undefined;
  window.location.hash = '';
});

const asks = card('billing', 'asks', 'Asking feature', { lane: 'running', dot: 'ask', need: {
  kind: 'question', text: 'Which?', body: '1 of 1 open question', answers: [],
} });
const data = board({
  projects: [
    project('billing', 'ask', 17, counts(1, 0, 2, 0, 0)),
    project('docs', 'stuck', 23, counts(1, 1, 1, 1, 1)),
  ],
  all: { dot: 'stuck', open: 40, counts: counts(2, 1, 3, 1, 1) },
  slots: { inUse: 3, total: 5 },
  needsYou: [asks, card('docs', 'hang', 'Hanging feature', { lane: 'running', dot: 'stuck', need: {
    kind: 'stuck', text: 'Stuck.', body: 'Stuck', answers: [],
  } })],
  upNext: [card('docs', 'next', 'Next feature')],
  running: [card('billing', 'run', 'Running feature', { lane: 'running', dot: 'live' })],
  inPr: [card('docs', 'pr', 'Shipped feature', { lane: 'inPr', dot: 'pr' })],
  merged: [card('docs', 'old', 'Merged feature', { lane: 'merged', dot: 'done' })],
});

const rail = () => one('nav[aria-label="Projects"]');
function row(name: string): HTMLButtonElement {
  const found = Array.from(rail().querySelectorAll('button')).filter((b) => tidy(b.textContent).includes(name));
  expect(found.length, `one row ${name}`).toBe(1);
  return found[0]!;
}

function expectRow(name: string, dot: string, open: string): void {
  const found = row(name);
  expect(found.querySelectorAll(`.dot-${dot}`), `${name}: its worst dot`).toHaveLength(1);
  expect(found.querySelectorAll('.dot'), `${name}: one dot`).toHaveLength(1);
  expect(Array.from(found.querySelectorAll('*')).map((e) => tidy(e.textContent)), `${name}: its open count`).toContain(open);
}

const titles = () => ['Up next', 'Running', 'In PR', 'Merged'].map((c) => cardsIn(c).map((b) =>
  ['Asking', 'Hanging', 'Next', 'Running', 'Shipped', 'Merged'].find((w) => tidy(b.textContent).includes(`${w} feature`))).sort());
const summary = (text: string) => expect(page.queryByText(text), text).not.toBeNull();
const scope = () => page.getByRole('heading', { level: 1 }).textContent;
const pill = () => tidy(one('header').textContent);

test('a row per project with its worst dot and open count, and a click filters everything (AC2)', async () => {
  const view = await openBoard(data);
  close = view.worker.close;
  expectRow('All projects', 'stuck', '40');
  expectRow('billing', 'needs', '17');
  expectRow('docs', 'stuck', '23');
  expect(row('All projects').getAttribute('aria-current')).toBe('true');

  const everything = () => {
    expect(scope()).toBe('All projects');
    summary('3 running · 2 need you · 1 up next · 1 in PR');
    expect(needs().querySelectorAll('article')).toHaveLength(2);
    expect(titles()).toEqual([['Next'], ['Asking', 'Hanging', 'Running'], ['Shipped'], ['Merged']]);
  };
  everything();

  fireEvent.click(row('billing'));
  expect(row('billing').getAttribute('aria-current')).toBe('true');
  expect(row('All projects').getAttribute('aria-current')).not.toBe('true');
  expect(scope()).toBe('billing');
  summary('2 running · 1 need you · 0 up next · 0 in PR');
  expect(needs().querySelectorAll('article')).toHaveLength(1);
  expect(tidy(needs().textContent)).toContain('Asking feature');
  expect(titles()).toEqual([[], ['Asking', 'Running'], [], []]);
  expect(tidy(column('Running').textContent), 'slots stay machine-wide').toContain('3 of 5 slots in use');
  expect(pill(), 'the header counts every project').toContain('2 need you');

  fireEvent.click(row('All projects'));
  everything();
});

test('while the worker does not answer no dot, count, pill or card of the board shows (AC9)', async () => {
  const view = await openBoard(data);
  close = view.worker.close;
  expectRow('billing', 'needs', '17');
  expect(pill()).toContain('2 need you');

  await view.worker.close();
  window.location.hash = 'state=reconnecting&reason=crashed';
  await waitFor(() => expect(tidy(one('main').textContent)).toContain('Reconnecting'), { timeout: 10_000 });
  expect(rail().querySelectorAll('.dot')).toHaveLength(0);
  expect(tidy(rail().textContent)).not.toMatch(/\d/);
  expect(pill()).not.toMatch(/need you|All clear/);
  const shown = Array.from(document.querySelectorAll('main section[aria-label="Board"], main section[aria-label="Needs you"]'))
    .filter((e) => e.closest('[hidden]') === null);
  expect(shown).toHaveLength(0);
});
