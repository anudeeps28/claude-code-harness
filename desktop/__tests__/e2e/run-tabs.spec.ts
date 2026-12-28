// The tabs of the run screen in the built app, or the packaged one, over a real worker: Session, the peek at an
// agent, Changes, Plan, hostile text, and how the open tab follows its feature (story 6j2VRX4JVGrRFvMR).
import { expect, type Locator, type Page, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { type OpenApp, openApp } from './support/launch.js';
import { cardIn, inQueueWorld, picture, startBuild } from './support/queue-app.js';
import { HOSTILE, PLAN, stepsText, type TabsOptions, type TabsWorld, writeTabsWorld } from './support/tabs-world.js';
import { desktopDir, removeDir, tempDir, writeWhole } from './support/world.js';

// What is not there yet fails soon.
const SOON = { timeout: 5_000 };

const screen = (page: Page) => page.locator('main [data-screen="run"]');
const tabOf = (page: Page, name: 'Session' | 'Changes' | 'Plan') => screen(page).getByRole('tab', { name, exact: true });
const rows = (page: Page, text: string) => screen(page).locator('details').filter({ has: page.locator('summary', { hasText: text }) });
const box = (page: Page) => screen(page).getByRole('textbox', { name: 'Message the run' });

async function openTab(page: Page, name: 'Session' | 'Changes' | 'Plan'): Promise<void> {
  await expect(tabOf(page, name), `the ${name} tab`).toBeVisible(SOON);
  await tabOf(page, name).click();
  await expect(tabOf(page, name)).toHaveAttribute('aria-selected', 'true');
}

async function peekAt(page: Page, name: string): Promise<void> {
  const button = screen(page).getByRole('button', { name: `Peek at ${name}, view only`, exact: true });
  await expect(button, `the button to peek at ${name}`).toBeVisible(SOON);
  await button.click();
}

type Size = readonly [number, number];

// The content of a window on a small CI display is at most about 645 high: a taller one asked for never comes.
const HIGH = 640;

async function resize(app: OpenApp, page: Page, [width, height]: Size): Promise<void> {
  await app.app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(size[0]!, size[1]!);
  }, [width, height]);
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([width, height]);
}

// What the window shows, not the whole page; colours that are fading are shown as they end.
const windowPicture = (page: Page, name: string) => page.screenshot({
  path: path.join(desktopDir, 'dist', 'screenshots', `${name}-${process.platform}.png`), animations: 'disabled',
});

// The app follows the computer's colours until the person picks: a picture is taken in the ones asked for.
async function colours(page: Page, wanted: 'light' | 'dark'): Promise<void> {
  const button = page.getByRole('button', { name: `Switch to ${wanted} mode`, exact: true });
  if (await button.isVisible()) await button.click();
}

// The app on the run screen of the feature in the tabs world; `requests` holds every address the page asks for.
// With `size`, the window has it before the feature is opened.
async function onTabs(
  options: TabsOptions & { readonly size?: Size },
  run: (page: Page, world: TabsWorld, requests: string[], app: OpenApp) => Promise<void>,
): Promise<void> {
  const home = tempDir('harness-home-');
  try {
    const world = writeTabsWorld(home, options);
    const opened = await openApp({ home });
    try {
      const page = await opened.app.firstWindow();
      const requests: string[] = [];
      page.on('request', (request) => requests.push(request.url()));
      await expect(page.getByText('Connected', { exact: true })).toBeVisible();
      if (options.size !== undefined) await resize(opened, page, options.size);
      await cardIn(page, 'Running', options.hostile === true ? HOSTILE.title : 'Usage billing').click();
      await expect(screen(page)).toBeVisible();
      await run(page, world, requests, opened);
    } finally {
      await opened.close();
    }
  } finally {
    removeDir(home);
  }
}

test('the peek composer wording (AC2)', async () => {
  await onTabs({}, async (page) => {
    await expect(box(page), 'companion: the normal composer').toBeVisible(SOON);
    await peekAt(page, 'story-builder');
    await expect(screen(page)).toContainText('Peeking at story-builder · view only.', SOON);
    await expect(screen(page).getByRole('button', { name: 'Back to orchestrator', exact: true })).toBeVisible();
    await expect(screen(page))
      .toContainText("Sub-agents can't be messaged. Tell the orchestrator and it passes it on at the next step.");
    const message = screen(page).getByRole('button', { name: 'Message the orchestrator', exact: true });
    await expect(message).toBeDisabled();
    await expect(box(page), 'the normal composer is gone').toHaveCount(0);
    await expect(screen(page).getByText('To the orchestrator · read at its next step')).toBeHidden();
    await picture(page, 'run-peek-composer');
    await screen(page).getByRole('button', { name: 'Back to orchestrator', exact: true }).click();
    await expect(box(page)).toBeVisible(SOON);
  });
});

test("the Session tab lists the run's steps (AC3)", async () => {
  await onTabs({}, async (page) => {
    await expect(tabOf(page, 'Session'), 'the Session tab').toHaveAttribute('aria-selected', 'true', SOON);
    await expect(rows(page, 'echo call-250z'), 'the last of 250 steps').toHaveCount(1, SOON);
    await expect(screen(page)).toContainText('Story 2 · Story title 2');
    await expect(screen(page)).toContainText('The meter tests pass now.');
    await expect(screen(page)).toContainText('To-do · story 2');
    for (const line of ['Write the tests', 'Show them red', 'Write the code', 'Show them green', 'Two reviews', 'Commit']) {
      await expect(screen(page).getByText(line, { exact: true })).toBeVisible();
    }
    await expect(screen(page).getByText('Write the interface', { exact: true })).toHaveCount(0);
    await expect(screen(page)).not.toContainText('its steps are not saved');

    const last = rows(page, 'echo call-250z');
    await expect(last.getByText('full output of call 250')).toBeHidden();
    await last.locator('summary').click();
    await expect(last).toContainText('full output of call 250');
    await expect(last.getByText(/full output of call 250/)).toBeVisible();
    await picture(page, 'run-session');
  });
});

test('a run started in a terminal says that its steps are not saved (AC3)', async () => {
  await onTabs({ steps: false }, async (page) => {
    await expect(screen(page))
      .toContainText('This run was started in a terminal, so its steps are not saved.', SOON);
    await expect(screen(page)).toContainText('Story 1 · Story title 1');
    await expect(screen(page)).toContainText('Usage billing: story 1 committed');
    await picture(page, 'run-session-no-steps');
  });
});

test('a clicked sub-agent shows its steps, read-only (AC4)', async () => {
  await onTabs({}, async (page) => {
    await peekAt(page, 'story-builder');
    await expect(rows(page, 'src/meter.ts')).toHaveCount(1, SOON);
    const edit = rows(page, 'src/meter.ts').locator('summary');
    await expect(edit).toContainText('Edit');
    await expect(edit).toContainText('Edited the meter');
    await expect(edit).toContainText(/\d{1,2}:\d{2}/);
    await expect(screen(page)).toContainText('Thinking before 243.');
    await expect(screen(page).locator('details'), "the builder's three steps").toHaveCount(3);
    await expect(screen(page), "the suite-runner's step is not listed").not.toContainText('call-241z');
    await expect(screen(page)).not.toContainText('call-250z');
    await expect(box(page)).toHaveCount(0);
    await expect(screen(page).getByRole('button', { name: 'Back to orchestrator', exact: true })).toBeVisible();
    await picture(page, 'run-peek');
  });
});

// The nearest ground behind the words that is not transparent.
const ground = (line: Locator) => line.evaluate((element) => {
  let at: Element | null = element;
  while (at !== null && getComputedStyle(at).backgroundColor === 'rgba(0, 0, 0, 0)') at = at.parentElement;
  return at === null ? '' : getComputedStyle(at).backgroundColor;
});

test("Changes shows the branch's files and their diffs (AC5)", async () => {
  await onTabs({}, async (page, { stat }) => {
    console.log('git diff --stat of the fixture:\n', stat);
    await openTab(page, 'Changes');
    for (const file of ['keep.ts', 'new.ts', 'page.html', 'gone.txt', 'old-name.txt', 'new-name.txt', 'logo.bin']) {
      await expect(screen(page).getByText(file).first(), file).toBeVisible(SOON);
    }
    await screen(page).getByText('keep.ts').first().click();
    const added = screen(page).getByText('export const rounded = true;');
    const removed = screen(page).getByText('export const rounded = false;');
    await expect(added).toBeVisible(SOON);
    await expect(removed).toBeVisible();
    const kept = screen(page).getByText('export const unit = 1;');
    const grounds = await Promise.all([ground(added), ground(removed), ground(kept)]);
    expect(new Set(grounds).size, `added, removed and kept lines are coloured apart: ${grounds.join(' | ')}`).toBe(3);
    await picture(page, 'run-changes');

    await screen(page).getByText('gone.txt').first().click();
    await expect(screen(page).getByText('gone line 1', { exact: false }).first()).toBeVisible(SOON);
    await screen(page).getByText('logo.bin').first().click();
    await expect(screen(page).getByText(/binary/i).first()).toBeVisible(SOON);
    await expect(screen(page).locator('li', { hasText: 'logo.bin' }).locator('button')).toContainText('binary');
    await windowPicture(page, 'run-changes-binary');
    await screen(page).getByText('new-name.txt').first().click();
    await picture(page, 'run-changes-renamed');
  });
});

test('the Plan tab shows the plan with its tables and version (AC6)', async () => {
  await onTabs({}, async (page) => {
    await openTab(page, 'Plan');
    await expect(screen(page).locator('table')).toHaveCount(30, SOON);
    await expect(screen(page).getByText(/^Plan v\d+$/)).toBeVisible();
    const top = async (words: string) => (await screen(page).getByText(words, { exact: true }).first().boundingBox())!.y;
    expect(await top('Interface changes:'), "the plan's own line break").toBeGreaterThan((await top('Modules touched:')) + 10);
    await colours(page, 'light');
    await windowPicture(page, 'run-plan-light');
    await colours(page, 'dark');
    await windowPicture(page, 'run-plan-dark');
  });
});

test('hostile patch, plan, title and step stay text (AC7)', async () => {
  await onTabs({ hostile: true }, async (page, _world, requests) => {
    await expect(screen(page).getByText(HOSTILE.title, { exact: true }).first(), 'the title').toBeVisible(SOON);
    await expect(rows(page, HOSTILE.command), 'the step').toHaveCount(1, SOON);
    await expect(screen(page)).toContainText(HOSTILE.message);
    await picture(page, 'run-hostile-session');

    await openTab(page, 'Plan');
    await expect(screen(page)).toContainText(HOSTILE.plan, SOON);
    await expect(screen(page)).toContainText('<img src=https://example.invalid/a.png onerror=window.planRan=1>');
    await expect(screen(page).locator('img, script, iframe, a[href]')).toHaveCount(0);
    await picture(page, 'run-hostile-plan');

    await openTab(page, 'Changes');
    await screen(page).getByText('page.html').first().click();
    await expect(screen(page)).toContainText(HOSTILE.patch, SOON);
    await expect(screen(page).locator('img, script')).toHaveCount(0);
    await picture(page, 'run-hostile-changes');

    await expect(page.locator('body img')).toHaveCount(0);
    const ran = await page.evaluate(() => Object.keys(window).filter((key) => /(step|plan|patch|message|subject)Ran|^sample$/.test(key)));
    expect(ran, 'nothing ran').toEqual([]);
    const elsewhere = requests.filter((url) => !/^(app:\/\/harness\/|http:\/\/127\.0\.0\.1:\d+\/|data:)/.test(url));
    expect(elsewhere, 'no request beyond the worker and the app').toEqual([]);
    expect(requests.length, 'companion: the requests were seen').toBeGreaterThan(0);
  });
});

const emit = (body: object) => ({ emit: body });
const assistant = (content: readonly object[]) =>
  emit({ type: 'assistant', message: { role: 'assistant', content }, parent_tool_use_id: null });

// A build of the app's that runs one command when the test says so.
const SCRIPT: readonly object[] = [
  { claim: true },
  { state: ['set', '--feature', '$FID', '--story', 'A-1', 'status=running', 'step=code'] },
  emit({ type: 'system', subtype: 'session_state_changed', state: 'running' }),
  emit({ type: 'system', subtype: 'init', model: 'claude-test-1' }),
  { gate: 'step' },
  assistant([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo followed-z' } }]),
  emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false }] }, parent_tool_use_id: null }),
  { gate: 'never' },
];

// Puts the element in the middle of the window and says where it then stands.
async function readFrom(line: Locator): Promise<number> {
  await line.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  return (await line.boundingBox())!.y;
}

const stays = async (line: Locator, y: number, what: string) => {
  const now = (await line.boundingBox())!.y;
  console.log(`${what}: the line read stood at ${y}, now at ${now}`);
  expect(Math.abs(now - y), what).toBeLessThanOrEqual(2);
};

test('the open tab follows its feature and keeps its place (AC8)', async () => {
  const features = [{ fid: 'A', title: 'Followed feature', stories: 2 }];
  let feature = '';
  await inQueueWorld({
    features, slots: 1, first: { script: SCRIPT },
    before: async (world) => {
      feature = path.join(world.project, 'tasks', 'features', 'A');
      fs.writeFileSync(path.join(feature, 'steps.jsonl'), stepsText());
      fs.writeFileSync(path.join(feature, 'plan.md'), PLAN);
    },
  }, async ({ page, world, worker }) => {
    await startBuild(world, worker, 'A');
    await cardIn(page, 'Running', 'Followed feature').click();
    await expect(rows(page, 'echo call-250z')).toHaveCount(1, SOON);
    await page.evaluate(() => { (window as unknown as { mark: string }).mark = 'same page'; });

    const read = rows(page, 'echo call-180z');
    const stepY = await readFrom(read);
    await expect(rows(page, 'echo call-250z'), 'there is something to scroll').not.toBeInViewport();
    await picture(page, 'run-follow-before-step');
    fs.writeFileSync(path.join(world.project, '..', '..', 'claude', 'step'), '');
    await expect(rows(page, 'echo followed-z'), 'the new step').toHaveCount(1, SOON);
    await stays(read, stepY, 'after a new step');
    await expect(tabOf(page, 'Session')).toHaveAttribute('aria-selected', 'true');
    await picture(page, 'run-follow-after-step');

    await openTab(page, 'Plan');
    const line = screen(page).getByText('Line 4 of part 15: the meter counts each call once.', { exact: true });
    const planY = await readFrom(line);
    // The window only: a picture of the whole page shrinks the window to nothing for a moment, which moves the page.
    await windowPicture(page, 'run-follow-before-plan');
    writeWhole(path.join(feature, 'plan.md'), `${PLAN}\n## Added\n\nThe plan was edited just now.\n`);
    await expect(screen(page).getByText('The plan was edited just now.')).toHaveCount(1, SOON);
    await expect(tabOf(page, 'Plan')).toHaveAttribute('aria-selected', 'true');
    await stays(line, planY, 'after a plan edit');
    expect(await page.evaluate(() => (window as unknown as { mark?: string }).mark), 'the page was not loaded again').toBe('same page');
    await picture(page, 'run-follow-after-plan');
  });
});

// How far the element reaches behind the bars at the top and the bottom of the run screen: 0 when nothing covers it.
const covered = (target: Locator) => target.evaluate((element) => {
  const box = element.getBoundingClientRect();
  const main = element.closest('[data-screen="run"]')!;
  const under = main.querySelector('.run-tabs')!.getBoundingClientRect().bottom;
  const over = main.querySelector('.run-foot')!.getBoundingClientRect().top;
  return Math.max(0, Math.round(under - box.top), Math.round(box.bottom - over));
});

const toEnd = (page: Page) => page.evaluate(() => {
  const column = document.querySelector('.run-centre')!.getBoundingClientRect();
  window.scrollTo(0, window.scrollY + column.bottom - window.innerHeight);
});

// A side column taller than the window below the run bar scrolls by itself: only it is scrolled, never the page.
const scrollColumnTo = (target: Locator) => target.evaluate((element) => {
  const column = element.closest('.run-stick')!;
  const at = element.getBoundingClientRect();
  const seen = column.getBoundingClientRect();
  if (at.bottom > seen.bottom) column.scrollTop += Math.ceil(at.bottom - seen.bottom);
  else if (at.top < seen.top) column.scrollTop += Math.floor(at.top - seen.top);
});

test('at the end of a long run the way back, the status and the agents stay in reach (AC3)', async () => {
  await onTabs({ size: [1440, HIGH] }, async (page, _world, _requests, app) => {
    await expect(rows(page, 'echo call-250z')).toHaveCount(1, SOON);
    await colours(page, 'light');
    for (const size of [[1440, HIGH], [1000, HIGH], [700, HIGH]] as const) {
      const [width] = size;
      await resize(app, page, size);
      await toEnd(page);
      await windowPicture(page, `run-end-${width}`);
      const back = screen(page).getByRole('button', { name: 'Board', exact: true });
      await expect(back, `Back at ${width}`).toBeInViewport({ ratio: 1 });
      await back.click({ trial: true, ...SOON });
      await expect(screen(page).locator('.run-pill'), `the status at ${width}`).toBeInViewport({ ratio: 1 });
      await expect(tabOf(page, 'Session'), `the tabs at ${width}`).toBeInViewport({ ratio: 1 });
      await tabOf(page, 'Session').click({ trial: true, ...SOON });
      expect(await covered(rows(page, 'echo call-250z')), `the last step at ${width}`).toBe(0);
      const agent = screen(page).getByRole('button', { name: 'Peek at story-builder, view only', exact: true });
      if (width > 700) {
        const topOf = async (part: string) => (await screen(page).locator(part).boundingBox())!.y;
        expect(await topOf('.run-side'), `the agents beside the session at ${width}`).toBe(await topOf('.run-centre'));
        const pageAt = await page.evaluate(() => window.scrollY);
        await scrollColumnTo(agent);
        await expect(agent, `an agent at ${width}`).toBeInViewport({ ratio: 1 });
        await agent.click({ trial: true, ...SOON });
        expect(await page.evaluate(() => window.scrollY), `the page is still at the end at ${width}`).toBe(pageAt);
      } else {
        await expect(agent, 'where the columns stack, the side columns scroll away').not.toBeInViewport();
      }
      if (width === 1440) await expect(screen(page).getByRole('heading', { name: 'At a glance' })).toBeInViewport({ ratio: 1 });
    }
  });
});

test('in a narrow window a run opens at the end of its session, not past it (AC3)', async () => {
  await onTabs({ size: [700, HIGH] }, async (page) => {
    await expect(rows(page, 'echo call-250z')).toBeInViewport({ ratio: 1, ...SOON });
    await expect(box(page), 'the composer').toBeInViewport({ ratio: 1 });
    await expect(screen(page).getByRole('heading', { name: 'At a glance' })).not.toBeInViewport();
  });
});

test('a row reached by keyboard is not behind a bar (AC3)', async () => {
  await onTabs({ size: [1000, HIGH] }, async (page) => {
    const last = rows(page, 'echo call-250z').locator('summary');
    await expect(last).toBeVisible(SOON);
    await last.focus();
    for (const key of ['Shift+Tab', 'Tab']) {
      for (let press = 1; press <= 25; press += 1) {
        await page.keyboard.press(key);
        const focused = screen(page).locator('summary:focus');
        await expect(focused, 'a row has the keyboard').toHaveCount(1);
        expect(await covered(focused), `${key} ${press}`).toBe(0);
      }
    }
  });
});

const call = (id: string, command: string, result: string) => [
  assistant([{ type: 'tool_use', id, name: 'Bash', input: { command } }]),
  emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: result, is_error: false }] }, parent_tool_use_id: null }),
];

const MANY_LINES = Array.from({ length: 12 }, (_, i) => `output line ${i + 1}`).join('\n');

// A build that runs one command at the first word from the test and three at the second.
const TWICE: readonly object[] = [
  ...SCRIPT.slice(0, 4),
  { gate: 'one' }, ...call('t1', 'echo followed-1z', MANY_LINES),
  { gate: 'two' }, ...call('t2', 'echo followed-2z', 'ok'), ...call('t3', 'echo followed-3z', 'ok'), ...call('t4', 'echo followed-4z', 'ok'),
  { gate: 'never' },
];

const five = (gate: string) => [1, 2, 3, 4, 5].flatMap((n) => call(`${gate}${n}`, `echo ${gate}-${n}z`, 'ok'));

// A build that runs five commands at each of two words from the test.
const FIVES: readonly object[] = [
  ...SCRIPT.slice(0, 4),
  { gate: 'one' }, ...five('one'),
  { gate: 'two' }, ...five('two'),
  { gate: 'never' },
];

const HELD = [1, 2, 3, 4, 5, 6, 7, 8];

// A build whose commands each start at one word from the test and end at another, so their running row stands a while.
const SLOW: readonly object[] = [
  ...SCRIPT.slice(0, 4),
  ...HELD.flatMap((n) => {
    const [started, ended] = call(`h${n}`, `echo held-${n}z`, 'ok');
    return [{ gate: `start-${n}` }, started!, { gate: `end-${n}` }, ended!];
  }),
  { gate: 'never' },
];

interface Followed {
  readonly page: Page;
  readonly app: OpenApp;
  // Lets the build go on past that gate.
  readonly go: (gate: string) => void;
}

// The app on the run screen of a build with `count` saved steps.
async function onBuild(count: number, run: (followed: Followed) => Promise<void>, script = TWICE): Promise<void> {
  const features = [{ fid: 'A', title: 'Followed feature', stories: 2 }];
  await inQueueWorld({
    features, slots: 1, first: { script },
    before: async (world) => {
      fs.writeFileSync(path.join(world.project, 'tasks', 'features', 'A', 'steps.jsonl'), stepsText(false, count));
    },
  }, async ({ page, app, world, worker }) => {
    await startBuild(world, worker, 'A');
    await cardIn(page, 'Running', 'Followed feature').click();
    await expect(rows(page, `echo call-${count}z`)).toHaveCount(1, SOON);
    await run({ page, app, go:(gate) => fs.writeFileSync(path.join(world.project, '..', '..', 'claude', gate), '') });
  });
}

test('someone at the end is taken along to a new step, and an opened row stays where it is (AC8)', async () => {
  await onBuild(250, async ({ page, go }) => {
    await expect(rows(page, 'echo call-250z')).toBeInViewport(SOON);
    go('one');
    const followed = rows(page, 'echo followed-1z');
    await expect(followed, 'the new step is in sight').toBeInViewport({ ratio: 1, ...SOON });
    const summary = followed.locator('summary');
    await summary.click();
    // In its detail: the row itself says "output line 1" right before a time, which may start with a 2.
    await expect(followed.locator('pre', { hasText: 'output line 12' })).toBeVisible();
    const y = (await summary.boundingBox())!.y;
    go('two');
    await expect(rows(page, 'echo followed-4z'), 'the later steps').toHaveCount(1, SOON);
    await stays(summary, y, 'the opened row');
  });
});

test('reading in the middle of more than one window of steps, the line stays while steps arrive (AC8)', async () => {
  await onBuild(400, async ({ page, go }) => {
    await expect(rows(page, 'echo call-50z'), 'companion: not every step is drawn').toHaveCount(0);
    const read = rows(page, 'echo call-250z');
    const y = await readFrom(read);
    await expect(rows(page, 'echo call-400z'), 'there is something to scroll').not.toBeInViewport();
    go('one');
    await expect(rows(page, 'echo followed-1z')).toHaveCount(1, SOON);
    go('two');
    await expect(rows(page, 'echo followed-4z')).toHaveCount(1, SOON);
    await stays(read, y, 'after new steps');
    await expect(rows(page, 'echo followed-4z')).not.toBeInViewport();
  });
});

// Scrolls until the element's top stands at `top`, and waits until the page has heard of it.
const scrollTopTo = (target: Locator, top: number) => target.evaluate((element, wanted) => new Promise<void>((heard) => {
  window.addEventListener('scroll', () => heard(), { once: true });
  window.scrollBy(0, element.getBoundingClientRect().top - wanted);
}), top);

// How much of the page is still to come below the window.
const pageBelow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight - window.scrollY);

test('in a narrow window what is read below the session stays while steps arrive (AC8)', async () => {
  await onBuild(250, async ({ page, app, go }) => {
    await resize(app, page, [700, 400]);
    const heading = screen(page).getByRole('heading', { name: 'At a glance' });
    await scrollTopTo(heading, 190);
    const headingY = (await heading.boundingBox())!.y;
    await expect(heading, 'companion: it is what is read').toBeInViewport({ ratio: 1 });
    expect(await pageBelow(page), 'companion: it is not the foot of the page').toBeGreaterThan(50);
    go('one');
    await expect(rows(page, 'echo one-5z'), 'the new steps').toHaveCount(1, SOON);
    await stays(heading, headingY, 'At a glance in the middle of the window');

    // Further than the page goes: to its foot.
    await scrollTopTo(heading, -1_000);
    expect(await pageBelow(page), 'companion: it is the foot of the page').toBeLessThanOrEqual(1);
    const bottomY = (await heading.boundingBox())!.y;
    go('two');
    await expect(rows(page, 'echo two-5z'), 'the later steps').toHaveCount(1, SOON);
    await stays(heading, bottomY, 'At a glance at the foot of the page');
  }, FIVES);
});

// Runs those commands one by one, each seen running before it ends and saved after.
async function runHeld({ page, go }: Followed, commands: readonly number[]): Promise<void> {
  for (const n of commands) {
    const row = rows(page, `echo held-${n}z`);
    go(`start-${n}`);
    await expect(row.locator('summary'), `command ${n} is running`).toContainText('running', SOON);
    go(`end-${n}`);
    await expect(row.locator('summary'), `command ${n} is saved`).not.toContainText('running', SOON);
    await expect(row).toHaveCount(1, SOON);
  }
}

test('in a narrow window what is read below the session stays while running commands come and go (AC8)', async () => {
  await onBuild(250, async (followed) => {
    const { page, app } = followed;
    // So low that the page goes on below what is read, with next to nothing of the session in sight: else the browser
    // itself holds the page when the running row goes.
    await resize(app, page, [700, 250]);
    const heading = screen(page).getByRole('heading', { name: 'At a glance' });
    await scrollTopTo(heading, 60);
    const headingY = (await heading.boundingBox())!.y;
    await expect(heading, 'companion: it is what is read').toBeInViewport({ ratio: 1 });
    expect(await pageBelow(page), 'companion: the page goes on below').toBeGreaterThan(50);
    await runHeld(followed, HELD.slice(0, 4));
    await stays(heading, headingY, 'At a glance under the session, after four commands');

    // Further than the page goes: to its foot.
    await scrollTopTo(heading, -1_000);
    const bottomY = (await heading.boundingBox())!.y;
    await runHeld(followed, HELD.slice(4));
    await stays(heading, bottomY, 'At a glance at the foot, after four commands');
  }, SLOW);
});

test('in a narrow window someone at the end of the session stays there while running commands come and go (AC8)', async () => {
  await onBuild(250, async (followed) => {
    const { page, app } = followed;
    await resize(app, page, [700, HIGH]);
    await screen(page).locator('.run-centre').evaluate((element) => element.scrollIntoView({ block: 'end' }));
    await expect(rows(page, 'echo call-250z')).toBeInViewport(SOON);
    await runHeld(followed, HELD);
    await expect(rows(page, 'echo held-8z'), 'the newest step').toBeInViewport({ ratio: 1, ...SOON });
    await expect(box(page), 'the composer').toBeInViewport({ ratio: 1 });
  }, SLOW);
});

// Keeps scroll events from the app until they are let through again, as when drawings come faster than frames.
async function holdScrollEvents(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const w = window as unknown as { letScroll: () => void };
    const hold = (event: Event) => event.stopImmediatePropagation();
    window.addEventListener('scroll', hold, { capture: true });
    w.letScroll = () => {
      window.removeEventListener('scroll', hold, { capture: true });
      document.dispatchEvent(new Event('scroll', { bubbles: true }));
    };
  });
  return () => page.evaluate(() => (window as unknown as { letScroll: () => void }).letScroll());
}

test('someone at the end is still taken along when a step is drawn before the scroll event of the row that went (AC8)', async () => {
  await onBuild(250, async (followed) => {
    const { page, app } = followed;
    await resize(app, page, [1440, HIGH]);
    await expect(rows(page, 'echo call-250z')).toBeInViewport({ ratio: 1, ...SOON });
    // The app may still be about to hear of the new size.
    await expect.poll(() => pageBelow(page), { message: 'companion: it is the end of the page', ...SOON })
      .toBeLessThanOrEqual(1);
    // More than one command: after a single one the browser itself takes the page back to where it was.
    const letThrough = await holdScrollEvents(page);
    await runHeld(followed, HELD.slice(0, 7));
    await letThrough();
    await expect(rows(page, 'echo held-7z'), 'the newest step').toBeInViewport({ ratio: 1, ...SOON });
    await runHeld(followed, [8]);
    await expect(rows(page, 'echo held-8z'), 'the step after it').toBeInViewport({ ratio: 1, ...SOON });
    expect(await pageBelow(page), 'the end of the page').toBeLessThanOrEqual(1);
  }, SLOW);
});

// How far the element reaches under the run bar.
const underBar = (target: Locator) => target.evaluate((element) => {
  const bar = element.closest('[data-screen="run"]')!.querySelector('.run-bar')!.getBoundingClientRect();
  return Math.max(0, Math.round(bar.bottom - element.getBoundingClientRect().top));
});

test('where the columns stack, an agent reached by keyboard is not behind the run bar (AC3)', async () => {
  await onTabs({ size: [700, HIGH] }, async (page) => {
    const before = screen(page).locator('button.agent').first();
    const agent = screen(page).getByRole('button', { name: 'Peek at story-builder, view only', exact: true });
    await expect(agent).toBeVisible(SOON);
    await expect(rows(page, 'echo call-250z')).toBeInViewport(SOON);
    await before.evaluate((element) => element.focus({ preventScroll: true }));
    // Half of the button stands under the bar.
    await agent.evaluate((element) => {
      const bar = document.querySelector('.run-bar')!.getBoundingClientRect();
      window.scrollBy(0, element.getBoundingClientRect().top - bar.bottom + 20);
    });
    expect(await underBar(agent), 'companion: it starts covered').toBeGreaterThan(0);
    for (let press = 0; press < 5 && !(await agent.evaluate((e) => e === document.activeElement)); press += 1) {
      await page.keyboard.press('Tab');
    }
    await expect(agent).toBeFocused();
    expect(await underBar(agent), 'the focused agent').toBe(0);
  });
});
