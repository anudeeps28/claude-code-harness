// The Session tab of the run screen: the saved steps under story dividers, the orchestrator's messages, the to-do
// list, what the run asks, and what it says when steps are not saved (story 6j2VRX4JVGrRFvMR, DESIGN.md §4.3).
import { cleanup, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { card, tidy } from './support/board-worker.js';
import { runScreen } from './support/run-worker.js';
import {
  expectInOrder, message, openSession, openTab, rowsWith, RUNNING, step, story, tab, until, words,
} from './support/session-worker.js';

const zone = process.env['TZ'];
let closers: (() => Promise<void>)[] = [];
beforeEach(() => {
  window.localStorage.clear();
  process.env['TZ'] = 'UTC';
});
afterEach(async () => {
  cleanup();
  for (const close of closers) await close();
  closers = [];
  window.location.hash = '';
  if (zone === undefined) delete process.env['TZ'];
  else process.env['TZ'] = zone;
});

const TODO = {
  title: 'story 2',
  items: [
    { label: 'Write the tests', state: 'done' }, { label: 'Show them red', state: 'done' },
    { label: 'Write the code', state: 'now' }, { label: 'Show them green', state: 'todo' },
    { label: 'Two reviews', state: 'todo' }, { label: 'Commit', state: 'todo' },
  ],
};

const STEPS = [
  message(1, 'Starting story one, tests first.'),
  step(2, { tool: 'Read', input: { file_path: 'src/billing/plan.ts' }, result: '142 lines' }),
  message(3, 'They fail as expected.', { story: 'S2' }),
  step(4, { story: 'S2', input: { command: 'npm test -- meter' }, result: '3 failed\nmeter.test.ts: expected 4, got 0', isError: true }),
];

const ASKS = {
  kind: 'question', text: 'Should the meter round up?', body: 'Sample body', ids: ['n1'],
  answers: [{ id: 'up', label: 'Round up', recommended: true }, { id: 'exact', label: 'Keep it exact', recommended: false }],
};

const asking = (need: Readonly<Record<string, unknown>>) =>
  card('shop', 'usage', 'Usage billing', { lane: 'running', dot: 'ask', status: 'Question', line: 'Question', need });

const buttonWith = (label: string) =>
  Array.from(runScreen().querySelectorAll('button')).filter((button) => tidy(button.textContent).includes(label));

function expectGreyed(label: string): HTMLButtonElement {
  const found = buttonWith(label);
  expect(found, `one button "${label}"`).toHaveLength(1);
  expect(found[0]!.disabled, `${label} is disabled`).toBe(true);
  expect(found[0]!.getAttribute('title'), label).toBe('Not available yet');
  return found[0]!;
}

// How each line of the to-do list is drawn, with its words taken out: lines in one state look alike.
function todoLooks(labels: readonly string[]): string[] {
  const leaf = (text: string) => Array.from(runScreen().querySelectorAll('*'))
    .filter((e) => e.children.length === 0 && tidy(e.textContent) === text);
  return labels.map((label) => {
    const found = leaf(label);
    expect(found, `one to-do line "${label}"`).toHaveLength(1);
    // The line is the largest element around the words that holds no other line's words.
    const others = labels.filter((other) => other !== label);
    const holdsAnother = (element: Element) => others.some((other) => element.textContent?.includes(other));
    let line: Element = found[0]!;
    while (line.parentElement !== null && !holdsAnother(line.parentElement)) line = line.parentElement;
    return line.outerHTML.split(label).join('');
  });
}

test('steps, messages, to-do and the open question (AC3)', async () => {
  const shown = asking(ASKS);
  await openSession({ card: shown, where: 'needsYou', steps: STEPS, detail: { todo: TODO } }, closers);
  expect((await tab('Session')).getAttribute('aria-selected')).toBe('true');
  await until(() => expect(words()).toContain('npm test -- meter'));
  expectInOrder(
    'Story 1 · Add the plan table', 'Starting story one, tests first.', 'src/billing/plan.ts',
    'Story 2 · Meter the usage', 'They fail as expected.', 'npm test -- meter', 'To-do · story 2', 'Should the meter round up?',
  );

  const rows = rowsWith('npm test -- meter');
  expect(rows, 'one row for the call').toHaveLength(1);
  const summary = tidy(rows[0]!.querySelector('summary')!.textContent);
  for (const part of ['Bash', '3 failed', '10:36']) expect(summary).toContain(part);
  expect(summary, 'the row holds the first line of the result only').not.toContain('expected 4, got 0');
  expect(rows[0]!.textContent, 'its detail holds the rest').toContain('meter.test.ts: expected 4, got 0');
  const read = tidy(rowsWith('src/billing/plan.ts')[0]!.querySelector('summary')!.textContent);
  for (const part of ['Read', '142 lines']) expect(read).toContain(part);

  const looks = todoLooks(TODO.items.map((item) => item.label));
  expect(looks[0], 'the two done lines look alike').toBe(looks[1]);
  expect(looks[3], 'the lines to do look alike').toBe(looks[4]);
  expect(new Set([looks[0], looks[2], looks[3]]).size, 'done, now and to do look different').toBe(3);

  expect(expectGreyed('Round up').textContent).toContain('recommended');
  expectGreyed('Keep it exact');
});

test.each([
  ['stuck', 'SAMPLE_KEY is missing from the test settings.'],
  ['waiting', 'I have run the checks. Shall I open the PR?'],
])('a %s card stands inline in the session (AC3)', async (kind, text) => {
  const shown = asking({ kind, text, body: 'Sample body', ids: ['n1'], answers: [] });
  await openSession({ card: shown, where: 'needsYou', steps: STEPS }, closers);
  await tab('Session');
  await until(() => expect(words()).toContain(text));
  expectInOrder('npm test -- meter', text);
});

test('the newest sentence types in from the stream, once, and a live line says what runs (AC3)', async () => {
  const worker = await openSession({
    steps: STEPS,
    detail: { featureLine: [{ key: 'story:S2', label: '2 Meter the usage', sub: 'writing code', state: 'live' }] },
  }, closers);
  await tab('Session');
  await until(() => expect(worker.listening(), 'the Feature stream is open').toBeGreaterThan(0));
  await until(() => expect(words()).toMatch(/(writing code|working) …/));

  worker.run({ kind: 'text', text: 'Writing the ', partial: true });
  await until(() => expect(words()).toContain('Writing the'));
  worker.run({ kind: 'text', text: 'Looking through the helpers.', partial: true, agent: 'story-builder', agentId: 'story-builder-1' });
  worker.run({ kind: 'text', text: 'meter now.', partial: true });
  await until(() => expect(words()).toContain('Writing the meter now.'));
  expect(words(), "a sub-agent's words are not the orchestrator's").not.toContain('Looking through the helpers.');

  worker.run({ kind: 'text', text: 'Writing the meter now.', partial: false });
  worker.save(message(5, 'Writing the meter now.', { story: 'S2' }), true);
  worker.save(step(6, { story: 'S2', input: { command: 'npm run build' } }), true);
  await until(() => expect(words()).toContain('npm run build'));
  expect(words().split('Writing the meter now.'), 'the saved message replaces the typed one').toHaveLength(2);
});

const TERMINAL = 'This run was started in a terminal, so its steps are not saved.';
const event = (second: number, text: string) =>
  ({ ts: new Date(Date.UTC(2026, 11, 28, 10, 36, 39 + second)).toISOString(), project: 'shop', fid: 'usage', kind: 'live', text });
const inTerminal = card('shop', 'usage', 'Usage billing', {
  ...RUNNING, readOnly: true, readOnlyReason: 'Started in a terminal. Controls are there.',
});

test('a run with no saved steps says why, over its events under the story dividers (AC3)', async () => {
  const activity = [
    event(1, 'Usage billing started story 1'), event(90, 'Usage billing: story 1 committed'),
    event(101, 'Usage billing started story 2'),
  ];
  await openSession({ card: inTerminal, steps: [], detail: { readOnly: true, activity } }, closers);
  await tab('Session');
  await until(() => expect(words()).toContain(TERMINAL));
  expectInOrder(
    'Story 1 · Add the plan table', 'Usage billing started story 1', 'Usage billing: story 1 committed',
    'Story 2 · Meter the usage', 'Usage billing started story 2',
  );
});

test('a run with saved steps never says its steps are not saved (AC3)', async () => {
  // A run started in a terminal, the only kind the sentence is said of, whose saved steps reach its last event.
  const activity = [event(2, 'Usage billing started story 1')];
  await openSession({ card: inTerminal, steps: STEPS, detail: { readOnly: true, activity } }, closers);
  await tab('Session');
  await until(() => expect(rowsWith('npm test -- meter')).toHaveLength(1));
  expect(words()).not.toContain(TERMINAL);
  expect(words()).not.toMatch(/steps (are|were) not saved/i);
});

test('saved steps and then work in a terminal: it says that the newest steps are not saved (AC3)', async () => {
  const activity = [event(600, 'Usage billing: story 2 committed')];
  await openSession({ card: inTerminal, steps: STEPS, detail: { readOnly: true, activity } }, closers);
  await tab('Session');
  await until(() => expect(rowsWith('npm test -- meter'), 'the saved steps stay').toHaveLength(1));
  await until(() => expect(words()).toMatch(/newest steps (are|were) not saved/i));
  expect(words()).not.toContain(TERMINAL);
});

test('steps that cannot be loaded are said in words, and the screen lives on (AC3)', async () => {
  const plan = { version: 1, text: '# The usage plan' };
  await openSession({ stepsError: 'the step file cannot be read', detail: { plan } }, closers);
  await tab('Session');
  await until(() => expect(words()).toContain('the step file cannot be read'));
  expect(words()).not.toContain(TERMINAL);
  await openTab('Plan');
  await until(() => expect(words()).toContain('The usage plan'));
  fireEvent.click(await tab('Session'));
  await until(() => expect(words()).toContain('the step file cannot be read'));
});

test('with no saved steps a divider stands by when its story started, never by the words of an event (AC3)', async () => {
  const activity = [event(1, 'Usage billing started story 1'), event(101, 'Usage billing started story 2')];
  const stories = [
    story('S1', 'Add the plan table', { started: '' }),
    story('S2', 'Meter the usage', { started: '2026-12-28T10:38:00Z' }),
  ];
  await openSession({ card: inTerminal, steps: [], detail: { readOnly: true, activity, stories } }, closers);
  await tab('Session');
  await until(() => expect(words()).toContain('Story 2 · Meter the usage'));
  expectInOrder('Usage billing started story 1', 'Story 2 · Meter the usage', 'Usage billing started story 2');
  expect(words(), 'a story with no start time has no divider of its own').not.toContain('Story 1 · Add the plan table');
});

test('two equal events of one second are two rows (AC3)', async () => {
  const said = vi.spyOn(console, 'error');
  const activity = [event(5, 'Usage billing started story 2'), event(5, 'Usage billing started story 2')];
  await openSession({ card: inTerminal, steps: [], detail: { readOnly: true, activity } }, closers);
  await tab('Session');
  await until(() => expect(words().split('Usage billing started story 2'), 'both rows').toHaveLength(3));
  expect(said.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([]);
  said.mockRestore();
});
