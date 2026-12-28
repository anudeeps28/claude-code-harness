// The composer under the run screen's tabs: its words in order, all of it greyed out until messages are built, and
// no "Supervised" label (story 6j2VRX4JVGrRFvMR, DESIGN.md §4.3).
import { cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { runScreen } from './support/run-worker.js';
import { openSession, tab, until, words } from './support/session-worker.js';

let closers: (() => Promise<void>)[] = [];
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  for (const close of closers) await close();
  closers = [];
  window.location.hash = '';
});

test('the footer in order, without Supervised (AC1)', async () => {
  const worker = await openSession({}, closers);
  await tab('Session');
  const screen = within(runScreen());
  await until(() => expect(screen.queryByRole('textbox', { name: 'Message the run' }), 'the composer').not.toBeNull());
  const box = screen.getByRole('textbox', { name: 'Message the run' }) as HTMLTextAreaElement;
  expect(box.getAttribute('placeholder')).toBe('Message the run. The orchestrator reads it at its next step.');

  const note = screen.getByText('To the orchestrator · read at its next step');
  const enter = screen.getByText('Enter sends');
  const side = screen.getByRole('button', { name: 'Side chat: ask without interrupting the run' }) as HTMLButtonElement;
  const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
  const footer = [box, note, enter, side, send];
  for (const [at, part] of footer.slice(1).entries()) {
    expect(footer[at]!.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING, `part ${at + 2} of the footer`)
      .toBeTruthy();
  }

  expect(box.disabled, 'the box is disabled').toBe(true);
  for (const button of [side, send]) {
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe('Not available yet');
  }
  fireEvent.keyDown(box, { key: 'Enter' });
  fireEvent.click(send);
  expect(worker.posted).toEqual([]);
  expect(words()).not.toMatch(/supervised/i);
  expect(runScreen().innerHTML, 'nor in a title or a label').not.toMatch(/supervised/i);
});
