// The Parked row below the four columns, and what the title row says of it (story 6jFMvcrqW9R5jr3R). The words are
// those of the owner's decision and of the approved picture.
import { cleanup, fireEvent, screen as page, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  board, type BoardData, card, column, counts, openBoard, type Presses, project, tidy,
} from './support/board-worker.js';

let close: (() => Promise<void>) | undefined;
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  await close?.();
  close = undefined;
  window.location.hash = '';
});

async function open(data: BoardData, presses?: Presses) {
  const view = await openBoard(board(data), undefined, presses);
  close = view.worker.close;
}

const stories = (done: number, all: number) =>
  Array.from({ length: all }, (_, i) => ({ sid: `s${i}`, bar: i < done ? 'done' : 'empty' }));

const parked = (name: string, fid: string, title: string, line: string, more: Record<string, unknown> = {}) =>
  card(name, fid, title, { lane: 'parked', control: 'parked', status: line, line, ...more });

const filters = parked('web-shop', 'filters', 'Search filters', 'Parked by you · 3 of 5 stories done', { stories: stories(3, 5) });

const row = () => page.queryByRole('region', { name: 'Parked' });

// The smallest part of the row that holds the title and says it is parked, with its Resume.
function entry(title: string): HTMLElement {
  const region = row();
  expect(region, 'the Parked row').not.toBeNull();
  const found = within(region!).getAllByRole('button', { name: 'Resume' }).flatMap((button) => {
    let at: HTMLElement = button;
    while (at !== region && !tidy(at.textContent).includes('Parked by you')) at = at.parentElement!;
    return tidy(at.textContent).includes(title) ? [at] : [];
  });
  expect(found, `one entry "${title}"`).toHaveLength(1);
  return found[0]!;
}

const two = counts(0, 0, 0, 0, 0, 1);
const none = counts(0, 0, 0, 0, 0, 0);
const SHOPS = [project('web-shop', 'hollow', 1, two), project('billing', 'done', 0, none)];
const rail = (name: string) => within(page.getByRole('navigation', { name: 'Projects' }))
  .getAllByRole('button').find((b) => tidy(b.textContent).includes(name))!;

test('the row is there only while something is parked (AC6)', async () => {
  await open({ projects: SHOPS, all: { dot: 'hollow', open: 1, counts: two }, parked: [filters] });
  const region = row();
  expect(region, 'the Parked row').not.toBeNull();
  const columns = page.getByRole('region', { name: 'Board' });
  expect(columns.compareDocumentPosition(region!) & Node.DOCUMENT_POSITION_FOLLOWING, 'below the columns').not.toBe(0);
  expect(tidy(columns.textContent)).not.toContain('Search filters');
  fireEvent.click(rail('billing'));
  expect(row(), 'nothing is parked in the chosen project').toBeNull();
  expect(page.queryByText('Parked', { exact: true })).toBeNull();
  fireEvent.click(rail('web-shop'));
  entry('Search filters');
});

test('with nothing parked there is no row and no empty title (AC6)', async () => {
  await open({ upNext: [card('web-shop', 'ready', 'Team invites')] });
  expect(tidy(column('Up next').textContent), 'companion: the board is drawn').toContain('Team invites');
  expect(row()).toBeNull();
  expect(page.queryByText('Parked', { exact: true })).toBeNull();
});

test('an entry says how many stories are done (AC7)', async () => {
  const noPlan = parked('billing', 'export', 'Export to PDF', 'Parked by you · no plan yet');
  await open({ parked: [filters, noPlan] });
  const first = entry('Search filters');
  expect(tidy(first.textContent)).toContain('web-shop');
  expect(tidy(first.textContent)).toContain('Parked by you · 3 of 5 stories done');
  expect(within(first).getByRole('img', { name: '3 of 5 stories done' }).children).toHaveLength(5);
  expect(within(first).getByRole('button', { name: 'Resume' }).getAttribute('aria-disabled')).not.toBe('true');
  expect(tidy(entry('Export to PDF').textContent)).toContain('Parked by you · no plan yet');
});

test('a refused Resume says why beside the button, and the entry stays (AC9)', async () => {
  const posted: string[] = [];
  await open({ parked: [filters] }, { posted, refusal: 'sample: a terminal is working on it' });
  fireEvent.click(within(entry('Search filters')).getByRole('button', { name: 'Resume' }));
  await waitFor(() => expect(tidy(within(entry('Search filters')).queryByRole('alert')?.textContent))
    .toBe('sample: a terminal is working on it'));
  expect(posted).toEqual(['/api/features/web-shop/filters/resume']);
});

const running = (fid: string) => card('web-shop', fid, `Feature ${fid}`, { lane: 'running', dot: 'live' });
const waiting = (fid: string) => card('web-shop', fid, `Feature ${fid}`);
const summary = () => tidy(document.querySelector('main .title-row p')?.textContent);

test('the title row counts the parked ones (AC8)', async () => {
  const all = counts(1, 2, 2, 1, 0, 2);
  const none = counts(0, 0, 0, 0, 0, 0);
  await open({
    projects: [project('web-shop', 'ask', 7, all), project('billing', 'done', 0, none)],
    all: { dot: 'ask', open: 7, counts: all },
    needsYou: [card('web-shop', 'asks', 'Feature asks', { lane: 'running', dot: 'ask' })],
    running: [running('r1')], upNext: [waiting('u1'), waiting('u2')],
    inPr: [card('web-shop', 'p1', 'Feature p1', { lane: 'inPr', dot: 'pr' })],
    // One entry in the list and two by the worker's count: the worker's is said.
    parked: [filters], parkedCount: 2,
  });
  expect(summary()).toBe('2 running · 1 need you · 2 up next · 1 in PR · 2 parked');
  fireEvent.click(rail('billing'));
  expect(summary(), 'with nothing parked the last part is not there').toBe('0 running · 0 need you · 0 up next · 0 in PR');
});

test('a parked Feature with an open PR stays in In PR, with a Resume that works (AC9)', async () => {
  const posted: string[] = [];
  const words = 'PR #41 · Parked by you';
  const inPr = card('web-shop', 'filters', 'Search filters', {
    lane: 'inPr', dot: 'pr', control: 'parked', status: words, line: words,
  });
  await open({ inPr: [inPr] }, { posted });
  expect(tidy(column('In PR').textContent)).toContain(words);
  expect(row(), 'it is not in the Parked row').toBeNull();
  const buttons = page.getAllByRole('button', { name: 'Resume' });
  expect(buttons, 'one Resume').toHaveLength(1);
  expect(column('In PR').contains(buttons[0]!), 'on its card').toBe(true);
  fireEvent.click(buttons[0]!);
  await waitFor(() => expect(posted).toEqual(['/api/features/web-shop/filters/resume']));
});

test('a parked entry keeps the Pause of a Feature that started although it waits for this one (AC7)', async () => {
  const posted: string[] = [];
  const waitedFor = parked('web-shop', 'filters', 'Search filters', 'Dark mode has started already · Parked by you · 3 of 5 stories done', {
    started: [{ project: 'web-shop', fid: 'dark', title: 'Dark mode', canPause: true }],
  });
  await open({ parked: [waitedFor] }, { posted });
  const found = entry('Search filters');
  expect(within(found).getAllByRole('button').map((b) => tidy(b.textContent))).toEqual(['Search filters', 'Pause Dark mode', 'Resume']);
  fireEvent.click(within(found).getByRole('button', { name: 'Pause Dark mode' }));
  await waitFor(() => expect(posted).toEqual(['/api/features/web-shop/dark/pause']));
});

test('the number on a card of Up next is said in words (AC1)', async () => {
  await open({ upNext: [card('web-shop', 'ready', 'Team invites', { position: 2 })] });
  const [button] = within(column('Up next')).getAllByRole('button');
  const said = button!.cloneNode(true) as HTMLElement;
  said.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
  expect(tidy(said.textContent), 'what a screen reader is given').toContain('Number 2 in Up next');
  const drawn = button!.cloneNode(true) as HTMLElement;
  drawn.querySelectorAll('.sr-only').forEach((unseen) => unseen.remove());
  expect(tidy(drawn.querySelector('.board-card-position')?.textContent), 'what is drawn').toBe('2');
});
