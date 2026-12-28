// The feature run screen of the built app, or of the packaged one, over a real worker: its feature line, agents and
// At a glance, how it follows its Feature, and the ways in and back (story 6jFMvcxCQQRv25q2).
import { expect, type Locator, type Page, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { askWorker, openApp, packaged } from './support/launch.js';
import { cardIn, decision, inQueueWorld, listsOf, needs, parkedRow, picture, show, startBuild } from './support/queue-app.js';
import {
  git, type QueueWorld, removeDir, runScreenshot, startWorker, tempDir, type Worker, writeBoardWorld, writeRunWorld,
  writeWhole,
} from './support/world.js';

const screen = (page: Page) => page.locator('main [data-screen="run"]');
const line = (page: Page) => page.locator('nav[aria-label="Feature line and threads"] ol > li');
const threads = (page: Page) => page.locator('nav[aria-label="Feature line and threads"]');
const glance = (page: Page) => page.locator('aside[aria-label="At a glance"]');
const fact = (page: Page, name: string) => glance(page).locator(`dt:text-is("${name}") + dd`);
const back = (page: Page, to: 'Board' | 'Focus') => screen(page).getByRole('button', { name: to, exact: true }).click();
const rail = (page: Page, project: string) =>
  page.getByRole('navigation', { name: 'Projects' }).getByRole('button').filter({ hasText: project });

// The app over a home that `write` has filled, once its board is there.
async function onBoard<World>(write: (home: string) => World, run: (page: Page, world: World, home: string) => Promise<void>): Promise<void> {
  const home = tempDir('harness-home-');
  try {
    const world = write(home);
    const opened = await openApp({ home });
    try {
      const page = await opened.app.firstWindow();
      await expect(page.getByText('Connected', { exact: true })).toBeVisible();
      await expect(page.locator('main section[aria-label="Board"]'), 'the board').toBeVisible();
      await run(page, world, home);
    } finally {
      await opened.close();
    }
  } finally {
    removeDir(home);
  }
}

test('the feature line and the agents on the left (AC1)', async () => {
  await onBoard(writeRunWorld, async (page, { sha }) => {
    await cardIn(page, 'Running', 'Usage billing').click();
    await expect(line(page)).toHaveCount(9);
    const labels = ['Plan gate', 'Story title 1', 'Story title 2', 'Story title 3', 'Story title 4', 'Story title 5', /review/i, 'Prove it', 'PR'];
    for (const [at, label] of labels.entries()) await expect(line(page).nth(at)).toContainText(label);
    await expect(line(page).nth(1)).toContainText(sha);
    await expect(line(page).nth(2)).toContainText('writing code');
    await expect(line(page).nth(3)).toContainText(/next/i);

    await expect(threads(page).getByText('Agents', { exact: true })).toBeVisible();
    await expect(threads(page).getByText('Sub-agents', { exact: true })).toBeVisible();
    await expect(threads(page).getByText('view only', { exact: true })).toBeVisible();
    const words = threads(page);
    for (const name of ['Orchestrator', 'story-builder', 'suite-runner', 'story-reviewer']) {
      await expect(words.getByText(name, { exact: true })).toBeVisible();
    }
    await expect(words.getByText('handed off to story-builder')).toBeVisible();
    await expect(words.getByText('working · write the code')).toBeVisible();
    await expect(words.getByText(/show them red · \d+m \d+s ago/)).toBeVisible();
    await expect(words.getByText('not used yet')).toBeVisible();

    await expect(fact(page, 'Branch')).toHaveText('feature/usage-work');
    await expect(fact(page, 'Stories')).toHaveText('1 of 5 committed');
    await expect(fact(page, 'Tests')).toHaveText(/41\D+42/);
    await picture(page, 'run');
  });
});

// The colours a token of tokens.css has in this window.
const token = (page: Page, name: string) => page.evaluate((n) => {
  const probe = document.body.appendChild(document.createElement('span'));
  probe.style.backgroundColor = `var(${n})`;
  const colour = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return colour;
}, name);

// The pill's own words and the ground they stand on.
async function expectPill(page: Page, words: string, ground: string, ink: string): Promise<void> {
  const pill = screen(page).getByText(words, { exact: true });
  await expect(pill).toHaveCount(1);
  const [behind, front] = await Promise.all([token(page, ground), token(page, ink)]);
  await expect.poll(() => pill.evaluate((element) => {
    let at: Element | null = element;
    while (at !== null && getComputedStyle(at).backgroundColor === 'rgba(0, 0, 0, 0)') at = at.parentElement;
    return [at === null ? '' : getComputedStyle(at).backgroundColor, getComputedStyle(element).color];
  }), words).toEqual([behind, front]);
}

test('the run bar pill in the design\'s colours, state by state of the files (AC2)', async () => {
  await onBoard(writeBoardWorld, async (page) => {
    const open = async (click: () => Promise<void>, words: string, ground: string, ink: string) => {
      await click();
      await expectPill(page, words, ground, ink);
      await back(page, 'Board');
    };
    const card = (column: string, title: string) => () => cardIn(page, column, title).click();
    const needName = (title: string) => () => needs(page).getByRole('button', { name: title, exact: true }).click();
    await open(card('Running', 'Building feature'), 'Building', '--blueBg', '--blueText');
    await open(needName('Asking feature'), 'Waiting on you', '--amberBg', '--amberText');
    await open(needName('Stuck feature'), 'Stuck', '--redBg', '--redText');
    await open(card('In PR', 'Shipped feature'), 'PR open · watching', '--violetBg', '--violetText');
    await open(card('Merged', 'Merged feature'), 'Merged', '--raised', '--text2');
    await open(card('Up next', 'Waiting feature'), 'Waiting', '--raised', '--text2');
    // No new step for 42 minutes: the pill says what the card says, and not that it is building.
    await open(card('Running', 'Quiet feature'), 'No new step for 42 min', '--raised', '--text2');
    await cardIn(page, 'Running', 'Quiet feature').click();
    await expect(screen(page).getByText('Building', { exact: true })).toHaveCount(0);
    await expect(line(page).nth(2)).toContainText('no new step');
    await picture(page, 'run-quiet');
  });
});

// The screenshot command, given a feature that stands in this list of the board before and after.
const shoot = async (world: QueueWorld, worker: Worker, fid: string, list: string): Promise<void> => {
  if (packaged) return;
  const into = tempDir('harness-shots-');
  try {
    expect(await listsOf(world, worker, fid), `${fid} is in ${list}`).toContain(list);
    const run = await runScreenshot(['--out', into, '--feature', `shop/${fid}`],
      { HARNESS_HOME: path.join(world.project, '..', '..'), HARNESS_WORKER_PORT: String(worker.port) });
    expect(run.code, run.output).toBe(0);
    expect(fs.readdirSync(into).sort()).toEqual(['board.png', 'run.png']);
    expect(await listsOf(world, worker, fid), `${fid} is still in ${list}`).toContain(list);
  } finally {
    removeDir(into);
  }
};

test('the run bar pill in the design\'s colours, pausing, paused and parked (AC2)', async () => {
  const features = [
    { fid: 'A', title: 'Working feature', stories: 2 },
    { fid: 'B', title: 'Asked feature', stories: 2 },
    { fid: 'C', title: 'Set aside feature', stories: 2, parked: true },
  ];
  await inQueueWorld({ features, slots: 3, first: 'works' }, async ({ page, world, worker }) => {
    await startBuild(world, worker, 'A');
    world.builds({ waits: 'Which way?' });
    await startBuild(world, worker, 'B');
    await expect(needs(page)).toContainText('Asked feature');
    // Named by the screenshot command while it is a Needs-you card.
    await shoot(world, worker, 'B', 'needsYou');
    await world.ask(worker, 'POST', '/api/features/shop/B/pause');
    await world.ask(worker, 'POST', '/api/features/shop/A/pause');

    await cardIn(page, 'Running', 'Working feature').click();
    const pausing = screen(page).getByText(/^Pausing · finishing .+ first$/);
    await expect(pausing).toHaveCount(1);
    await expectPill(page, await pausing.innerText(), '--amberBg', '--amberText');
    await back(page, 'Board');
    await cardIn(page, 'Running', 'Asked feature').click();
    await expectPill(page, 'Paused', '--raised', '--text2');
    await back(page, 'Board');
    await parkedRow(page).getByText('Set aside feature', { exact: true }).click();
    await expectPill(page, 'Parked by you', '--raised', '--text2');
    await back(page, 'Board');
    // Named while it is in the Parked row: the picture does not resume it.
    await shoot(world, worker, 'C', 'parked');
  });
});

interface Detail {
  readonly contextUsed: { readonly percent: number } | null;
}

const emit = (body: object) => ({ emit: body });
const usage = (tokens: number) =>
  ({ input_tokens: tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 });
const from = { parent_tool_use_id: 'toolu_agent', subagent_type: 'suite-runner', agent_id: 'agent-1' };
const assistant = (content: readonly object[], more: object = { parent_tool_use_id: null }, tokens?: number) => emit({
  type: 'assistant', message: { role: 'assistant', content, ...(tokens === undefined ? {} : { usage: usage(tokens) }) }, ...more,
});
const running = emit({ type: 'system', subtype: 'session_state_changed', state: 'running' });
const init = emit({ type: 'system', subtype: 'init', model: 'claude-test-1' });

// A build of the app's that does one thing each time the test says so.
const SCRIPT: readonly object[] = [
  { claim: true },
  { state: ['set', '--feature', '$FID', '--story', 'A-1', 'status=running', 'step=code'] },
  running, init,
  assistant([{ type: 'text', text: 'Starting.' }], { parent_tool_use_id: null }, 40_000),
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'Starting.', modelUsage: { 'claude-test-1': { contextWindow: 200_000 } } }),
  running, init,
  { gate: 'step' },
  assistant([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }], from),
  emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false }] }, ...from }),
  { gate: 'context' },
  assistant([], { parent_tool_use_id: null }, 78_000),
  { gate: 'never' },
];

test('the open run screen follows its feature (AC5)', async () => {
  const features = [{ fid: 'A', title: 'Followed feature', stories: 3 }];
  await inQueueWorld({ features, slots: 1, first: { script: SCRIPT } }, async ({ page, world, worker }) => {
    await startBuild(world, worker, 'A');
    const signal = (name: string) => fs.writeFileSync(path.join(world.project, '..', '..', 'claude', name), '');
    await cardIn(page, 'Running', 'Followed feature').click();
    await expect(line(page).nth(1)).toContainText('writing code');
    await expect(fact(page, 'Context')).toHaveText('20%');
    await expect(fact(page, 'Stories')).toHaveText('0 of 3 committed');
    await expect(threads(page).getByText('working · write the code')).toHaveCount(0);
    await page.evaluate(() => { (window as unknown as { mark: string }).mark = 'same page'; });
    await picture(page, 'run-before-follow');
    // About two seconds, the step, the event and the answer together.
    const soon = { timeout: 3_000 };

    // Only a step: no file of the card changes.
    signal('step');
    await expect(threads(page).getByText('working · write the code')).toBeVisible(soon);
    await expect(threads(page).getByText('handed off to suite-runner')).toBeVisible(soon);

    signal('context');
    await expect(fact(page, 'Context')).toHaveText('39%', soon);
    expect((await askWorker<Detail>(page, '/api/features/shop/A')).contextUsed?.percent).toBe(39);

    // A commit that writes nothing under tasks/.
    git(world.project, 'checkout', '-q', '-b', 'feature/A-work');
    fs.writeFileSync(path.join(world.project, 'first.txt'), 'work\n');
    git(world.project, 'add', 'first.txt');
    git(world.project, 'commit', '-q', '-m', 'Work\n\nStory: #A-1');
    const sha = git(world.project, 'rev-parse', '--short', 'HEAD');
    await expect(line(page).nth(1)).toContainText(sha, soon);
    await expect(fact(page, 'Stories')).toHaveText('1 of 3 committed', soon);

    // A changed state.
    const state = path.join(world.project, 'tasks', 'features', 'A', 'feature-state.md');
    writeWhole(state, fs.readFileSync(state, 'utf8').replace('story A-2: status=pending', 'story A-2: status=running step=tests'));
    await expect(line(page).nth(2)).toContainText('writing tests', soon);

    await picture(page, 'run-after-follow');
    expect(await page.evaluate(() => (window as unknown as { mark?: string }).mark), 'the page was not loaded again').toBe('same page');
  });
});

test('a card, a decision and a Running row open the run, back returns (AC6)', async () => {
  await onBoard(writeBoardWorld, async (page) => {
    const onRun = async (title: string) => {
      await expect(screen(page)).toHaveAttribute('data-run', /\//);
      await expect(screen(page).getByText(title, { exact: true })).toBeVisible();
    };
    const homeIs = async (name: 'board' | 'focus') => {
      await expect(page.locator(`main [data-screen="${name}"]`)).toBeVisible();
      await expect(rail(page, 'alpha'), 'the chosen project').toHaveAttribute('aria-current', 'true');
    };
    await rail(page, 'alpha').click();
    await picture(page, 'before-run');

    await cardIn(page, 'Running', 'Building feature').click();
    await onRun('Building feature');
    await picture(page, 'on-run');
    await back(page, 'Board');
    await homeIs('board');
    await picture(page, 'after-run');

    await needs(page).locator('article').filter({ hasText: 'Stuck feature' })
      .getByRole('button', { name: 'Open', exact: true }).click();
    await onRun('Stuck feature');
    await back(page, 'Board');
    await homeIs('board');

    await show(page, 'Focus');
    const asked = await decision(page).innerText();
    await decision(page).getByRole('button', { name: /^(Open|Open chat|Review the plan)$/ }).click();
    await expect(screen(page)).toBeVisible();
    await back(page, 'Focus');
    await homeIs('focus');
    await expect(decision(page), 'the same decision').toHaveText(asked, { useInnerText: true });

    await page.locator('main section[aria-label="Running"] button').filter({ hasText: 'Building feature' }).click();
    await onRun('Building feature');
    await back(page, 'Focus');
    await homeIs('focus');
  });
});

test('a waiting feature and a tracker-only one open their run screens (AC4)', async () => {
  await onBoard(writeBoardWorld, async (page) => {
    await cardIn(page, 'Up next', 'Waiting feature').click();
    await expect(screen(page)).toContainText('Not started.');
    await expect(screen(page)).not.toContainText(/unknown feature|404/);
    await picture(page, 'run-waiting');

    // A task file and no folder of its own: the running "Base feature" is another one.
    await back(page, 'Board');
    await cardIn(page, 'Up next', 'Base feature').click();
    await expect(screen(page)).toContainText('Base feature');
    await expect(screen(page)).toContainText('Not started.');
    await expect(screen(page)).not.toContainText(/unknown feature|404/);
  });
});

test('the screenshot command writes run.png of a running or a named feature (AC1)', async () => {
  test.skip(packaged, 'the screenshot command is not part of the packaged app');
  const home = tempDir('harness-home-');
  const out = tempDir('harness-shots-');
  try {
    writeRunWorld(home);
    const worker = await startWorker(home);
    try {
      const env = { HARNESS_HOME: home, HARNESS_WORKER_PORT: String(worker.port) };
      for (const [folder, args] of [['running', []], ['named', ['--feature', 'billing/usage']]] as const) {
        const into = path.join(out, folder);
        const run = await runScreenshot(['--out', into, ...args], env);
        expect(run.code, run.output).toBe(0);
        expect(fs.readdirSync(into).sort()).toEqual(['board.png', 'run.png']);
        expect(fs.readFileSync(path.join(into, 'run.png')).equals(fs.readFileSync(path.join(into, 'board.png'))), 'two different screens').toBe(false);
      }
    } finally {
      await worker.stop();
    }
  } finally {
    removeDir(home);
    removeDir(out);
  }
});

test('Enter and Space on each way in open the run and stay there, and Enter on back returns (AC6)', async () => {
  const features = [
    { fid: 'A', title: 'Working feature', stories: 2 },
    { fid: 'C', title: 'Set aside feature', stories: 2, parked: true },
  ];
  await inQueueWorld({ features, slots: 3, first: 'works' }, async ({ page, world, worker }) => {
    await startBuild(world, worker, 'A');
    const ways = [
      { what: 'a Parked name', control: () => parkedRow(page).getByText('Set aside feature', { exact: true }) },
      { what: 'a card', control: () => cardIn(page, 'Running', 'Working feature') },
    ];
    await expect(cardIn(page, 'Running', 'Working feature')).toBeVisible();
    for (const { what, control } of ways) {
      for (const key of ['Enter', 'Space']) {
        await control().focus();
        await page.keyboard.press(key);
        const way = screen(page).getByRole('button', { name: 'Board', exact: true });
        await expect(way, `${key} on ${what} opens the run`).toBeFocused();
        await expect(screen(page), `${key} on ${what} stays there`).toBeVisible();
        await page.keyboard.press(key);
        await expect(page.locator('main [data-screen="board"]'), `${key} on back`).toBeVisible();
        await expect(control(), `the keyboard is back on ${what}`).toBeFocused();
      }
    }
    await show(page, 'Focus');
    const row = page.locator('main section[aria-label="Running"] button').filter({ hasText: 'Working feature' });
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(screen(page).getByRole('button', { name: 'Focus', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(row).toBeFocused();
  });
});

test('a Needs-you card and a Focus decision give the keyboard back to the button pressed (AC6)', async () => {
  await onBoard(writeBoardWorld, async (page) => {
    const round = async (control: Locator, home: 'Board' | 'Focus') => {
      await control.focus();
      await page.keyboard.press('Enter');
      await expect(screen(page).getByRole('button', { name: home, exact: true })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(control).toBeFocused();
    };
    const stuck = needs(page).locator('article').filter({ hasText: 'Stuck feature' });
    await round(stuck.getByRole('button', { name: 'Open', exact: true }), 'Board');
    await round(stuck.getByRole('button', { name: 'Stuck feature', exact: true }), 'Board');
    await show(page, 'Focus');
    await round(decision(page).getByRole('button', { name: /^(Open|Open chat|Review the plan)$/ }), 'Focus');
  });
});
