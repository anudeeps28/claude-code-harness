// "Is it finished?" in the built app over a real worker and real project files, with a stand-in for `claude` (story
// 6jG5GQRCQP6Hc7H2: AC3, AC8, AC9). The Yes, Pause and Resume are only ever pressed on the screen.
import { expect, type Locator, type Page, test } from '@playwright/test';
import path from 'node:path';
import { openApp, packaged } from './support/launch.js';
import { desktopDir, type Ending, type FinishedWorld, removeDir, tempDir, type Worker, writeFinishedWorld } from './support/world.js';

const kind = packaged ? 'packaged' : 'built';
const picture = (page: Page, name: string) => page.screenshot({
  path: path.join(desktopDir, 'dist', 'screenshots', `finished-${name}-${process.platform}-${kind}.png`), fullPage: true,
});

const QUESTION = 'Feature 1 is merged. Is it finished?';
const NO = /^No, I want to add more( · recommended)?$/;

const needs = (page: Page) => page.locator('main section[aria-label="Needs you"]');
const asks = (page: Page) => needs(page).locator('article').filter({ hasText: 'Feature 1' });
const decision = (page: Page) => page.locator('main section[aria-label="Decision"]');
const column = (page: Page, name: string) => page.locator(`main section[aria-label="Board"] [aria-label="${name}"]`);
// By its title: a card's line may name another Feature, and so may a button beside it.
const cardIn = (page: Page, name: string, title: string) => column(page, name).locator('button.board-card')
  .filter({ has: page.locator('.board-card-title', { hasText: title }) });
const button = (within: Locator, name: string | RegExp) => within.getByRole('button', { name });

async function inWorld(ending: Ending, run: (page: Page, world: FinishedWorld, worker: Worker) => Promise<void>): Promise<void> {
  const home = tempDir('harness-home-');
  let world: FinishedWorld | undefined;
  try {
    world = writeFinishedWorld(home, ending);
    const worker = await world.start();
    try {
      const opened = await openApp({ home, port: worker.port });
      try {
        const page = await opened.app.firstWindow();
        await expect(page.getByText('Connected', { exact: true })).toBeVisible();
        await expect(page.locator('main section[aria-label="Board"]'), 'the board').toBeVisible();
        await run(page, world, worker);
      } finally {
        await opened.close();
      }
    } finally {
      await worker.stop();
    }
  } finally {
    world?.endBuilds();
    removeDir(home);
  }
}

// Feature 2 is in Up next and says that it waits.
async function secondWaits(page: Page, world: FinishedWorld, worker: Worker): Promise<void> {
  await world.queueSecond(worker);
  await expect(cardIn(page, 'Up next', 'Feature 2')).toContainText(/Starts after Feature 1 is /);
  expect(world.builds(), 'it has not started').toEqual([]);
}

async function secondRuns(page: Page, world: FinishedWorld): Promise<void> {
  await expect(cardIn(page, 'Running', 'Feature 2')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => world.builds().length).toBe(1);
}

test('the card asks with the two buttons (AC3)', async () => {
  await inWorld('merged', async (page) => {
    const both = async (card: Locator) => {
      await expect(card).toContainText(QUESTION);
      await expect(button(card, /^Yes, start Feature 2( · recommended)?$/)).toBeEnabled();
      await expect(button(card, NO)).toBeEnabled();
    };
    await both(asks(page));
    await picture(page, 'board');
    await page.getByRole('button', { name: 'Focus', exact: true }).click();
    await both(decision(page));
    // Once the screen has faded in; the dots' pulse never ends.
    await page.waitForFunction(() => document.getAnimations()
      .every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity));
    await picture(page, 'focus');
  });
});

// One for each card of criteria 1, 2, 3 and 5: what the app asks, whether a No is pressed first, and the Yes.
const CARDS: ReadonlyArray<{
  readonly name: string; readonly ending: Ending; readonly asked: RegExp; readonly yes: RegExp; readonly noFirst?: boolean;
}> = [
  { name: 'stories left', ending: 'storiesLeft', asked: /2 stories left/, yes: /^Yes, finished without them( · recommended)?$/ },
  { name: 'cannot tell', ending: 'cannotTell', asked: /skip/i, yes: /^Yes/ },
  { name: 'merged', ending: 'merged', asked: /Feature 1 is merged\. Is it finished\?/, yes: /^Yes, start Feature 2( · recommended)?$/ },
  { name: 'after a No', ending: 'merged', asked: /Feature 1 is merged\. Is it finished\?/, yes: /^Yes/, noFirst: true },
];

for (const card of CARDS) {
  test(`the wait ends with a click in the app: ${card.name} (AC9)`, async () => {
    await inWorld(card.ending, async (page, world, worker) => {
      await expect(asks(page)).toContainText(card.asked);
      await secondWaits(page, world, worker);
      if (card.noFirst) {
        await button(asks(page), NO).click();
        await expect(asks(page)).toContainText('You want to add more to Feature 1.');
        expect(world.builds(), 'a No starts nothing').toEqual([]);
      }
      await picture(page, `${card.name.replaceAll(' ', '-')}-waits`);
      await button(asks(page), card.yes).click();
      await secondRuns(page, world);
      await picture(page, `${card.name.replaceAll(' ', '-')}-runs`);
    });
  });
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('Pause and Resume the one that started (AC8)', async () => {
  await inWorld('merged', async (page, world, worker) => {
    await expect(asks(page)).toContainText(QUESTION);
    await secondWaits(page, world, worker);
    await button(asks(page), /^Yes, start Feature 2( · recommended)?$/).click();
    await secondRuns(page, world);
    const [first] = world.builds();
    expect(isAlive(first!), 'Feature 2 has started').toBe(true);

    world.addStory();
    const running = column(page, 'Running');
    await expect(cardIn(page, 'Running', 'Feature 1')).toContainText('2 of 3 merged · Feature 2 has started already');
    const pause = button(running, 'Pause Feature 2');
    await expect(pause).toBeEnabled();
    expect(isAlive(first!), 'nothing was pressed: it runs on').toBe(true);
    await picture(page, 'before-pause');

    await pause.click();
    await expect(cardIn(page, 'Running', 'Feature 2')).toContainText(/Paus/);
    world.finishStep();
    const resume = button(running, /^Resume/);
    await expect(resume).toBeEnabled({ timeout: 30_000 });
    await expect.poll(() => isAlive(first!)).toBe(false);
    await picture(page, 'paused');

    await resume.click();
    await expect.poll(() => world.builds().length, { timeout: 30_000 }).toBe(2);
    await expect(resume).toHaveCount(0);
    await picture(page, 'resumed');
  });
});
