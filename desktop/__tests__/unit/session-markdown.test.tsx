// An agent's message in the Session tab and in Peek is drawn as Markdown, with the plan's safe handling: raw HTML
// as text, a link or a picture only its words. A tool's command and output stay the text they are (AC3).
import { cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { tidy } from './support/board-worker.js';
import { runScreen } from './support/run-worker.js';
import { message, openSession, openTab, rowsWith, step, until, words } from './support/session-worker.js';

let closers: (() => Promise<void>)[] = [];
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  for (const close of closers) await close();
  closers = [];
  window.location.hash = '';
});

const texts = (selector: string) =>
  Array.from(runScreen().querySelectorAll(`.steps ${selector}`), (e) => tidy(e.textContent));

async function shown(text: string, ...more: ReturnType<typeof step>[]): Promise<void> {
  await openSession({ steps: [message(1, text), ...more] }, closers);
  await until(() => expect(words()).toContain('Sample'));
}

test('a message is drawn as Markdown, without its marks (AC3)', async () => {
  await shown([
    '## Sample plan', '', 'It is **ready** and runs `npm test`.', '', '- first item', '- second item', '',
    '```', 'const a = 1;', '```', '', '| Story | State |', '|---|---|', '| one | done |',
  ].join('\n'));
  expect(texts('h2')).toEqual(['Sample plan']);
  expect(texts('strong')).toEqual(['ready']);
  expect(texts('p code')).toEqual(['npm test']);
  expect(texts('li')).toEqual(['first item', 'second item']);
  expect(texts('pre code')).toEqual(['const a = 1;']);
  expect(texts('td')).toEqual(['one', 'done']);
  for (const mark of ['**', '##', '`', '- first', '|']) expect(words()).not.toContain(mark);
});

test('a message loads nothing: raw HTML is text, a link and a picture are words (AC3)', async () => {
  await shown([
    'Sample <img src=https://example.invalid/a.png onerror=window.ran=1>', '', '<script>window.ran=1</script>', '',
    '![a picture](https://example.invalid/b.png) [a link](https://example.invalid/c)', '',
    '**https://example.invalid/d**',
  ].join('\n'));
  expect(texts('strong')).toEqual(['https://example.invalid/d']);
  expect(words()).toContain('<img src=https://example.invalid/a.png onerror=window.ran=1>');
  expect(words()).toContain('<script>window.ran=1</script>');
  expect(words()).toContain('[picture: a picture] a link');
  expect(runScreen().querySelectorAll('img, script, a[href], [src]')).toHaveLength(0);
});

test('a tool\'s command and output keep their marks (AC3)', async () => {
  await shown('Sample', step(2, { input: { command: 'grep "**kept**" notes.md' }, result: '## **kept** `as is`' }));
  await until(() => expect(rowsWith('grep')).toHaveLength(1));
  const row = rowsWith('grep')[0]!;
  expect(Array.from(row.querySelectorAll('pre'), (e) => e.textContent))
    .toEqual(['grep "**kept**" notes.md', '## **kept** `as is`']);
  expect(row.querySelectorAll('strong, h2, code')).toHaveLength(0);
});

test('a message keeps its single line breaks, in a list item too (AC3)', async () => {
  await shown('Sample one\ntwo\n\n- three\n  four');
  const html = runScreen().querySelector('.steps')!.innerHTML;
  expect(html).toMatch(/Sample one<br>\s*two/);
  expect(html).toMatch(/three<br>\s*four/);
});

test('a message with half-open Markdown shows all its text (AC3)', async () => {
  await shown('Sample **bold never closed, `tick and [a link](\n\n```\nunclosed **fence**');
  expect(words()).toContain('Sample **bold never closed, `tick and [a link](');
  expect(texts('pre code')).toEqual(['unclosed **fence**']);
});

test('a sub-agent\'s message is drawn the same way in Peek (AC3)', async () => {
  await openSession({ steps: [message(1, 'Sample **done**', { agent: 'story-builder' })] }, closers);
  const peek = () => within(runScreen()).queryByRole('button', { name: 'Peek at story-builder, view only' });
  await until(() => expect(peek()).not.toBeNull());
  fireEvent.click(peek()!);
  await until(() => expect(words()).toContain('Sample'));
  expect(texts('strong')).toEqual(['done']);
  expect(words()).not.toContain('**');
});

test('single tildes stay as written, double ones strike, in a message and in the plan (AC3)', async () => {
  const text = 'Sample takes ~5 and ~10 minutes, or 5~10 and 20~30, ~~gone~~.';
  await openSession({ steps: [message(1, text)], detail: { plan: { version: 1, text } } }, closers);
  await until(() => expect(words()).toContain('Sample'));
  expect(words()).toContain('~5 and ~10 minutes, or 5~10 and 20~30');
  expect(texts('del')).toEqual(['gone']);
  await openTab('Plan');
  await until(() => expect(words()).toContain('Plan v1'));
  expect(words()).toContain('~5 and ~10 minutes, or 5~10 and 20~30');
  expect(Array.from(runScreen().querySelectorAll('.plan-text del'), (e) => e.textContent)).toEqual(['gone']);
});
