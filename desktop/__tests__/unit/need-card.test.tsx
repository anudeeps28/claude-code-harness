// The Needs you cards. Their words are DESIGN.md §4.1's and the prototype's.
import { cleanup, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { board, card, needs, one, openBoard, tidy } from './support/board-worker.js';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  cleanup();
  await close?.();
  close = undefined;
  window.location.hash = '';
});

const asks = card('billing', 'asks', 'Team workspaces', { lane: 'running', dot: 'ask', need: {
  kind: 'question', text: 'Where should the switcher live?', body: '1 of 2 open questions',
  answers: [{ id: 'nav', label: 'Top nav', recommended: true }, { id: 'set', label: 'Settings', recommended: false }],
} });
const gate = card('docs', 'gate', 'Versioned API docs', { dot: 'ask', need: {
  kind: 'planGate', text: 'The plan for Versioned API docs is ready for you.',
  body: '5 stories, every spec line covered. 1 question still open.', answers: [],
} });
const stuck = card('docs', 'stuck', 'Search', { lane: 'running', dot: 'stuck', need: {
  kind: 'stuck', text: 'Search is stuck.', body: 'SAMPLE_KEY is missing from .env.test.', answers: [],
} });

const nameOf = (button: Element) => tidy(button.textContent);
const isOff = (button: HTMLButtonElement) => button.disabled || button.getAttribute('aria-disabled') === 'true';

test('the three cards and the empty box, only Park and the open buttons can be pressed (AC5, AC12; 6jFMvcxCQQRv25q2 AC6)', async () => {
  const view = await openBoard(board({ needsYou: [asks, gate, stuck] }));
  close = view.worker.close;
  const cards = Array.from(needs().querySelectorAll('article'));
  expect(cards).toHaveLength(3);
  expect(tidy(needs().textContent)).not.toContain('Nothing needs you');

  const expected = [
    { words: ['Question', 'billing', 'Team workspaces', 'Where should the switcher live?', '1 of 2 open questions'],
      buttons: ['Top nav · recommended', 'Settings', 'Open chat'] },
    { words: ['Plan gate', 'docs', 'Versioned API docs', '5 stories, every spec line covered. 1 question still open.'],
      buttons: ['Review the plan'] },
    { words: ['Stuck', 'docs', 'Search', 'SAMPLE_KEY is missing from .env.test.'],
      buttons: ['I added it · retry', 'Park it, free the slot', 'Open'] },
  ];
  expected.forEach(({ words, buttons }, at) => {
    const found = cards[at]!;
    for (const word of words) expect(tidy(found.textContent), `card ${at}`).toContain(word);
    const all = Array.from(found.querySelectorAll('button'));
    // The feature's name may be a button too; the answers and actions are these, in this order.
    const named = all.filter((b) => buttons.includes(nameOf(b)));
    expect(named.map(nameOf), `card ${at}: its buttons among ${all.map(nameOf).join(' | ')}`).toEqual(buttons);
    for (const button of named) {
      if (nameOf(button) === 'Park it, free the slot') {
        expect(isOff(button), 'Park can be pressed').toBe(false);
        continue;
      }
      // The buttons that open the run can be pressed; answering and retrying are not built yet.
      if (['Open', 'Open chat', 'Review the plan'].includes(nameOf(button))) {
        expect(isOff(button), `${nameOf(button)} can be pressed`).toBe(false);
        continue;
      }
      expect(button.disabled, `${nameOf(button)} is disabled`).toBe(true);
      expect(button.getAttribute('title')).toBe('Not available yet');
    }
  });
});

test('with nothing to decide, the empty box says so (AC5)', async () => {
  const view = await openBoard(board());
  close = view.worker.close;
  expect(tidy(needs().textContent)).toContain('Nothing needs you. Everything is moving.');
  expect(needs().querySelectorAll('article')).toHaveLength(0);
  expect(one('main section[aria-label="Needs you"]').querySelectorAll('button')).toHaveLength(0);
});

// A Needs you card of one Feature, with what the worker takes and is asked.
async function openCard(one: ReturnType<typeof card>, refusal?: string) {
  const posted: string[] = [];
  const view = await openBoard(board({ needsYou: [one] }), undefined, { posted, ...(refusal === undefined ? {} : { refusal }) });
  close = view.worker.close;
  const article = needs().querySelector('article')!;
  const found = () => Array.from(article.querySelectorAll('button')).filter((b) => /^Park/.test(nameOf(b)));
  expect(found().map(nameOf), 'one Park button').toHaveLength(1);
  return { article, park: found()[0]!, posted };
}

// What a button says of itself: its title, what describes it, and a note beside it.
function reasonOf(button: HTMLButtonElement, article: Element): string {
  const described = (button.getAttribute('aria-describedby') ?? '').split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '');
  const notes = Array.from(article.querySelectorAll('.feature-note'), (note) => note.textContent ?? '');
  return tidy([button.getAttribute('title') ?? '', ...described, ...notes].join(' '));
}

const PARK = '/api/features/docs/stuck/park';
// A red card with no need: a build that stopped, or one with no new step.
const red = (line: string) => card('docs', 'stuck', 'Search', { lane: 'running', dot: 'stuck', status: line, line });

test("a terminal's build cannot be parked (AC12)", async () => {
  const { article, park, posted } = await openCard({ ...stuck, readOnly: true, readOnlyReason: 'started in a terminal' });
  expect(isOff(park), 'Park is off').toBe(true);
  expect(reasonOf(park, article)).toMatch(/terminal/i);
  fireEvent.click(park);
  expect(posted).toEqual([]);
});

test('a stopped build that holds no slot cannot be parked, as there is none to free (AC12)', async () => {
  const { article, park, posted } = await openCard(red('Stopped before it finished · start it again'));
  expect(isOff(park), 'Park is off').toBe(true);
  expect(reasonOf(park, article)).toMatch(/no slot/i);
  fireEvent.click(park);
  expect(posted).toEqual([]);
});

test.each([
  ['a stopped build that holds a slot', 'Stopped before it finished · holds a slot · start it again'],
  ['the red "No new step" card', 'No new step for 20 min'],
])('Park works on %s, one request for one press (AC12)', async (_what, line) => {
  const { park, posted } = await openCard(red(line));
  expect(isOff(park), 'Park can be pressed').toBe(false);
  fireEvent.click(park);
  await waitFor(() => expect(posted).toEqual([PARK]));
});

test('a refused Park says why beside the button, and the card stays (AC12)', async () => {
  const { article, park, posted } = await openCard(stuck, 'sample: it is being built in a terminal');
  fireEvent.click(park);
  await waitFor(() => expect(tidy(article.querySelector('[role="alert"]')?.textContent)).toBe('sample: it is being built in a terminal'));
  expect(posted).toEqual([PARK]);
  expect(needs().querySelectorAll('article')).toHaveLength(1);
});
