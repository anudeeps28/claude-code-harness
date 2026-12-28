// The feature run screen: the run bar, At a glance, a Feature with no run, and the ways in (story 6jFMvcxCQQRv25q2).
import { cleanup, fireEvent, screen as page, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { board, card, cardIn, type CardData, needs, one, tidy } from './support/board-worker.js';
import {
  buttonsNamed, detailOf, facts, glance, onRun, openRunApp, press, runScreen, screenIs,
} from './support/run-worker.js';

const zone = process.env['TZ'];
let closers: (() => Promise<void>)[] = [];
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  for (const close of closers) await close();
  closers = [];
  window.location.hash = '';
  if (zone === undefined) delete process.env['TZ'];
  else process.env['TZ'] = zone;
});

const until = (check: () => void) => waitFor(check, { timeout: 5_000 });

async function open(data: ReturnType<typeof board>, details: Readonly<Record<string, unknown>>) {
  const view = await openRunApp(data, details);
  closers.push(view.close);
  return view;
}

const need = (kind: string, text: string) => ({ kind, text, body: 'Sample body', answers: [], ids: ['n1'] });

type Where = 'running' | 'upNext' | 'inPr' | 'merged' | 'needsYou' | 'parked';
const NAMES: Readonly<Record<Exclude<Where, 'needsYou' | 'parked'>, string>> =
  { running: 'Running', upNext: 'Up next', inPr: 'In PR', merged: 'Merged' };

// Opens the run of the one Feature from where its card stands on the Board.
async function openFrom(where: Where, shown: CardData, detail: unknown = detailOf(shown)) {
  const view = await open(board({ [where]: [shown] }), detail === undefined ? {} : { [`${shown.project}/${shown.fid}`]: detail });
  if (where === 'needsYou') fireEvent.click(one('.need-name', needs()));
  else if (where === 'parked') fireEvent.click(page.getByText(shown.title));
  else fireEvent.click(cardIn(NAMES[where], shown.title));
  await onRun(`${shown.project}/${shown.fid}`);
  return view;
}

const shop = (more: Readonly<Record<string, unknown>>) => card('shop', 'usage', 'Usage billing', more);

interface State {
  readonly where: Where;
  readonly more: Readonly<Record<string, unknown>>;
  readonly pill: string;
}

const status = (words: string) => ({ status: words, line: words });
const PAUSING = 'Pausing · finishing write the code first';
const WAITS = { need: need('question', 'Which way?'), dot: 'ask', lane: 'running' };

// Prototype lines 2090-2101.
const STATES: readonly (readonly [string, State])[] = [
  ['building', { where: 'running', pill: 'Building', more: { lane: 'running', dot: 'live', ...status('Building · Meter') } }],
  ['a question', { where: 'needsYou', pill: 'Waiting on you', more: { ...WAITS, ...status('Question') } }],
  ['a waiting run', { where: 'needsYou', pill: 'Waiting on you', more: { ...WAITS, need: need('waiting', 'Which way?'), ...status('Waiting on you') } }],
  ['stuck', { where: 'needsYou', pill: 'Stuck', more: { lane: 'running', dot: 'stuck', need: need('stuck', 'Stuck.'), ...status('Stuck') } }],
  ['a PR', { where: 'inPr', pill: 'PR open · watching', more: { lane: 'inPr', dot: 'pr', ...status('PR #102') } }],
  ['merged', { where: 'merged', pill: 'Merged', more: { lane: 'merged', dot: 'done', ...status('Merged 2 min ago') } }],
  ['not started', { where: 'upNext', pill: 'Waiting', more: { lane: 'upNext', dot: 'hollow' } }],
  ['pausing', { where: 'running', pill: PAUSING, more: { lane: 'running', dot: 'live', control: 'pausing', ...status(PAUSING) } }],
  ['paused', { where: 'running', pill: 'Paused', more: { lane: 'running', dot: 'hollow', control: 'paused', ...status('Paused') } }],
  ['paused with a question open', { where: 'needsYou', pill: 'Paused', more: { ...WAITS, control: 'paused', ...status('Question · Paused') } }],
  ['parked', { where: 'parked', pill: 'Parked by you', more: { lane: 'parked', dot: 'hollow', control: 'parked', ...status('Parked by you · 1 of 5 stories done') } }],
  // A terminal build with no new step for hours, as the worker words its card.
  ['gone quiet', { where: 'running', pill: 'No new step for 3 h', more: { lane: 'running', dot: 'live', stale: true, ...status('No new step for 3 h') } }],
  // A run that ended with its work unfinished: red, in Needs you, and asking nothing.
  ['stopped', { where: 'needsYou', pill: 'Stopped before it finished', more: { lane: 'running', dot: 'stuck', need: null, ...status('Stopped before it finished · holds a slot · start it again') } }],
  // A run that ended and owes CI with its PR open: the worker's status for it (worker running-words.test.ts, AC7).
  ['ended, its PR still owed CI', { where: 'needsYou', pill: 'Stopped before it finished', more: { lane: 'inPr', dot: 'stuck', need: null, ...status('PR #41 · holds a slot') } }],
  ['put back in line', { where: 'upNext', pill: 'Resumes at the next free slot', more: { lane: 'upNext', dot: 'hollow', ...status('Resumes at the next free slot') } }],
];

test.each(STATES)('the run bar and pill for each state: %s (AC2)', async (_name, { where, more, pill }) => {
  await openFrom(where, shop(more));
  const screen = runScreen();
  await until(() => expect(tidy(screen.textContent)).toContain('Usage billing'));
  expect(tidy(screen.textContent)).toContain('shop');
  expect(buttonsNamed('Board', screen), 'back says where it goes').toHaveLength(1);
  const pills = Array.from(screen.querySelectorAll('*')).filter((e) => e.closest('nav, aside') === null
    && Array.from(e.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() === pill);
  expect(pills, `one pill "${pill}"`).toHaveLength(1);
  for (const name of ['Dig deeper', 'Pause', 'Park']) {
    const found = buttonsNamed(name, screen);
    expect(found.length, `one ${name}`).toBe(1);
    expect(found[0]!.disabled, `${name} is disabled`).toBe(true);
    expect(found[0]!.getAttribute('title'), name).toBe('Not available yet');
  }
  for (const resume of buttonsNamed('Resume', screen)) expect(resume.disabled, 'Resume is disabled').toBe(true);
});

const RUNNING = shop({ lane: 'running', dot: 'live', ...status('Building · Meter') });
const stories = ['committed', 'running', 'pending', 'pending', 'pending']
  .map((s, i) => ({ sid: `s${i + 1}`, title: `Story ${i + 1}`, status: s, commit: '', started: '', finished: '' }));

test('At a glance shows only what is known, context used included (AC3)', async () => {
  process.env['TZ'] = 'UTC';
  const started = new Date(Date.now() - 7_200_000);
  started.setUTCMinutes(7, 0, 0);
  await openFrom('running', RUNNING, detailOf(RUNNING, {
    stories, started: started.toISOString(), tests: { passed: 40, total: 42 },
    contextUsed: { percent: 39, tokens: 78000, window: 200000 },
  }));
  await until(() => expect(facts()['Context']).toBe('39%'));
  const shown = facts();
  expect(Object.keys(shown)).toEqual(['Branch', 'Stories', 'Tests', 'Context', 'Started']);
  expect(shown['Branch']).toBe('feature/usage-work');
  expect(shown['Stories']).toBe('1 of 5 committed');
  expect(shown['Tests']).toMatch(/40\D+42/);
  expect(shown['Started']).toMatch(/:07/);
  expect(tidy(glance().textContent)).toContain('After the PR');
  expect(tidy(glance().querySelector('p')?.textContent)).toBe('The run stops at the PR. '
    + 'Once everything is merged, the feature moves to Merged, and a day later to Completed. '
    + 'If another feature waits for this one, you are asked whether it is finished before it can complete.');
});

test('At a glance shows only what is known, context used included: neither tests nor context (AC3)', async () => {
  await openFrom('running', RUNNING, detailOf(RUNNING, { stories }));
  await until(() => expect(facts()['Branch']).toBe('feature/usage-work'));
  expect(Object.keys(facts())).toEqual(['Branch', 'Stories']);
  const words = tidy(glance().textContent);
  expect(words).toContain('After the PR');
  expect(words).not.toMatch(/green|\d%|Tests|Context|Started/);
});

test('features with no run: a waiting one says it has not started, and why (AC4)', async () => {
  const waiting = shop({ lane: 'upNext', dot: 'hollow', ...status('Starts after Payments is merged') });
  await openFrom('upNext', waiting);
  await until(() => expect(tidy(runScreen().textContent)).toContain('Not started.'));
  expect(tidy(runScreen().textContent)).toContain('Starts after Payments is merged');
});

test('features with no run: a plan gate says its plan is ready for you (AC4)', async () => {
  const gated = shop({
    lane: 'upNext', dot: 'ask', ...status('Plan gate'), need: need('planGate', 'The plan for Usage billing is ready for you.'),
  });
  await openFrom('needsYou', gated, detailOf(gated, { gate: { shown: true, approved: false, unanswered: [], needsRevision: false, canApprove: true } }));
  await until(() => expect(tidy(runScreen().textContent)).toMatch(/plan .*ready for you/i));
});

test('features with no run: a tracker-only one opens from its card, without an error (AC4)', async () => {
  const listed = shop({ lane: 'upNext', dot: 'hollow', ...status('Needs a plan') });
  const view = await openRunApp(board({ upNext: [listed] }), {});
  closers.push(view.close);
  fireEvent.click(cardIn('Up next', 'Usage billing'));
  await onRun('shop/usage');
  await until(() => expect(view.asked, 'the detail was asked for').toContain('shop/usage'));
  await until(() => expect(tidy(runScreen().textContent)).toContain('Not started.'));
  const words = tidy(runScreen().textContent);
  for (const there of ['Usage billing', 'shop', 'Needs a plan']) expect(words).toContain(there);
  expect(words).not.toMatch(/unknown feature|404|error/i);
});

const home = () => expect(screenIs()).toBe('board');

test('a Parked entry opens the run, and its Resume does not (AC6)', async () => {
  const parked = shop({ lane: 'parked', dot: 'hollow', control: 'parked', ...status('Parked by you · 1 of 5 stories done') });
  const view = await open(board({ parked: [parked] }), { 'shop/usage': detailOf(parked) });
  press('Resume', one('section[aria-label="Parked"]'));
  await until(() => expect(view.posted).toEqual(['/api/features/shop/usage/resume']));
  home();
  fireEvent.click(page.getByText('Usage billing'));
  await onRun('shop/usage');
});

test('a Needs-you card\'s name and its open buttons open the run (AC6)', async () => {
  const asks = card('shop', 'asks', 'Asking', { ...WAITS, need: need('question', 'Which way?') });
  const gated = card('shop', 'gate', 'Gated', { dot: 'ask', need: need('planGate', 'Ready.') });
  const waits = card('shop', 'waits', 'Waiting', { dot: 'ask', need: need('waiting', 'Well?') });
  const stuck = card('shop', 'stuck', 'Sticking', { dot: 'stuck', need: need('stuck', 'Stuck.') });
  const all = [asks, gated, waits, stuck];
  await open(board({ needsYou: all }), Object.fromEntries(all.map((c) => [`shop/${c.fid}`, detailOf(c)])));
  const article = (title: string) => Array.from(needs().querySelectorAll('article')).find((a) => tidy(a.textContent).includes(title))!;
  for (const [fid, title, button] of [
    ['asks', 'Asking', 'Open chat'], ['gate', 'Gated', 'Review the plan'], ['waits', 'Waiting', 'Open'], ['stuck', 'Sticking', 'Open'],
    ['asks', 'Asking', 'Asking'],
  ] as const) {
    press(button, article(title));
    await onRun(`shop/${fid}`);
    press('Board', runScreen());
    await until(home);
  }
});

test('the open button of a decision in Focus opens the run, and back returns to Focus (AC6)', async () => {
  const stuck = card('shop', 'stuck', 'Sticking', { dot: 'stuck', need: need('stuck', 'Sticking is stuck.') });
  await open(board({ needsYou: [stuck] }), { 'shop/stuck': detailOf(stuck) });
  fireEvent.click(page.getByRole('button', { name: 'Focus' }));
  press('Open', one('main section[aria-label="Decision"]'));
  await onRun('shop/stuck');
  press('Focus', runScreen());
  await until(() => expect(screenIs()).toBe('focus'));
  expect(page.queryByRole('region', { name: 'Decision' })).not.toBeNull();
});

test('features with no run: one that is gone says so, and not that it has not started (AC4)', async () => {
  const listed = shop({ lane: 'upNext', dot: 'hollow', ...status('Needs a plan') });
  const view = await openRunApp(board({ upNext: [listed] }), {});
  closers.push(view.close);
  fireEvent.click(cardIn('Up next', 'Usage billing'));
  await onRun('shop/usage');
  await until(() => expect(tidy(runScreen().textContent)).toContain('Not started.'));
  view.tell(board({}));
  await until(() => expect(tidy(runScreen().textContent))
    .toContain('This feature is not there any more: its folder or its project has gone.'));
  expect(tidy(runScreen().textContent)).not.toContain('Not started');
});

test('features with no run: a build whose folder is missing does not say it has not started (AC4)', async () => {
  const gone = shop({ lane: 'running', dot: 'live', ...status('Building · Meter') });
  await open(board({ running: [gone] }), {});
  fireEvent.click(cardIn('Running', 'Usage billing'));
  await onRun('shop/usage');
  await until(() => expect(tidy(runScreen().textContent)).toContain('The worker has no folder of this feature. Building · Meter.'));
  expect(tidy(runScreen().textContent)).not.toContain('Not started');
});

// The control that has the keyboard is the one that was pressed.
async function backFrom(control: () => HTMLElement, run: string, home: 'Board' | 'Focus') {
  const pressed = control();
  pressed.focus();
  fireEvent.click(pressed);
  await onRun(run);
  press(home, runScreen());
  await until(() => expect(screenIs()).toBe(home.toLowerCase()));
  await until(() => expect(document.activeElement, tidy(document.activeElement?.textContent)).toBe(control()));
}

test('back returns the keyboard to the button that opened the run, on the Board and in Focus (AC6)', async () => {
  const stuck = card('shop', 'stuck', 'Sticking', { dot: 'stuck', need: need('stuck', 'Sticking is stuck.') });
  const parked = card('shop', 'filters', 'Filters', { lane: 'parked', control: 'parked', ...status('Parked by you · no plan yet') });
  await open(board({ needsYou: [stuck], parked: [parked] }), { 'shop/stuck': detailOf(stuck), 'shop/filters': detailOf(parked) });
  const named = (name: string, within: () => ParentNode) => () => buttonsNamed(name, within())[0]!;
  await backFrom(named('Open', needs), 'shop/stuck', 'Board');
  await backFrom(named('Sticking', needs), 'shop/stuck', 'Board');
  await backFrom(named('Filters', () => one('section[aria-label="Parked"]')), 'shop/filters', 'Board');
  fireEvent.click(page.getByRole('button', { name: 'Focus' }));
  await backFrom(named('Open', () => one('main section[aria-label="Decision"]')), 'shop/stuck', 'Focus');
});
