// The board of the built app, or of the packaged one, over a real worker and real project files.
import { expect, type Locator, type Page, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { askWorker, type OpenApp, openApp, packaged } from './support/launch.js';
import { control, copyApp } from './support/standins.js';
import {
  desktopDir, HOSTILE_TITLE, removeDir, repoRoot, tempDir, writeBoardWorld, writeFeature, writeProject, writeProofWorld,
} from './support/world.js';

const kind = packaged ? 'packaged' : 'built';
const picture = (page: Page, name: string) => page.screenshot({
  path: path.join(desktopDir, 'dist', 'screenshots', `board-${name}-${process.platform}-${kind}.png`), fullPage: true,
});

const column = (page: Page, title: string) => page.locator(`main section[aria-label="Board"] [aria-label="${title}"]`);
const cards = (page: Page, title: string) => column(page, title).locator('button.board-card');
const card = (page: Page, title: string, words: string) => cards(page, title).filter({ hasText: words });
const needs = (page: Page) => page.locator('main section[aria-label="Needs you"]');
const rail = (page: Page) => page.getByRole('navigation', { name: 'Projects' });
const row = (page: Page, name: string) => rail(page).getByRole('button').filter({ hasText: name });

async function boardOpen(opened: OpenApp): Promise<Page> {
  const page = await opened.app.firstWindow();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  await expect(page.locator('main section[aria-label="Board"]'), 'the board').toBeVisible();
  return page;
}

// The app over a home with every state, and what `add` puts there too.
async function withWorld(
  run: (page: Page, opened: OpenApp) => Promise<void>, add: (home: string) => void = () => undefined,
): Promise<void> {
  const home = tempDir('harness-home-');
  try {
    writeBoardWorld(home);
    add(home);
    const opened = await openApp({ home });
    try {
      await run(await boardOpen(opened), opened);
    } finally {
      await opened.close();
    }
  } finally {
    removeDir(home);
  }
}

interface Card { readonly fid: string; readonly title: string; readonly line?: string; readonly lane?: string }
interface Board {
  readonly columns: Readonly<Record<'needsYou' | 'upNext' | 'running' | 'inPr' | 'merged', readonly Card[]>>;
  readonly slots?: { readonly inUse: number; readonly total: number };
}

// What the worker the app is connected to says.
const workerBoard = (page: Page): Promise<Board> => askWorker<Board>(page, '/api/board');

test("a merged feature's card is faded (AC1)", async () => {
  await withWorld(async (page) => {
    const merged = card(page, 'Merged', 'Merged feature');
    const running = card(page, 'Running', 'Building feature');
    await expect(merged).toHaveCSS('opacity', '0.75');
    await expect(running).toHaveCSS('opacity', '1');
    const opacity = (of: Locator) => of.evaluate((e) => getComputedStyle(e).opacity);
    console.log(`opacity: merged ${await opacity(merged)}, running ${await opacity(running)}`);
    await picture(page, 'faded');
  });
});

// Only the worker's own runs hold a slot: a paused one in two projects, one of them on a Feature added here.
function addPausedRuns(home: string): void {
  writeFeature(path.join(home, 'fixtures', 'queue'), 'held', { title: 'Held feature', stories: ['running:code', 'pending'] });
  const paused = (project: string, fid: string, n: number) =>
    ({ project, fid, run: `00000000-0000-4000-8000-00000000000${n}`, pid: 2 ** 30 + n, state: 'ended', control: 'paused' });
  fs.writeFileSync(path.join(home, 'runs.json'),
    JSON.stringify({ runs: [paused('alpha', 'building', 1), paused('queue', 'held', 2)] }));
}

test('clicking a project filters everything (AC2, AC6)', async () => {
  await withWorld(async (page) => {
    const rows: [string, string, string][] = [
      ['All projects', 'stuck', '14'], ['alpha', 'stuck', '9'], ['shipping', 'pr', '1'], ['queue', 'working', '4'],
    ];
    for (const [name, dot, open] of rows) {
      await expect(row(page, name).locator(`.dot-${dot}`), `${name}: its worst dot`).toHaveCount(1);
      await expect(row(page, name).getByText(open, { exact: true }), `${name}: its open count`).toBeVisible();
    }

    const shows = async (
      scope: string, summary: string, needCards: number, columns: readonly [number, number, number, number],
    ) => {
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(scope);
      await expect(page.getByText(summary, { exact: true })).toBeVisible();
      await expect(needs(page).locator('article')).toHaveCount(needCards);
      for (const [i, title] of ['Up next', 'Running', 'In PR', 'Merged'].entries()) {
        await expect(cards(page, title), `${scope}: ${title}`).toHaveCount(columns[i]!);
        await expect(column(page, title).getByText(String(columns[i]), { exact: true }), `${scope}: ${title}'s count`)
          .toBeVisible();
      }
      // Slots and the header's pill are the machine's, not the project's.
      await expect(column(page, 'Running')).toContainText('2 of 5 slots in use');
      await expect(page.locator('header')).toContainText('3 need you');
    };
    const everything = () => shows('All projects', '8 running · 3 need you · 5 up next · 1 in PR', 3, [5, 8, 1, 1]);
    await everything();
    await picture(page, 'all-projects');

    await row(page, 'shipping').click();
    await shows('shipping', '0 running · 0 need you · 0 up next · 1 in PR', 0, [0, 0, 1, 1]);
    await expect(needs(page)).toContainText('Nothing needs you. Everything is moving.');
    await picture(page, 'one-project');

    await row(page, 'alpha').click();
    await shows('alpha', '6 running · 3 need you · 3 up next · 0 in PR', 3, [3, 6, 0, 0]);
    await row(page, 'All projects').click();
    await everything();
  }, addPausedRuns);
});

test("four columns with the design's wording (AC3, AC5, AC7, AC8)", async () => {
  await withWorld(async (page) => {
    const board = await workerBoard(page);
    const all = Object.values(board.columns).flat();
    const lines = Object.fromEntries(all.map((c) => [c.fid, c.line]));
    console.log('the worker\'s lines:', lines);
    expect(lines).toMatchObject({
      writing: 'Writing its plan · plan gate next', gate: 'Plan ready · 1 question open',
      ready: 'Approved · not in Up next', building: 'Story 2 · writing code',
      panel: 'Review panel · 3 checks done', proving: 'Prove it', inpr: 'PR #102',
      waits: 'Starts after Base feature is merged',
    });
    expect(lines['quiet']).toMatch(/^No new step for 4\d min$/);
    expect(lines['merged']).toMatch(/^Merged (just now|\d+ min ago)$/);
    expect(lines['question']).toMatch(/^Question on story 2 · \d+ min ago$/);
    expect(lines['stuck']).toBe('Stuck on story 2 · SAMPLE_KEY is missing from .env.test');
    expect(all.find((c) => c.fid === 'ready')!.title, 'raw in the worker\'s answer').toBe(HOSTILE_TITLE);
    expect(board.slots).toEqual({ inUse: 0, total: 5 });

    const names: Record<string, string> = { upNext: 'Up next', running: 'Running', inPr: 'In PR', merged: 'Merged' };
    for (const c of all) {
      // A minute may pass between the app's answer and this one.
      const line = new RegExp(c.line!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/just now|\d+ min ago/, '(just now|\\d+ min ago)').replace(/for \d+ min/, 'for \\d+ min'));
      const title = c.fid === 'twin' ? 'Needs a plan' : c.title;
      await expect(card(page, names[c.lane!]!, title).filter({ hasText: c.title }).first(), `${c.fid}: its line`)
        .toContainText(line);
    }
    for (const [title, hint] of [
      ['Up next', 'In order. Hover one to see what it waits on'],
      ['Running', '0 of 5 slots in use. One story at a time inside each'],
      ['In PR', 'Checked every 5 min until you merge'],
      ['Merged', 'Moves to Completed after a day'],
    ] as const) await expect(column(page, title)).toContainText(hint);

    await expect(needs(page).locator('article')).toHaveCount(3);
    for (const words of [
      'Where should the switcher live?', 'Top nav · recommended', '2 stories, every spec line covered. 1 question still open.',
      'SAMPLE_KEY is missing from .env.test',
    ]) await expect(needs(page)).toContainText(words);

    await expect(card(page, 'Up next', HOSTILE_TITLE)).toContainText(HOSTILE_TITLE);
    await expect(page.locator('main img'), 'no element was made of the title').toHaveCount(0);
    await expect(card(page, 'Running', 'Quiet feature')).toHaveAttribute('title', 'started in a terminal');

    // One segment per story, in the colour the design gives its state.
    for (const [title, label, colours] of [
      ['Building feature', /^1 of 3 stories done/, ['--done', '--blue', '--raised']],
      ['Stuck feature', /^1 of 3 stories done/, ['--done', '--red', '--raised']],
    ] as const) {
      const found = card(page, 'Running', title);
      await expect(found.locator('[aria-label*="stories done"]')).toHaveAttribute('aria-label', label);
      await expect(found.locator('.bar-seg')).toHaveCount(colours.length);
      for (const [i, token] of colours.entries()) {
        await expect(found.locator('.bar-seg').nth(i), `${title}: segment ${i + 1}`)
          .toHaveCSS('background-color', darkColour(token));
      }
    }

    const building = card(page, 'Running', 'Building feature');
    await expect(building).toHaveCSS('padding', '12px');
    await picture(page, 'comfortable');
    // No screen of this story sets the density, so the class is set here.
    await page.evaluate(() => document.documentElement.classList.replace('density-comfortable', 'density-compact'));
    await expect(building).toHaveCSS('padding', '9px 10px');
    await picture(page, 'compact');
  });
});

// A token of the dark look, as a computed style writes it.
function darkColour(name: string): string {
  const css = fs.readFileSync(path.join(repoRoot, 'docs', 'ui-design', 'tokens.css'), 'utf8');
  const dark = /^\.t-dark \{([^}]*)\}/m.exec(css)![1]!;
  const hex = new RegExp(`${name}:\\s*#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})`, 'i').exec(dark);
  expect(hex, `${name} in tokens.css`).not.toBeNull();
  return `rgb(${hex!.slice(1).map((p) => Number.parseInt(p, 16)).join(', ')})`;
}

test('hover outlines the blocker and fades the rest (AC4)', async () => {
  await withWorld(async (page) => {
    const blue = darkColour('--blue');
    const waiting = card(page, 'Up next', 'Waiting feature');
    const blocker = card(page, 'Running', 'Base feature');
    const twin = card(page, 'Up next', 'Base feature').filter({ hasNotText: 'Starts after' });
    const others = [twin, card(page, 'Running', 'Building feature'), card(page, 'Merged', 'Merged feature')];
    await expect(twin).toHaveCount(1);

    const linked = async (how: string) => {
      await expect(blocker, how).toContainText('Blocks Waiting feature');
      await expect(blocker, how).toHaveCSS('border-top-color', blue);
      await expect(blocker, how).toHaveCSS('opacity', '1');
      await expect(waiting, how).toContainText('Waiting on Base feature');
      await expect(waiting, how).toHaveCSS('opacity', '1');
      for (const other of others) await expect(other, how).toHaveCSS('opacity', '0.55');
      await expect(twin, `${how}: the same title is not the same feature`).not.toContainText('Blocks');
      await expect(twin, how).not.toHaveCSS('border-top-color', blue);
    };
    const unlinked = async () => {
      await expect(blocker).not.toContainText('Blocks');
      await expect(waiting).not.toContainText('Waiting on');
      await expect(blocker).not.toHaveCSS('border-top-color', blue);
      await expect(twin).toHaveCSS('opacity', '1');
      await expect(others[2]!).toHaveCSS('opacity', '0.75');
    };

    await unlinked();
    await waiting.hover();
    await linked('hover');
    await picture(page, 'hover');
    await page.mouse.move(0, 0);
    await unlinked();
    await waiting.focus();
    await linked('keyboard focus');
    await waiting.blur();
    await unlinked();

    await blocker.hover();
    await expect(blocker).toContainText('Blocking Waiting feature');
    await expect(waiting).toContainText('Waits on this');
    await expect(waiting).toHaveCSS('opacity', '1');
    for (const other of others) await expect(other).toHaveCSS('opacity', '0.55');
    await page.mouse.move(0, 0);
    await unlinked();

    // A card with no relation changes nothing.
    await twin.hover();
    await expect(page.locator('main section[aria-label="Board"]')).not.toContainText(/Blocks|Blocking|Waits on this|Waiting on/);
    for (const other of [waiting, blocker, others[1]!]) await expect(other).toHaveCSS('opacity', '1');
    await expect(others[2]!).toHaveCSS('opacity', '0.75');
  });
});

test('cards stand where git says, with nothing in the log (AC11)', async () => {
  const home = tempDir('harness-home-');
  try {
    const project = writeProofWorld(home);
    // The files alone would put all three in Up next.
    for (const fid of ['landed', 'folder', 'idle']) {
      const read = (name: string) => fs.readFileSync(path.join(project, 'tasks', 'features', fid, name), 'utf8');
      const stories = read('feature-state.md').split('\n').filter((line) => line.startsWith('story '));
      expect(stories, `${fid}: its stories`).toHaveLength(2);
      for (const story of stories) expect(story, fid).toContain('status=pending');
      expect(read('feature-state.md'), fid).not.toContain('commit=');
      expect(read('progress.log'), fid).not.toMatch(/pr-opened|run-finished/);
    }
    const opened = await openApp({ home });
    try {
      const page = await boardOpen(opened);
      for (const [title, feature] of [
        ['Merged', 'Landed feature'], ['Running', 'Folder feature'], ['Up next', 'Idle feature'],
      ] as const) {
        await expect(card(page, title, feature), `${feature} stands in ${title}`).toBeVisible();
        await expect(cards(page, title), `${title} holds it alone`).toHaveCount(1);
      }
      await picture(page, 'proof');
    } finally {
      await opened.close();
    }
  } finally {
    removeDir(home);
  }
});

// The packaged app carries its own worker, which cannot be held back.
test('no board is shown while the worker is down (AC9)', async () => {
  test.skip(packaged, "the packaged app's own worker cannot be told to stop");
  const home = tempDir('harness-home-');
  const copy = copyApp(false);
  try {
    copy.addHeldWorker();
    const standIn = control(home);
    const project = writeProject(home, 'alpha');
    const write = (title: string) => writeFeature(project, 'one', { title, stories: ['running:code'] });
    write('First title');
    const opened = await openApp({ home, appDir: copy.appDir });
    try {
      const page = await boardOpen(opened);
      await expect(card(page, 'Running', 'First title')).toBeVisible();
      await expect(rail(page).locator('.dot')).not.toHaveCount(0);
      await expect(page.locator('header')).toContainText('All clear');
      await picture(page, 'down-before');

      standIn.set('hold');
      standIn.set('stop-now');
      await expect(page.locator('body')).toContainText('Reconnecting');
      await expect(page.getByText('First title')).toBeHidden();
      await expect(page.locator('main section[aria-label="Board"]:visible, main section[aria-label="Needs you"]:visible'))
        .toHaveCount(0);
      await expect(rail(page).locator('.dot:visible')).toHaveCount(0);
      await expect(rail(page)).not.toHaveText(/\d/, { useInnerText: true });
      await expect(page.locator('header')).not.toContainText(/need you|All clear/);
      await picture(page, 'down');

      write('Second title');
      standIn.unset('hold');
      await expect(card(page, 'Running', 'Second title')).toBeVisible({ timeout: 45_000 });
      await expect(page.getByText('First title')).toHaveCount(0);
      await expect(page.locator('header')).toContainText('All clear');
      await picture(page, 'down-after');
    } finally {
      standIn.unset('hold');
      await opened.close();
    }
  } finally {
    copy.remove();
    removeDir(home);
  }
});
