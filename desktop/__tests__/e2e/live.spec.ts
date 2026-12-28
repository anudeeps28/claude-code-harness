// The Board of the built app, or of the packaged one, follows the files of a real project under a real
// worker: cards move, dots and bars change, and after the worker has been gone the board is right again.
// Every test has its own home, and the only worker ever stopped is the one the app under test started.
import { expect, type Locator, type Page, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { type OpenApp, openApp, packaged } from './support/launch.js';
import { control, copyApp } from './support/standins.js';
import { desktopDir, removeDir, tempDir, writeFeature, writeProject } from './support/world.js';

const kind = packaged ? 'packaged' : 'built';
const picture = (page: Page, name: string) => page.screenshot({
  path: path.join(desktopDir, 'dist', 'screenshots', `live-${name}-${process.platform}-${kind}.png`), fullPage: true,
});

const AT_CODE = ['running:code', 'pending'];

// A project with one Feature in Running that stays there, and what `more` writes.
function writeWorld(home: string, more: (project: string) => void): string {
  const project = writeProject(home, 'alpha');
  writeFeature(project, 'stays', { title: 'Staying feature', stories: AT_CODE });
  more(project);
  return project;
}

const column = (page: Page, name: string) => page.locator(`main section[aria-label="Board"] [aria-label="${name}"]`);
const cardIn = (page: Page, name: string, title: string) => column(page, name).locator('button.board-card').filter({ hasText: title });

async function connected(opened: OpenApp): Promise<Page> {
  const page = await opened.app.firstWindow();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  await expect(cardIn(page, 'Running', 'Staying feature'), 'the board').toBeVisible();
  // A mark that a reload of the page would lose.
  await page.evaluate(() => { (window as unknown as { mark: string }).mark = 'same page'; });
  return page;
}

const markOf = (page: Page) => page.evaluate(() => (window as unknown as { mark?: string }).mark);

// What a card has been seen to do since `watchCards`.
interface Seen {
  // The length of each running "rise" animation seen, in ms.
  readonly rises: number[];
  // When it was first seen with the blue outline, and when first without it again, on the page's clock.
  readonly blueFrom: number | null;
  readonly blueTo: number | null;
}

// Looks at every card of the board some twenty times a second and keeps what it sees, by where the card is
// and its title, so that nothing that lasts a moment is missed.
async function watchCards(page: Page): Promise<void> {
  await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('span'));
    probe.style.color = 'var(--blue)';
    const blue = getComputedStyle(probe).color;
    probe.remove();
    const rgb = blue.slice(blue.indexOf('(') + 1, blue.indexOf(')'));
    const seen: Record<string, { rises: number[]; blueFrom: number | null; blueTo: number | null }> = {};
    const animations = new WeakSet<Animation>();
    Object.assign(window, { seen });
    const look = () => {
      const areas = [
        ...['Up next', 'Running', 'In PR', 'Merged'].map((name) => [name, `main section[aria-label="Board"] [aria-label="${name}"] button.board-card`]),
        ['Needs you', 'main section[aria-label="Needs you"] article'],
      ] as const;
      for (const [area, selector] of areas) {
        for (const card of Array.from(document.querySelectorAll<HTMLElement>(selector!))) {
          if (card.getClientRects().length === 0) continue;
          const title = /([A-Z][a-z]+ feature)/.exec(card.textContent ?? '')?.[1];
          if (title === undefined) continue;
          const held = (seen[`${area}/${title}`] ??= { rises: [], blueFrom: null, blueTo: null });
          for (const animation of card.getAnimations()) {
            if ((animation as CSSAnimation).animationName !== 'rise' || animations.has(animation)) continue;
            animations.add(animation);
            held.rises.push(Number(animation.effect!.getTiming().duration));
          }
          const style = getComputedStyle(card);
          const edges = [
            style.borderTopColor, style.boxShadow, style.outlineStyle === 'none' ? '' : style.outlineColor,
          ];
          const outlined = edges.some((edge) => edge.includes(rgb));
          if (outlined && held.blueFrom === null) held.blueFrom = performance.now();
          if (!outlined && held.blueFrom !== null && held.blueTo === null) held.blueTo = performance.now();
        }
      }
    };
    look();
    setInterval(look, 50);
  });
}

const seenOf = (page: Page) => page.evaluate(() => (window as unknown as { seen: Record<string, Seen> }).seen);

// The app over a home with a feature that is ready, in Up next, and then starts.
async function movingCard(
  motion: 'no-preference' | 'reduce', run: (page: Page, start: () => void) => Promise<void>,
): Promise<void> {
  const home = tempDir('harness-home-');
  try {
    const project = writeWorld(home, (p) => writeFeature(p, 'mover', { title: 'Moving feature' }));
    const opened = await openApp({ home });
    try {
      const page = await connected(opened);
      await page.emulateMedia({ reducedMotion: motion });
      expect(await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches))
        .toBe(motion === 'reduce');
      await expect(cardIn(page, 'Up next', 'Moving feature')).toBeVisible();
      await watchCards(page);
      await run(page, () => writeFeature(project, 'mover', { title: 'Moving feature', stories: AT_CODE }));
    } finally {
      await opened.close();
    }
  } finally {
    removeDir(home);
  }
}

const names = (card: Locator) => card.evaluate((element) => ({
  computed: getComputedStyle(element).animationName,
  running: element.getAnimations().map((a) => (a as CSSAnimation).animationName).filter((n) => n !== undefined),
}));

test('a card moves from Up next to Running and rises (AC1)', async () => {
  await movingCard('no-preference', async (page, start) => {
    // Nothing is marked on the first board.
    expect((await seenOf(page))['Up next/Moving feature']).toEqual({ rises: [], blueFrom: null, blueTo: null });
    await picture(page, 'before-move');
    start();
    const moved = cardIn(page, 'Running', 'Moving feature');
    await expect(moved).toBeVisible();
    await expect.poll(() => names(moved).then((n) => n.computed)).toBe('rise');
    await picture(page, 'after-move');
    await expect(cardIn(page, 'Up next', 'Moving feature')).toHaveCount(0);
    await expect.poll(async () => (await seenOf(page))['Running/Moving feature']?.blueTo ?? null, {
      message: 'the blue outline comes and goes',
    }).not.toBeNull();
    const seen = await seenOf(page);
    const card = seen['Running/Moving feature']!;
    console.log('the moved card:', JSON.stringify(card), `outlined ${Math.round(card.blueTo! - card.blueFrom!)} ms`);
    expect(card.rises).toEqual([260]);
    // 4.4 s, seen twenty times a second.
    expect(card.blueTo! - card.blueFrom!).toBeGreaterThan(4_000);
    expect(card.blueTo! - card.blueFrom!).toBeLessThan(6_000);
    expect(seen['Running/Staying feature'], 'the card that stayed').toEqual({ rises: [], blueFrom: null, blueTo: null });
    expect(await markOf(page), 'the page was not loaded again').toBe('same page');
    // The rise, once over, holds no faded or merged card at full strength.
    expect(await risenOpacities(page)).toEqual(['0.55', '0.75']);
  });
});

// The opacity of a faded and of a merged card a while after their rise has ended.
const risenOpacities = (page: Page) => page.evaluate(async () => {
  const cards = ['is-faded', 'board-card-merged'].map((kind) => {
    const card = document.querySelector('main section[aria-label="Board"]')!.appendChild(document.createElement('button'));
    card.className = `board-card ${kind} rise`;
    return card;
  });
  await new Promise((done) => setTimeout(done, 600));
  const opacities = cards.map((card) => getComputedStyle(card).opacity);
  cards.forEach((card) => card.remove());
  return opacities;
});

test('with reduced motion it moves without animating (AC1)', async () => {
  await movingCard('reduce', async (page, start) => {
    start();
    const moved = cardIn(page, 'Running', 'Moving feature');
    await expect(moved).toBeVisible();
    await expect.poll(async () => (await seenOf(page))['Running/Moving feature']?.blueFrom ?? null, {
      message: 'it still has the blue outline',
    }).not.toBeNull();
    expect(await names(moved)).toEqual({ computed: 'none', running: [] });
    await picture(page, 'moved-reduced-motion');
    expect((await seenOf(page))['Running/Moving feature']!.rises).toEqual([]);
    expect(await markOf(page)).toBe('same page');
  });
});

// The colour a token of tokens.css has in this window.
const token = (page: Page, name: string) => page.evaluate((n) => {
  const probe = document.body.appendChild(document.createElement('span'));
  probe.style.backgroundColor = `var(${n})`;
  const colour = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return colour;
}, name);

const look = (card: Locator) => card.evaluate((element) => {
  const dot = getComputedStyle(element.querySelector('.dot')!);
  const bars = Array.from(element.querySelectorAll('.bar-seg'), (seg) => getComputedStyle(seg));
  return {
    dot: { motion: dot.animationName, lasts: dot.animationDuration, colour: dot.backgroundColor },
    bars: bars.map((bar) => bar.backgroundColor),
    barsChangeIn: [...new Set(bars.map((bar) => bar.transitionDuration))],
  };
});

test('dots and bars follow the files (AC2)', async () => {
  const home = tempDir('harness-home-');
  const title = 'Building feature';
  const oneDone = ['committed', 'running:code', 'pending'];
  const twoDone = ['committed', 'committed', 'running:code'];
  try {
    const project = writeWorld(home, (p) => writeFeature(p, 'building', { title, stories: oneDone }));
    const asked = () => writeFeature(project, 'building', { title, stories: oneDone, question: 'Which way?' });
    const answered = (stories: readonly string[]) => {
      fs.rmSync(path.join(project, 'tasks', 'features', 'building', 'questions.json'), { force: true });
      writeFeature(project, 'building', { title, stories });
    };
    const opened = await openApp({ home });
    try {
      const page = await connected(opened);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const [blue, amber, done, raised] = await Promise.all(['--blue', '--amber', '--done', '--raised'].map((n) => token(page, n)));
      expect(new Set([blue, amber, done, raised]).size, 'four colours to tell apart').toBe(4);
      const card = cardIn(page, 'Running', title);
      const breathing = { motion: 'breathe', lasts: '1.6s', colour: blue };
      const pulsing = { motion: 'pulse', lasts: '1.8s', colour: amber };

      const changing = async () => ({ dot: (await look(card)).dot, bars: (await look(card)).bars });

      await expect.poll(changing).toEqual({ dot: breathing, bars: [done, blue, raised] });
      await picture(page, 'working');
      asked();
      await expect.poll(changing).toEqual({ dot: pulsing, bars: [done, amber, raised] });
      await picture(page, 'asking');
      expect((await look(card)).barsChangeIn, "the bars' colour changes softly").toEqual(['0.4s']);
      answered(oneDone);
      await expect.poll(changing).toEqual({ dot: breathing, bars: [done, blue, raised] });

      await page.emulateMedia({ reducedMotion: 'reduce' });
      const still = (dot: typeof breathing) => ({ motion: 'none', lasts: '0s', colour: dot.colour });
      await expect.poll(() => look(card)).toEqual({ dot: still(breathing), bars: [done, blue, raised], barsChangeIn: ['0s'] });
      asked();
      await expect.poll(() => look(card)).toEqual({ dot: still(pulsing), bars: [done, amber, raised], barsChangeIn: ['0s'] });
      answered(twoDone);
      await expect.poll(() => look(card)).toEqual({ dot: still(breathing), bars: [done, done, blue], barsChangeIn: ['0s'] });
      await picture(page, 'two-done-reduced-motion');
      expect(await markOf(page), 'the page was not loaded again').toBe('same page');
    } finally {
      await opened.close();
    }
  } finally {
    removeDir(home);
  }
});

test('the board heals after the worker is gone (AC5)', async () => {
  test.skip(packaged, "the packaged app's own worker cannot be held back");
  const home = tempDir('harness-home-');
  // The built worker in a copy of the app, so that the test says when the app's own worker stops and when
  // the next one starts.
  const copy = copyApp(true);
  try {
    copy.addHeldWorker();
    const standIn = control(home);
    const project = writeWorld(home, (p) => {
      writeFeature(p, 'mover', { title: 'Moving feature' });
      writeFeature(p, 'later', { title: 'Later feature' });
    });
    const opened = await openApp({ home, appDir: copy.appDir });
    try {
      const page = await connected(opened);
      const header = (word: string) => page.locator('header').getByText(word, { exact: true });
      const cards = page.locator('main section[aria-label="Board"] button.board-card, main section[aria-label="Needs you"] article')
        .filter({ visible: true });
      await expect(header('Live')).toBeVisible();
      await expect(cardIn(page, 'Up next', 'Moving feature')).toBeVisible();
      await expect(cards).toHaveCount(3);
      await watchCards(page);
      await picture(page, 'before-loss');

      standIn.set('hold');
      standIn.set('stop-now');
      await expect(header('Reconnecting')).toBeVisible();
      await expect(header('Live')).toHaveCount(0);
      await expect(cards, 'no old card in sight').toHaveCount(0);
      await picture(page, 'reconnecting');
      writeFeature(project, 'mover', { title: 'Moving feature', stories: AT_CODE });
      await expect(cards, 'still none').toHaveCount(0);
      standIn.unset('hold');

      await expect(header('Live')).toBeVisible({ timeout: 70_000 });
      await expect(header('Reconnecting')).toHaveCount(0);
      await expect(cardIn(page, 'Running', 'Moving feature')).toBeVisible();
      await expect(cardIn(page, 'Up next', 'Moving feature')).toHaveCount(0);
      await picture(page, 'healed');
      // Timing is the criterion: a card that rose on the way back would have been seen by now.
      await page.waitForTimeout(1_000);
      const rose = Object.entries(await seenOf(page)).filter(([, card]) => card.rises.length > 0);
      expect(rose.map(([where]) => where), 'no card rose').toEqual([]);

      // The new worker is followed, and its changes move cards as before.
      writeFeature(project, 'later', { title: 'Later feature', stories: AT_CODE });
      await expect(cardIn(page, 'Running', 'Later feature')).toBeVisible();
      await expect.poll(async () => (await seenOf(page))['Running/Later feature']?.rises ?? []).toEqual([260]);
      expect(await markOf(page)).toBe('same page');
    } finally {
      await opened.close();
    }
  } finally {
    copy.remove();
    removeDir(home);
  }
});
