// The title row, the four columns and their cards. The words are DESIGN.md §4.1's and the prototype's.
import { cleanup, fireEvent, screen as page } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  addStyles, board, card, cardIn, cardsIn, column, counts, needs, one, openBoard, project, tidy,
} from './support/board-worker.js';

let close: (() => Promise<void>) | undefined;
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  await close?.();
  close = undefined;
  window.location.hash = '';
});

async function open(data: ReturnType<typeof board>) {
  const view = await openBoard(data);
  close = view.worker.close;
  return view;
}

const running = (fid: string, more: Record<string, unknown> = {}) =>
  card('billing', fid, `Feature ${fid}`, { lane: 'running', dot: 'live', line: 'Story 2 · writing code', ...more });

// Five running (one of them asking), three need you, four up next, two in PR.
function busy(slots: { inUse: number; total: number }) {
  const asks = running('asks', { dot: 'ask', line: 'Question on story 2' });
  const gate = card('billing', 'gate', 'Feature gate', { lane: 'upNext', dot: 'ask', line: 'Plan ready · 1 question open' });
  const stuck = card('billing', 'stuck', 'Feature stuck', { lane: 'running', dot: 'stuck', line: 'Stuck on story 2' });
  const all = counts(3, 4, 5, 2, 0);
  return board({
    projects: [project('billing', 'stuck', 11, all)],
    all: { dot: 'stuck', open: 11, counts: all },
    slots,
    needsYou: [asks, gate, stuck],
    upNext: ['u1', 'u2', 'u3'].map((fid) => card('billing', fid, `Feature ${fid}`)),
    running: ['r1', 'r2', 'r3'].map((fid) => running(fid)),
    inPr: ['p1', 'p2'].map((fid) => card('billing', fid, `Feature ${fid}`, { lane: 'inPr', dot: 'pr', line: 'PR #102' })),
  });
}

const header = () => tidy(one('header').textContent);
const countOf = (title: string) => Array.from(column(title).querySelectorAll('*'))
  .filter((e) => e.closest('button') === null && e.children.length === 0 && /^\d+$/.test(tidy(e.textContent)))
  .map((e) => tidy(e.textContent));

test('the title row counts (AC6)', async () => {
  await open(busy({ inUse: 5, total: 5 }));
  expect(page.getByRole('heading', { level: 1 }).textContent).toBe('All projects');
  expect(page.getByText('5 running · 3 need you · 4 up next · 2 in PR')).not.toBeNull();
  expect(header()).toContain('3 need you');
  expect(header()).not.toContain('All clear');
  // A feature that needs you is in Needs you and in its column, and counts in both.
  expect(cardsIn('Running')).toHaveLength(5);
  expect(countOf('Running')).toEqual(['5']);
  expect(cardsIn('Up next')).toHaveLength(4);
  expect(countOf('Up next')).toEqual(['4']);
  expect(needs().querySelectorAll('article')).toHaveLength(3);
  expect(tidy(needs().textContent)).toContain('Feature asks');
  cardIn('Running', 'Feature asks');
  cardIn('Running', 'Feature stuck');
  cardIn('Up next', 'Feature gate');
  expect(tidy(column('Running').textContent)).toContain('5 of 5 slots in use. One story at a time inside each');
});

test('the slots are the worker\'s count, also above the total (AC3)', async () => {
  await open(busy({ inUse: 6, total: 5 }));
  expect(tidy(column('Running').textContent)).toContain('6 of 5 slots in use. One story at a time inside each');
});

test("four columns with their hints, and each card with the worker's line (AC3)", async () => {
  await open(board({
    slots: { inUse: 2, total: 5 },
    running: [running('r1', { line: 'sample line the app cannot make up' })],
    merged: [card('billing', 'm1', 'Feature m1', { lane: 'merged', dot: 'done', line: 'Merged 2 h ago' })],
    completed: [card('billing', 'old', 'Feature old', { lane: 'completed', dot: 'done', line: 'Merged 3 d ago' })],
  }));
  const text = (title: string) => tidy(column(title).textContent);
  const columns = Array.from(one('main section[aria-label="Board"]').querySelectorAll('[aria-label]'))
    .map((e) => e.getAttribute('aria-label')).filter((label) => ['Up next', 'Running', 'In PR', 'Merged'].includes(label!));
  expect(columns, 'in the order work flows').toEqual(['Up next', 'Running', 'In PR', 'Merged']);
  expect(text('Up next')).toContain('In order. Hover one to see what it waits on');
  expect(text('Running')).toContain('2 of 5 slots in use. One story at a time inside each');
  expect(text('In PR')).toContain('Checked every 5 min until you merge');
  expect(text('Merged')).toContain('Moves to Completed after a day');
  expect(text('Up next')).toContain('Nothing queued.');
  expect(text('In PR')).toContain('No open PRs.');
  expect(text('Running')).not.toContain('Nothing running here.');
  const only = tidy(cardIn('Running', 'Feature r1').textContent);
  expect(only).toContain('billing');
  expect(only).toContain('sample line the app cannot make up');
  cardIn('Merged', 'Merged 2 h ago');
  expect(tidy(document.querySelector('main')!.textContent), 'a completed one has left the board').not.toContain('Feature old');
});

test('empty columns say so (AC3)', async () => {
  await open(board());
  expect(tidy(column('Running').textContent)).toContain('Nothing running here.');
  expect(tidy(column('Merged').textContent)).toContain('Nothing merged today.');
  expect(header()).toContain('All clear');
  expect(header()).not.toContain('need you');
});

// Each story's bar state is the worker's, in the plan's order.
const stories = (...bars: string[]) => bars.map((bar, i) => ({ sid: `s${i + 1}`, title: `Story ${i + 1}`, bar }));

test('a card shows one segment per story, also told in words (AC3)', async () => {
  const bars = ['done', 'done', 'question', 'stuck', 'empty'];
  await open(board({ running: [
    running('five', { stories: stories(...bars) }),
    running('other', { stories: stories('done', 'inProgress') }),
    running('bare', { stories: [] }),
  ] }));
  const shown = (words: string) => {
    const found = cardIn('Running', words);
    return {
      bars: Array.from(found.querySelectorAll('.bar-seg')).map((e) => e.getAttribute('data-bar')),
      label: Array.from(found.querySelectorAll('[aria-label*="stories done"]')).map((e) => e.getAttribute('aria-label')),
    };
  };
  expect(shown('Feature five').bars).toEqual(bars);
  expect(shown('Feature five').label).toEqual([expect.stringMatching(/^2 of 5 stories done/)]);
  expect(shown('Feature other').bars).toEqual(['done', 'inProgress']);
  expect(shown('Feature other').label).toEqual([expect.stringMatching(/^1 of 2 stories done/)]);
  expect(shown('Feature bare')).toEqual({ bars: [], label: [] });
});

test('compact and comfortable padding (AC7)', async () => {
  const remove = addStyles();
  try {
    await open(board({ running: [running('r1')] }));
    const found = cardIn('Running', 'Feature r1');
    const padding = () => {
      const style = getComputedStyle(found);
      return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft];
    };
    expect(document.documentElement.classList.contains('density-comfortable')).toBe(true);
    expect(padding(), 'comfortable').toEqual(['12px', '12px', '12px', '12px']);
    document.documentElement.classList.replace('density-comfortable', 'density-compact');
    expect(padding(), 'compact').toEqual(['9px', '10px', '9px', '10px']);
  } finally {
    remove();
  }
});

const HOSTILE = '<img src=x onerror="window.sample=1">';

test('a quiet run says so, and a title with HTML stays text (AC8)', async () => {
  const quiet = running('quiet', {
    line: 'No new step for 42 min', stale: true, readOnly: true, readOnlyReason: 'started in a terminal',
  });
  const hostile = card('billing', 'hostile', HOSTILE, { dot: 'ask', need: {
    kind: 'question', text: HOSTILE, body: '1 of 1 open question', answers: [{ id: 'a', label: HOSTILE, recommended: true }],
  } });
  await open(board({ running: [quiet], upNext: [running('own', { lane: 'upNext' })], needsYou: [hostile] }));
  const found = cardIn('Running', 'Feature quiet');
  expect(tidy(found.textContent)).toContain('No new step for 42 min');
  expect(found.getAttribute('title')).toBe('started in a terminal');
  expect(cardIn('Up next', 'Feature own').getAttribute('title') ?? '', 'a run of the app says nothing').not.toContain('terminal');
  expect(tidy(cardIn('Up next', HOSTILE).textContent)).toContain(HOSTILE);
  expect(tidy(needs().textContent)).toContain(HOSTILE);
  expect(document.querySelectorAll('main img'), 'no element was made of it').toHaveLength(0);
});

test('the pill goes to the Board, also when Focus is chosen (AC5)', async () => {
  await open(busy({ inUse: 5, total: 5 }));
  fireEvent.click(page.getByRole('button', { name: 'Focus' }));
  expect(page.queryByRole('region', { name: 'Needs you' }), 'companion: Focus has no Needs you').toBeNull();
  fireEvent.click(page.getByRole('button', { name: '3 need you' }));
  expect(page.queryByRole('region', { name: 'Needs you' })).not.toBeNull();
  expect(page.getByRole('button', { name: 'Board' }).getAttribute('aria-pressed')).toBe('true');
});

test('a click on a card says "Not available yet" until the pointer leaves (AC3)', async () => {
  await open(board({ running: [running('r1')] }));
  const found = cardIn('Running', 'Feature r1');
  expect(tidy(found.textContent)).not.toContain('available');
  fireEvent.click(found);
  expect(tidy(one('[role="status"]', found).textContent)).toBe('Not available yet');
  fireEvent.mouseLeave(found);
  expect(found.querySelector('[role="status"]')).toBeNull();
});

test('only the question\'s text has the question\'s weight, not its whole card (AC5)', async () => {
  const remove = addStyles();
  try {
    const need = (kind: string) => ({ kind, text: 'Sample text?', body: 'Sample body', answers: [] });
    await open(board({ needsYou: [
      card('billing', 'q', 'Asking', { dot: 'ask', need: need('question') }),
      card('billing', 'g', 'Gated', { dot: 'ask', need: need('planGate') }),
    ] }));
    const [asked, gated] = Array.from(needs().querySelectorAll('article')).map((e) => getComputedStyle(e));
    expect([asked!.fontWeight, asked!.lineHeight]).toEqual([gated!.fontWeight, gated!.lineHeight]);
    const words = getComputedStyle(page.getByText('Sample text?'));
    expect([words.fontWeight, words.lineHeight], 'the text keeps both').toEqual(['500', '24px']);
  } finally {
    remove();
  }
});
