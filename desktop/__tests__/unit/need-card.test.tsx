// The Needs you cards. Their words are DESIGN.md §4.1's and the prototype's.
import { cleanup } from '@testing-library/react';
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

test('the three cards and the empty box, buttons disabled (AC5)', async () => {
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
