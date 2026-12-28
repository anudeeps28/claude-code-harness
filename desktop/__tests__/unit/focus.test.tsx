// Home · Focus: the headline, one decision at a time, what is running and what happened. The words are
// DESIGN.md §4.2's and the prototype's.
import { act, cleanup, fireEvent, screen as page, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  type Activity, board, boardWorker, card, counts, type EventData, one, openBoard, project, tidy,
} from './support/board-worker.js';

const zone = process.env['TZ'];
let closers: (() => Promise<void>)[] = [];
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  for (const close of closers) await close();
  closers = [];
  window.location.hash = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (zone === undefined) delete process.env['TZ'];
  else process.env['TZ'] = zone;
});

const until = (check: () => void) => waitFor(check, { timeout: 5_000 });

const headline = () => tidy(one('main h1').textContent);
const headlineIs = (words: string) => until(() => expect(headline()).toBe(words));

// The app on its Focus screen.
async function openFocus(data: ReturnType<typeof board>, activity?: Activity) {
  const view = await openBoard(data, activity);
  closers.push(view.worker.close);
  fireEvent.click(page.getByRole('button', { name: 'Focus' }));
  return view;
}

const decision = () => one('main section[aria-label="Decision"]');
const inDecision = () => tidy(decision().textContent);
const question = () => tidy(one('h2', decision()).textContent);
const position = () => Array.from(decision().querySelectorAll('*'))
  .filter((e) => e.children.length === 0 && / of /.test(e.textContent ?? '') && /^\d+ of \d+$/.test(tidy(e.textContent)))
  .map((e) => tidy(e.textContent));
const previous = () => fireEvent.click(one('button[aria-label="Previous decision"]', decision()));
const next = () => fireEvent.click(one('button[aria-label="Next decision"]', decision()));
const buttons = (within: Element) => Array.from(within.querySelectorAll('button'));

const answer = (id: string, label: string, recommended = false) => ({ id, label, recommended });
const need = (kind: string, text: string, body: string, answers: unknown[] = []) => ({ kind, text, body, answers });

const asking = (projectId: string, fid: string, title: string, lane = 'running') => card(projectId, fid, title, {
  lane, dot: 'ask', line: `Question on ${title}`,
  need: need('question', `Which way for ${title}?`, `Body of ${title}`, [answer('a', 'Top nav', true), answer('b', 'Settings')]),
});

const switcher = asking('billing', 'switcher', 'Team workspaces');
const gate = card('docs', 'gate', 'Versioned docs', {
  lane: 'upNext', dot: 'ask', line: 'Plan ready · 1 question open',
  need: need('planGate', 'The plan for Versioned docs is ready for you.', '5 stories, every spec line covered.'),
});
const stuck = card('docs', 'search', 'Search page', {
  lane: 'running', dot: 'stuck', line: 'Stuck on story 2',
  need: need('stuck', 'Search page is stuck on a missing test key.', 'SAMPLE_KEY is missing from .env.test.'),
});

// `needs` wait for you; two more features run in billing and one in docs.
function world(needs: readonly ReturnType<typeof card>[], slots = { inUse: 2, total: 5 }) {
  const stories = ['done', 'inProgress', 'empty'].map((bar, i) => ({ sid: `s${i}`, title: `Story ${i + 1}`, bar }));
  const running = [
    card('billing', 'usage', 'Usage pricing', { lane: 'running', dot: 'live', line: 'Story 2 · writing code', stories }),
    card('docs', 'export', 'CSV export', { lane: 'running', dot: 'live', line: 'Prove it · on the real app', stories }),
  ];
  const all = counts(needs.length, 1, 4, 0, 0);
  return board({
    projects: [project('billing', 'ask', 3, all), project('docs', 'stuck', 3, all), project('quiet', 'done', 1, all)],
    all: { dot: 'stuck', open: 7, counts: all },
    slots,
    needsYou: needs,
    running,
    upNext: [card('docs', 'later', 'Later feature')],
  });
}

test('three decisions, one at a time, all reached both ways (AC1)', async () => {
  await openFocus(world([switcher, gate, stuck]));
  await headlineIs('Three things need you. The rest is moving.');
  expect(document.querySelectorAll('main section[aria-label="Decision"]'), 'one decision').toHaveLength(1);
  expect(document.querySelector('main section[aria-label="Board"]:not([hidden])'), 'not the board').toBeNull();

  const shows = (words: readonly string[], at: string, asked: string) => {
    expect(question()).toBe(asked);
    expect(position()).toEqual([at]);
    for (const word of words) expect(inDecision()).toContain(word);
  };
  const first = () => shows(
    ['Question', 'billing · Team workspaces', 'Body of Team workspaces'], '1 of 3', 'Which way for Team workspaces?',
  );
  const second = () => shows(
    ['Plan gate', 'docs · Versioned docs', '5 stories, every spec line covered.'],
    '2 of 3', 'The plan for Versioned docs is ready for you.',
  );
  const third = () => shows(
    ['Stuck', 'docs · Search page', 'SAMPLE_KEY is missing from .env.test.'],
    '3 of 3', 'Search page is stuck on a missing test key.',
  );

  first();
  const answers = one('[role="group"][aria-label="Answers"]', decision());
  expect(buttons(answers).map((b) => tidy(b.textContent))).toEqual(['Top nav · recommended', 'Settings']);
  // What would answer or retry is there and cannot be used; what opens the run can.
  const labels = () => buttons(decision()).filter((b) => !b.hasAttribute('aria-label')).map((b) => [tidy(b.textContent), b.disabled]);
  expect(labels()).toEqual([['Top nav · recommended', true], ['Settings', true], ['Open chat', false]]);
  // The answer detail and its hint are a later Feature's.
  expect(document.querySelector('main')!.textContent).not.toContain('Point at an answer');

  next();
  second();
  expect(labels()).toEqual([['Review the plan', false]]);
  next();
  third();
  expect(labels()).toEqual([['I added it · retry', true], ['Park it, free the slot', false], ['Open', false]]);
  previous();
  second();
  previous();
  first();
});

test.each([
  [2, 'Two things need you. The rest is moving.'],
  [10, 'Ten things need you. The rest is moving.'],
  [11, '11 things need you. The rest is moving.'],
])('%i decisions: words up to ten, digits after (AC1)', async (count, words) => {
  const needs = Array.from({ length: count }, (_, i) => asking('billing', `f${i}`, `Feature ${i}`));
  await openFocus(world(needs));
  await headlineIs(words);
  expect(position()).toEqual([`1 of ${count}`]);
});

const running = () => one('main section[aria-label="Running"]');
const rows = () => buttons(running());
function row(name: string): HTMLButtonElement {
  const found = rows().filter((b) => tidy(b.textContent).includes(name));
  expect(found.length, `one Running row ${name}`).toBe(1);
  return found[0]!;
}

test('Running lists the running features with bars (AC2)', async () => {
  // Six of five: the heading is the worker's count of slots, not the number of rows.
  await openFocus(world([switcher, gate, stuck], { inUse: 6, total: 5 }));
  await until(() => expect(tidy(one('h2', running()).textContent)).toBe('Running · 6 of 5 slots'));
  // Running and asking, or stuck, is still running; the plan gate is up next.
  expect(rows()).toHaveLength(4);
  for (const [name, note, dot] of [
    ['Usage pricing', 'billing · Story 2 · writing code', 'working'],
    ['CSV export', 'docs · Prove it · on the real app', 'working'],
    ['Team workspaces', 'billing · Question on Team workspaces', 'needs'],
    ['Search page', 'docs · Stuck on story 2', 'stuck'],
  ] as const) {
    expect(tidy(row(name).textContent)).toContain(note);
    expect(row(name).querySelectorAll('.dot'), `${name}: one dot`).toHaveLength(1);
    expect(row(name).querySelectorAll(`.dot-${dot}`), `${name}: its dot`).toHaveLength(1);
  }
  const usage = row('Usage pricing');
  expect(one('[aria-label="1 of 3 stories done"]', usage).querySelectorAll('.bar-seg')).toHaveLength(3);
  expect(Array.from(usage.querySelectorAll('.bar-seg'), (e) => e.getAttribute('data-bar')))
    .toEqual(['done', 'inProgress', 'empty']);
  expect(tidy(running().textContent)).not.toContain('Later feature');
  expect(tidy(running().textContent)).not.toContain('Versioned docs');
});

test('a Running row asks the app to open that feature\'s run (AC2)', async () => {
  await openFocus(world([]));
  await until(() => expect(rows()).toHaveLength(2));
  fireEvent.click(row('CSV export'));
  const screen = one('main [data-screen]');
  expect(screen.getAttribute('data-screen')).toBe('run');
  expect(screen.getAttribute('data-run'), 'which run').toBe('docs/export');
});

const EMPTY = "Nothing is waiting on you. You'll get a ping when something comes up.";
const chooseProject = (name: string) => {
  const found = buttons(one('nav[aria-label="Projects"]')).filter((b) => tidy(b.textContent).includes(name));
  expect(found.length, `one row ${name}`).toBe(1);
  fireEvent.click(found[0]!);
};

test('none, one, first and last (AC4)', async () => {
  const view = await openFocus(world([switcher, gate, stuck]));
  await headlineIs('Three things need you. The rest is moving.');
  expect(tidy(document.querySelector('main')!.textContent)).not.toContain('Nothing is waiting on you');

  // Previous on the first goes to the last, next on the last to the first.
  previous();
  expect(position()).toEqual(['3 of 3']);
  expect(question()).toBe('Search page is stuck on a missing test key.');
  next();
  expect(position()).toEqual(['1 of 3']);
  expect(question()).toBe('Which way for Team workspaces?');

  // The list shrinks to one while the last of three is shown: the worker comes back with one.
  previous();
  expect(position()).toEqual(['3 of 3']);
  const smaller = await boardWorker(world([gate]));
  closers.push(smaller.close);
  window.location.hash = 'state=reconnecting';
  await until(() => expect(document.querySelector('.connection-box')).not.toBeNull());
  await view.worker.close();
  window.location.hash = smaller.ready;
  await headlineIs('One thing needs you. The rest is moving.');
  expect(position()).toEqual(['1 of 1']);
  expect(question()).toBe('The plan for Versioned docs is ready for you.');
  next();
  previous();
  expect(position()).toEqual(['1 of 1']);
  expect(question()).toBe('The plan for Versioned docs is ready for you.');
});

test('with nothing waiting it is all clear (AC4)', async () => {
  await openFocus(world([]));
  await headlineIs('All clear. Everything is moving.');
  expect(tidy(document.querySelector('main')!.textContent)).toContain(EMPTY);
  expect(document.querySelector('main section[aria-label="Decision"]')).toBeNull();
  expect(rows(), 'Running is still there').toHaveLength(2);
});

const event = (ts: string, projectId: string, kind: string, text: string): EventData =>
  ({ ts, project: projectId, fid: 'f', kind, text });

test('choosing a project filters Focus too (AC3, AC4)', async () => {
  const inAll = [event('2026-12-15T10:00:00Z', 'docs', 'done', 'Search page: story 2 committed')];
  // Older than the newest 8 of all projects, so only an answer for billing has it.
  const inBilling = [event('2026-12-14T10:00:00Z', 'billing', 'live', 'Usage pricing started story 2')];
  const more = asking('billing', 'more', 'Team invites');
  await openFocus(world([gate, switcher, more]), (id) => (id === 'billing' ? inBilling : id === null ? inAll : []));
  const since = () => tidy(one('main section[aria-label="Since you left"]').textContent);
  await headlineIs('Three things need you. The rest is moving.');
  await until(() => expect(since()).toContain('Search page: story 2 committed'));
  previous();
  expect(position()).toEqual(['3 of 3']);

  chooseProject('billing');
  await headlineIs('Two things need you. The rest is moving.');
  // A new choice starts at the first.
  expect(position()).toEqual(['1 of 2']);
  expect(question()).toBe('Which way for Team workspaces?');
  expect(rows().map((r) => tidy(r.textContent)).join(' ')).not.toContain('docs ·');
  expect(rows()).toHaveLength(3);
  await until(() => expect(since()).toContain('Usage pricing started story 2'));
  expect(since()).not.toContain('Search page');

  chooseProject('quiet');
  await headlineIs('All clear. Everything is moving.');
  expect(tidy(document.querySelector('main')!.textContent)).toContain(EMPTY);
  expect(rows()).toHaveLength(0);
  await until(() => expect(since()).not.toContain('Usage pricing'));

  chooseProject('All projects');
  await headlineIs('Three things need you. The rest is moving.');
  await until(() => expect(since()).toContain('Search page: story 2 committed'));
});

const eventRows = () => Array.from(one('main section[aria-label="Since you left"]').querySelectorAll('li'))
  .map((li) => tidy(Array.from(li.querySelectorAll('*')).filter((e) => e.children.length === 0 && !e.classList.contains('sr-only'))
    .map((e) => e.textContent).filter((t) => tidy(t) !== '').join(' | ')));

// A false clock: only the date is faked, so that waiting still works.
const todayIs = (ts: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(ts) });

// The worker's order, which is newest first, over two days.
const EVENTS = [
  event('2026-12-15T13:35:00Z', 'billing', 'pr', 'Usage pricing opened PR #101'),
  event('2026-12-15T04:28:00Z', 'docs', 'done', 'Search page: story 2 committed'),
  event('2026-12-14T23:05:00Z', 'docs', 'live', 'Search page started story 2'),
];

// The times are written as the prototype writes "9:58"; an earlier day is named before the time.
test('Since you left shows the worker\'s events in its order, each with its local time (AC3)', async () => {
  process.env['TZ'] = 'UTC';
  todayIs('2026-12-15T13:40:00Z');
  await openFocus(world([]), () => EVENTS);
  await until(() => expect(eventRows()).toEqual([
    'Usage pricing opened PR #101 | 13:35',
    'Search page: story 2 committed | 4:28',
    'Search page started story 2 | 14 Dec 23:05',
  ]));
  expect(tidy(one('h2', one('main section[aria-label="Since you left"]')).textContent)).toBe('Since you left');
});

test('the time is the local one, in a zone half an hour off (AC3)', async () => {
  process.env['TZ'] = 'Asia/Kolkata';
  todayIs('2026-12-15T13:40:00Z');
  expect(new Date('2026-12-15T13:35:00Z').getTimezoneOffset(), 'the zone is in force').toBe(-330);
  await openFocus(world([]), () => EVENTS);
  await until(() => expect(eventRows()).toEqual([
    'Usage pricing opened PR #101 | 19:05',
    'Search page: story 2 committed | 9:58',
    'Search page started story 2 | 4:35',
  ]));
});

test('titles, questions and event texts are shown as text, never as HTML (AC1, AC3)', async () => {
  const hostile = '<img src=x onerror=window.sample=1>';
  const card1 = card(hostile, 'evil', hostile, {
    lane: 'running', dot: 'ask', line: hostile, need: need('question', hostile, hostile, [answer('a', hostile)]),
  });
  await openFocus(world([card1]), () => [event('2026-12-15T10:00:00Z', 'docs', 'done', hostile)]);
  await headlineIs('One thing needs you. The rest is moving.');
  expect(question()).toBe(hostile);
  expect(inDecision()).toContain(`${hostile} · ${hostile}`);
  expect(tidy(row(`${hostile} · ${hostile}`).textContent)).toContain(hostile);
  await until(() => expect(eventRows()[0]).toContain(hostile));
  expect(document.querySelectorAll('main img')).toHaveLength(0);
});

// The worker goes and comes back with another board, which is how the board is read again.
async function comeBack(old: { close: () => Promise<void> }, data: ReturnType<typeof board>) {
  const next = await boardWorker(data);
  closers.push(next.close);
  window.location.hash = 'state=reconnecting';
  await until(() => expect(document.querySelector('.connection-box')).not.toBeNull());
  await old.close();
  window.location.hash = next.ready;
  await until(() => expect(document.querySelector('.connection-box')).toBeNull());
  await until(() => expect(document.querySelector('main section[aria-label="Decision"]')).not.toBeNull());
  return next;
}

const isAt = (at: string, asked: string) => until(() => {
  expect(position()).toEqual([at]);
  expect(question()).toBe(asked);
});

const GATE = 'The plan for Versioned docs is ready for you.';
const STUCK = 'Search page is stuck on a missing test key.';
const SWITCHER = 'Which way for Team workspaces?';

test('a move is said to a screen reader, the first draw is not (AC1)', async () => {
  await openFocus(world([switcher, gate, stuck]));
  await isAt('1 of 3', SWITCHER);
  const said = () => tidy(one('main [role="status"].sr-only').textContent);
  expect(said()).toBe('');
  next();
  expect(said()).toBe(`2 of 3. Plan gate, docs · Versioned docs. ${GATE}`);
  previous();
  expect(said()).toBe(`1 of 3. Question, billing · Team workspaces. ${SWITCHER}`);
});

test('the decision seen stays when the list shrinks and grows again (AC4)', async () => {
  const view = await openFocus(world([switcher, gate, stuck]));
  await isAt('1 of 3', SWITCHER);
  previous();
  await isAt('3 of 3', STUCK);
  // The one shown is gone: the only one left is shown, and is the one kept from then on.
  const smaller = await comeBack(view.worker, world([gate]));
  await isAt('1 of 1', GATE);
  await comeBack(smaller, world([switcher, gate, stuck]));
  await isAt('2 of 3', GATE);
});

test('a reordered list keeps the decision, at its new place (AC4)', async () => {
  const view = await openFocus(world([switcher, gate, stuck]));
  await isAt('1 of 3', SWITCHER);
  next();
  const reordered = await comeBack(view.worker, world([stuck, switcher, gate]));
  await isAt('3 of 3', GATE);
  // The new place is the one kept: once that decision is gone, the one now there is shown.
  await comeBack(reordered, world([stuck, switcher, asking('billing', 'more', 'Team invites')]));
  await isAt('3 of 3', 'Which way for Team invites?');
});

test('when the decision seen is gone, the one at the nearest place is shown and kept (AC4)', async () => {
  const view = await openFocus(world([switcher, gate, stuck]));
  await isAt('1 of 3', SWITCHER);
  next();
  const without = await comeBack(view.worker, world([switcher, stuck]));
  await isAt('2 of 2', STUCK);
  await comeBack(without, world([stuck, switcher]));
  await isAt('1 of 2', STUCK);
});

test('an event of an earlier local day says which day, and of an earlier year which year (AC3)', async () => {
  process.env['TZ'] = 'Asia/Kolkata';
  // 15:30 on 23 December there.
  todayIs('2026-12-23T10:00:00Z');
  await openFocus(world([]), () => [
    // 0:30 today there, though still the day before in UTC.
    event('2026-12-22T19:00:00Z', 'docs', 'done', 'After midnight'),
    event('2026-12-22T18:29:00Z', 'docs', 'done', 'Before midnight'),
    event('2025-12-23T11:24:00Z', 'docs', 'done', 'A year ago'),
  ]);
  await until(() => expect(eventRows()).toEqual([
    'After midnight | 0:30', 'Before midnight | 22 Dec 23:59', 'A year ago | 23 Dec 2025 16:54',
  ]));
});

test('a window left open over midnight names the day that has passed (AC3)', async () => {
  process.env['TZ'] = 'UTC';
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date('2026-12-22T23:59:30Z') });
  await openFocus(world([]), () => [event('2026-12-22T23:58:00Z', 'docs', 'done', 'Late work')]);
  await until(() => expect(eventRows()).toEqual(['Late work | 23:58']));
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(eventRows()).toEqual(['Late work | 22 Dec 23:58']);
});

test.each([
  ['fails', undefined],
  ['has a shape the app does not understand', [{ ts: '2026-12-15T10:00:00Z' }] as unknown as EventData[]],
])('an activity list that %s is said in its own section, and read again (AC3)', async (_how, bad) => {
  let answers = false;
  const good = [event('2026-12-15T10:00:00Z', 'docs', 'done', 'Search page: story 2 committed')];
  await openFocus(world([switcher]), () => (answers ? good : bad));
  const since = () => one('main section[aria-label="Since you left"]');
  await until(() => expect(tidy(since().textContent)).toContain('What happened cannot be read. Trying again.'));
  expect(since().querySelectorAll('li')).toHaveLength(0);
  await headlineIs('One thing needs you. The rest is moving.');
  expect(question()).toBe(SWITCHER);
  expect(rows()).toHaveLength(3);
  answers = true;
  await until(() => expect(since().querySelectorAll('li')).toHaveLength(1));
  expect(tidy(since().textContent)).not.toContain('cannot be read');
});

// An answer that is sent when the test says so.
function held(events: readonly EventData[]) {
  let send = () => {};
  const answer = new Promise<readonly EventData[]>((done) => { send = () => done(events); });
  return { answer, send };
}

// Settles when the page has read the body of the answer for this path.
function whenRead(ending: string): Promise<void> {
  const real = window.fetch.bind(window);
  return new Promise((read) => {
    vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
      const response = await real(input, init);
      if (!String(input).endsWith(ending)) return response;
      const body = response.json.bind(response);
      response.json = async () => {
        const value: unknown = await body();
        setImmediate(read);
        return value;
      };
      return response;
    });
  });
}

test('a late answer for a project no longer chosen changes nothing (AC3, AC4)', async () => {
  const all = held([event('2026-12-15T10:00:00Z', 'docs', 'done', 'From all projects')]);
  const billing = held([event('2026-12-15T09:00:00Z', 'billing', 'done', 'From billing')]);
  const asked: (string | null)[] = [];
  const allRead = whenRead('/api/activity');
  await openFocus(world([]), (id) => {
    asked.push(id);
    return id === null ? all.answer : billing.answer;
  });
  await until(() => expect(asked).toContain(null));
  chooseProject('billing');
  await until(() => expect(asked).toContain('billing'));
  billing.send();
  await until(() => expect(eventRows().join()).toContain('From billing'));
  await act(async () => {
    all.send();
    await allRead;
  });
  expect(eventRows().join()).toContain('From billing');
  expect(eventRows().join()).not.toContain('From all projects');
});

test('the former project\'s list is not shown while the new one is asked for (AC3, AC4)', async () => {
  const billing = held([]);
  await openFocus(world([]), (id) => (id === null
    ? [event('2026-12-15T10:00:00Z', 'docs', 'done', 'From all projects')]
    : billing.answer));
  await until(() => expect(eventRows()).toHaveLength(1));
  chooseProject('billing');
  expect(eventRows()).toHaveLength(0);
  billing.send();
});
