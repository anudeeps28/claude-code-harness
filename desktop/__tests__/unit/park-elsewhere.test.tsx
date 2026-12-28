// Park works on paused and stuck cards only. A card that draws buttons for another reason offers none (story
// 6jFMvcrqW9R5jr3R).
import { cleanup, screen as page } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { board, card, column, needs, openBoard, tidy } from './support/board-worker.js';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  cleanup();
  await close?.();
  close = undefined;
  window.location.hash = '';
});

test('a running card and a Question card with buttons of their own have no Park (AC12)', async () => {
  const started = [{ project: 'docs', fid: 'later', title: 'Dark mode', canPause: true }];
  const running = card('docs', 'run', 'Search', { lane: 'running', dot: 'live', started });
  const asks = card('docs', 'asks', 'Exports', {
    lane: 'running', dot: 'ask', started, need: { kind: 'question', text: 'Which?', body: '', answers: [] },
  });
  const view = await openBoard(board({ running: [running], needsYou: [asks] }));
  close = view.worker.close;
  expect(tidy(column('Running').textContent), 'companion: the running card is drawn').toContain('Search');
  expect(tidy(needs().textContent), 'companion: the Question card is drawn').toContain('Exports');
  expect(page.getAllByRole('button', { name: 'Pause Dark mode' }), 'companion: both draw their buttons').toHaveLength(2);
  expect(page.queryAllByRole('button', { name: /^Park/ })).toEqual([]);
});
