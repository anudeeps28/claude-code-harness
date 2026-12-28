// A click on an agent shows its steps, read only, under story dividers (story 6j2VRX4JVGrRFvMR, prototype lines
// 575-582 and 2334-2356).
import { cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { tidy } from './support/board-worker.js';
import { runScreen } from './support/run-worker.js';
import {
  expectInOrder, openSession, openTab, rowsWith, step, tab, toolRows, until, words,
} from './support/session-worker.js';

let closers: (() => Promise<void>)[] = [];
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  cleanup();
  for (const close of closers) await close();
  closers = [];
  window.location.hash = '';
});

const STEPS = [
  step(1, {
    agent: 'story-builder', tool: 'Write', input: { file_path: 'tests/plan.test.ts' }, result: 'Wrote 40 lines',
    thinking: 'The plan table needs a test first.',
  }),
  step(2, { agent: 'suite-runner', input: { command: 'npm run suite' }, result: 'all green' }),
  step(3, {
    agent: 'story-builder', story: 'S2', tool: 'Bash', input: { command: 'npm test -- meter' },
    result: '3 failed\nmeter.test.ts: expected 4, got 0', thinking: 'Run the new tests, they should fail.',
  }),
];

const peek = async (name: string) => {
  await until(() => expect(within(runScreen()).queryByRole('button', { name: `Peek at ${name}, view only` }),
    `the button to peek at ${name}`).not.toBeNull());
  fireEvent.click(within(runScreen()).getByRole('button', { name: `Peek at ${name}, view only` }));
};
const back = () => fireEvent.click(within(runScreen()).getByRole('button', { name: 'Back to orchestrator' }));
const box = () => within(runScreen()).queryByRole('textbox', { name: 'Message the run' });

test("a clicked sub-agent shows its own steps, read only, under story dividers (AC4)", async () => {
  await openSession({ steps: STEPS }, closers);
  await openTab('Changes');
  await peek('story-builder');
  expect((await tab('Session')).getAttribute('aria-selected'), 'the peek is in Session').toBe('true');
  await until(() => expect(words()).toContain('npm test -- meter'));
  expect(words()).toContain('Peeking at story-builder · view only. Writes the tests, then the code.');
  expectInOrder(
    /Story 1 ·/, 'The plan table needs a test first.', 'tests/plan.test.ts', /Story 2 ·/,
    'Run the new tests, they should fail.', 'npm test -- meter',
  );
  expect(toolRows(), "the builder's two calls and no other's").toHaveLength(2);
  expect(words(), "the suite-runner's step is not listed").not.toContain('npm run suite');

  const [row] = rowsWith('npm test -- meter');
  const summary = tidy(row!.querySelector('summary')!.textContent);
  for (const part of ['Bash', '3 failed']) expect(summary).toContain(part);
  expect(summary).toMatch(/\d{1,2}:\d{2}/);
  expect(summary).not.toContain('expected 4, got 0');
  expect(row!.textContent).toContain('meter.test.ts: expected 4, got 0');

  expect(box(), 'no composer while peeking').toBeNull();
  back();
  await until(() => expect(box()).not.toBeNull());
  expect(words()).not.toContain('Peeking at');
});

test('the step running now comes last in the peek (AC4)', async () => {
  const worker = await openSession({ steps: STEPS }, closers);
  await peek('story-builder');
  await until(() => expect(rowsWith('npm test -- meter')).toHaveLength(1));
  await until(() => expect(worker.listening()).toBeGreaterThan(0));
  const call = { kind: 'tool-call', agent: 'story-builder', agentId: 'story-builder-1', tool: 'Bash' };
  worker.run({ ...call, callId: 'c9', input: { command: 'npm run lint' } });
  worker.run({ ...call, agent: 'suite-runner', agentId: 'suite-runner-1', callId: 'c10', input: { command: 'npm run e2e' } });
  await until(() => expect(words()).toContain('npm run lint'));
  expectInOrder('npm test -- meter', 'npm run lint');
  expect(words()).not.toContain('npm run e2e');
});

test("an agent with no step in a run that has steps says so in the prototype's words (AC4)", async () => {
  await openSession({ steps: STEPS }, closers);
  await peek('story-reviewer');
  await until(() => expect(words()).toMatch(/story-reviewer hasn[’']t done anything in this run yet\./));
  expect(words()).toContain('Its steps show up here as soon as the orchestrator hands it work.');
  expect(words()).toContain('Peeking at story-reviewer · view only. Two reviewers read each change.');
  expect(toolRows()).toHaveLength(0);
});

test("the peek's footer says sub-agents cannot be messaged, and offers only the greyed button (AC2)", async () => {
  await openSession({ steps: STEPS }, closers);
  await peek('suite-runner');
  await until(() => expect(words()).toContain(
    "Sub-agents can't be messaged. Tell the orchestrator and it passes it on at the next step."));
  expect(words()).toContain('Peeking at suite-runner · view only. Runs the tests.');
  const button = within(runScreen()).getByRole('button', { name: 'Message the orchestrator' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(button.getAttribute('title')).toBe('Not available yet');
  expect(box(), 'the normal composer is gone').toBeNull();
});
