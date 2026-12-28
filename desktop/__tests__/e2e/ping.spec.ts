// The system notification for each new need, on the built app or, where the criteria are proven, on the
// packaged one. Each app starts its own worker in a temp home. The notifications are real: the test watches
// Electron's own Notification in the main process, and closes every one it made. On GitHub's Mac the system shows
// none of them (support/arrival.ts).
import { type ElectronApplication, expect, type Page, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { arrivalOf, type Where } from './support/arrival.js';
import { type OpenApp, openApp, type OpenOptions, packaged, packagedExecutable, startedPids } from './support/launch.js';
import { commandOf } from './support/processes.js';
import { program } from './support/standins.js';
import { desktopDir, removeDir, repoRoot, tempDir, writeFeature, writeProject } from './support/world.js';

const kind = packaged ? 'packaged' : 'built';
const where: Where = { platform: process.platform, githubActions: process.env['GITHUB_ACTIONS'], packaged };
const picture = (page: Page, name: string) => page.screenshot({
  path: path.join(desktopDir, 'dist', 'screenshots', `ping-${name}-${process.platform}-${kind}.png`),
});

// "About a second"; room for a slow computer, and well under the worker's once-a-minute check.
const ARRIVES_MS = 10_000;
// Timing is the criterion: a second notification for the same thing would be here by then.
const QUIET_MS = 2_000;

const quiet = () => new Promise((done) => setTimeout(done, QUIET_MS));

interface Heard {
  readonly title: string;
  readonly body: string;
  readonly shown: number;
  readonly failed: string | null;
}

interface Held extends Heard {
  readonly made: { emit: (name: string, ...args: unknown[]) => boolean; close: () => void };
  shown: number;
  failed: string | null;
}

type WithPings = typeof globalThis & { pings?: Held[] };

// Every notification the app shows from now on is kept in the main process with what the system said of it.
const listen = (app: ElectronApplication) => app.evaluate(({ Notification }) => {
  const held: Held[] = [];
  (globalThis as WithPings).pings = held;
  const proto = Notification.prototype;
  const show = proto.show;
  proto.show = function (this: Electron.Notification) {
    const entry: Held = { made: this, title: this.title, body: this.body, shown: 0, failed: null };
    held.push(entry);
    this.on('show', () => { entry.shown += 1; });
    this.on('failed', (_event: unknown, error: string) => { entry.failed = String(error); });
    show.call(this);
  };
});

const heard = (app: ElectronApplication): Promise<Heard[]> => app.evaluate(() =>
  ((globalThis as WithPings).pings ?? []).map(({ title, body, shown, failed }) => ({ title, body, shown, failed })));

// Waits until the system has answered for `count` notifications. A CI machine that shows none fails here, but for
// the one refusal of support/arrival.ts. Electron's own program, from the repo, may be refused by the system, and
// the test then says so and stops.
// A test may go on to click a refused one: the app lets go of it (lib/main/pings.ts) but takes no listener off, and
// the one kept here still has the app's.
async function arrived(app: ElectronApplication, count: number, what: string): Promise<Heard[]> {
  await expect.poll(async () => (await heard(app)).filter((p) => p.shown > 0 || p.failed !== null).length,
    { message: what, timeout: ARRIVES_MS }).toBeGreaterThanOrEqual(count);
  const all = await heard(app);
  const refused = all.find((p) => p.failed !== null)?.failed;
  test.skip(!packaged && refused !== undefined,
    `the system refuses a notification from Electron's own program (${refused}); the criteria are proven with HARNESS_APP=packaged`);
  const answers = all.map(({ shown, failed }) => ({ shown, failed }));
  expect(answers.filter((answer) => arrivalOf(answer, where) === 'wrong'), 'the system showed each one').toEqual([]);
  const unseen = answers.filter((answer) => arrivalOf(answer, where) === 'not-allowed').length;
  if (unseen > 0) {
    console.log(`${what}: NO POP-UP WAS SEEN for ${unseen}: this Mac does not allow notifications (UNErrorDomain error 1.)`);
  }
  return all;
}

const click = (app: ElectronApplication, at: number) => app.evaluate((_electron, index) => {
  (globalThis as WithPings).pings![index]!.made.emit('click', {});
}, at);

const windowState = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const window = BrowserWindow.getAllWindows()[0]!;
  return { minimized: window.isMinimized(), visible: window.isVisible(), focused: window.isFocused() };
});

const minimise = async (app: ElectronApplication) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.minimize());
  await expect.poll(async () => (await windowState(app)).minimized).toBe(true);
};

// Opens the app with something on its port that it takes for an older worker, so that it has not yet met any
// worker when the test starts to listen. Then the port is freed and the app starts its own.
async function withApp(
  home: string, run: (opened: OpenApp, page: Page) => Promise<void>, options: OpenOptions = {},
): Promise<void> {
  const older = await program(403, 'application/json', '{"error":"Origin is not a loopback address of this worker"}');
  let opened: OpenApp | undefined;
  try {
    opened = await openApp({ ...options, home, port: older.port });
    await listen(opened.app);
    await older.close();
    const page = await opened.app.firstWindow();
    await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 40_000 });
    await expect(page.getByRole('region', { name: 'Board' })).toBeVisible();
    // A need written before the app's own stream has had its greeting would be one that was already there.
    await expect.poll(() => opened!.output(), { message: 'the pings are listening', timeout: 40_000 })
      .toContain('notifications: listening');
    await run(opened, page);
  } finally {
    await older.close().catch(() => undefined);
    // No notification is left behind.
    await opened?.app.evaluate(() => (globalThis as WithPings).pings?.forEach((p) => p.made.close()))
      .catch(() => undefined);
    await opened?.close();
    removeDir(home);
  }
}

const AT_CODE = ['committed', 'running:code', 'pending'];
const UMBRELLAS = 'Pretend umbrella rental';
const KITES = 'Pretend kite shop';
const TEAPOTS = 'Pretend teapot club';
const COLOUR = 'Which colour should the pretend umbrellas be?';

const calm = (project: string, fid: string, title: string) => writeFeature(project, fid, { title, stories: AT_CODE });
const ask = (project: string, fid: string, title: string, text = COLOUR) =>
  writeFeature(project, fid, { title, stories: AT_CODE, question: text });
const planning = (project: string, fid: string, title: string, gateShown: boolean) =>
  writeFeature(project, fid, { title, approved: false, gateShown, plan: true });
const stick = (project: string, fid: string, title: string) => writeFeature(project, fid, {
  title, stories: ['committed', 'stuck:tests', 'held'],
  log: ['story=s20 event=story-stuck phase=coding detail="SAMPLE_KEY is missing from .env.test"'],
});

test('a question, a plan gate and a stuck story each give one notification (AC1)', async () => {
  const home = tempDir('harness-home-');
  const project = writeProject(home, 'alpha');
  calm(project, 'umbrellas', UMBRELLAS);
  planning(project, 'kites', KITES, false);
  calm(project, 'teapots', TEAPOTS);
  calm(project, 'candles', 'Pretend candle barn');
  await withApp(home, async ({ app }) => {
    const words = async (count: number, what: string) =>
      (await arrived(app, count, what)).map(({ title, body }) => ({ title, body }));
    const question = { title: UMBRELLAS, body: `Question: ${COLOUR}` };
    const gate = { title: KITES, body: 'The plan is ready for you to review' };
    const stuck = { title: TEAPOTS, body: 'Story 2 is stuck: SAMPLE_KEY is missing from .env.test' };

    ask(project, 'umbrellas', UMBRELLAS);
    expect(await words(1, 'the question, with the app in front')).toEqual([question]);
    await minimise(app);
    planning(project, 'kites', KITES, true);
    expect(await words(2, 'the plan gate, with the app minimised')).toEqual([question, gate]);
    stick(project, 'teapots', TEAPOTS);
    expect(await words(3, 'the stuck story')).toEqual([question, gate, stuck]);
    // One each: after one more real need there are four, not more.
    await quiet();
    ask(project, 'candles', 'Pretend candle barn', 'Which wick?');
    await arrived(app, 4, 'a fourth need');
    await quiet();
    expect((await heard(app)).map((p) => p.title)).toEqual([UMBRELLAS, KITES, TEAPOTS, 'Pretend candle barn']);
  });
});

test('a refused notification is printed on standard output and the app goes on (AC5)', async () => {
  const home = tempDir('harness-home-');
  const project = writeProject(home, 'alpha');
  calm(project, 'umbrellas', UMBRELLAS);
  calm(project, 'kites', KITES);
  await withApp(home, async (opened, page) => {
    ask(project, 'umbrellas', UMBRELLAS);
    await arrived(opened.app, 1, 'the question');
    await opened.app.evaluate(() => {
      (globalThis as WithPings).pings![0]!.made.emit('failed', {}, 'a made-up refusal');
    });
    await expect.poll(() => opened.output(), { message: 'the reason is printed' }).toContain('a made-up refusal');
    ask(project, 'kites', KITES, 'Which string?');
    await expect.poll(async () => (await heard(opened.app)).length, { timeout: ARRIVES_MS }).toBe(2);
    await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  });
});

// A hex of tokens.css as a computed style writes it.
function blue(): string {
  const css = fs.readFileSync(path.join(repoRoot, 'docs', 'ui-design', 'tokens.css'), 'utf8');
  const hex = /--blue:\s*#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})\b/i.exec(css);
  expect(hex, '--blue of tokens.css').not.toBeNull();
  return `rgb(${hex!.slice(1).map((p) => Number.parseInt(p, 16)).join(', ')})`;
}

// A home where nine needs already wait in "alpha", so that the umbrellas' card, once it asks, is below the fold,
// and a second project that a filter can hide it behind.
function crowded(): { readonly home: string; readonly alpha: string } {
  const home = tempDir('harness-home-');
  const alpha = writeProject(home, 'alpha');
  const beta = path.join(home, 'fixtures', 'beta');
  calm(beta, 'lanterns', 'Pretend lantern stall');
  fs.writeFileSync(path.join(home, 'projects.json'),
    JSON.stringify({ projects: [{ id: 'alpha', path: alpha }, { id: 'beta', path: beta }] }));
  // Enough that wait already to push a later one below the fold.
  for (let i = 1; i <= 9; i += 1) ask(alpha, `a${i}`, `Pretend filler ${i}`, `Which filler ${i}?`);
  calm(alpha, 'zz-umbrellas', UMBRELLAS);
  return { home, alpha };
}

const needCardOf = (page: Page) =>
  page.locator('main section[aria-label="Needs you"] article').filter({ hasText: UMBRELLAS });

const small = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1000, 600));

// The card is in the window, has the keyboard and has the blue outline.
async function shownCard(page: Page, what: string): Promise<void> {
  const card = needCardOf(page);
  await expect(card, what).toBeInViewport();
  await expect(card, what).toHaveCSS('border-top-color', blue());
  await expect.poll(() => card.evaluate((found) => found.contains(document.activeElement)),
    { message: `${what}: the card has the keyboard` }).toBe(true);
}

const outlineEnds = (page: Page) =>
  expect(needCardOf(page), 'the outline ends').not.toHaveClass(/is-moved/, { timeout: 10_000 });

test('a click brings the app to the front on that card (AC2)', async () => {
  const { home, alpha } = crowded();
  await withApp(home, async ({ app }, page) => {
    await small(app);
    const needCard = needCardOf(page);
    const rail = page.getByRole('navigation', { name: 'Projects' });
    ask(alpha, 'zz-umbrellas', UMBRELLAS);
    await arrived(app, 1, 'the question');
    await expect(needCard).toBeAttached();
    // The outline of a card that has just moved is over before the click.
    await expect(needCard).not.toHaveClass(/is-moved/, { timeout: 10_000 });
    await expect(needCard, 'companion: the card is below the fold').not.toBeInViewport();

    await rail.getByRole('button', { name: /beta/ }).click();
    await page.getByRole('button', { name: 'Focus', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Board' })).toHaveCount(0);
    await minimise(app);

    await click(app, 0);
    await expect.poll(() => windowState(app), { message: 'the window comes to the front' })
      .toEqual({ minimized: false, visible: true, focused: true });
    await shownCard(page, 'after the click');
    await picture(page, 'clicked');
    await expect(rail.getByRole('button', { name: /All projects/ })).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('button', { name: 'Board', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await outlineEnds(page);
  });
});

test('a second click for the same card shows it again (AC2)', async () => {
  const { home, alpha } = crowded();
  await withApp(home, async (opened, page) => {
    const { app } = opened;
    await small(app);
    const rail = page.getByRole('navigation', { name: 'Projects' });
    ask(alpha, 'zz-umbrellas', UMBRELLAS);
    await arrived(app, 1, 'the question');
    await click(app, 0);
    await shownCard(page, 'after the first click');
    await outlineEnds(page);

    // Scrolled away, on the same screen: nothing but the click can bring the card back.
    await page.evaluate(() => { (document.activeElement as HTMLElement).blur(); window.scrollTo(0, 0); });
    await expect(needCardOf(page), 'companion: the card is scrolled away').not.toBeInViewport();
    await click(app, 0);
    await shownCard(page, 'after the second click');
    await outlineEnds(page);

    // Filtered to the other project, on Focus.
    await rail.getByRole('button', { name: /beta/ }).click();
    await page.getByRole('button', { name: 'Focus', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Board' })).toHaveCount(0);
    await click(app, 0);
    await shownCard(page, 'after the third click');
    await expect(rail.getByRole('button', { name: /All projects/ })).toHaveAttribute('aria-current', 'true');

    // A worker that comes back does not bring the person to that card again. Only the app's own worker is stopped.
    await page.getByRole('button', { name: 'Focus', exact: true }).click();
    const [worker] = startedPids(opened.output());
    expect(commandOf(worker!), "the app's own worker").toContain('worker/dist/lib/main.js');
    process.kill(worker!);
    await expect.poll(() => startedPids(opened.output()).length, { timeout: 40_000 }).toBe(2);
    await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 40_000 });
    // Timing is the criterion: a jump to the card would have happened by now.
    await quiet();
    await expect(page.getByRole('button', { name: 'Focus', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('region', { name: 'Board' })).toHaveCount(0);
  });
});

test('opening the app over three waiting needs is silent (AC3)', async () => {
  const home = tempDir('harness-home-');
  const project = writeProject(home, 'alpha');
  ask(project, 'umbrellas', UMBRELLAS);
  planning(project, 'kites', KITES, true);
  stick(project, 'teapots', TEAPOTS);
  calm(project, 'candles', 'Pretend candle barn');
  await withApp(home, async ({ app }, page) => {
    await expect(page.locator('main section[aria-label="Needs you"] article'), 'companion: three wait').toHaveCount(3);
    expect(await heard(app)).toEqual([]);
    ask(project, 'candles', 'Pretend candle barn', 'Which wick?');
    await arrived(app, 1, 'the one real need');
    await quiet();
    expect((await heard(app)).map((p) => p.title)).toEqual(['Pretend candle barn']);
  });
});

test('the empty Focus box keeps its promise (AC4)', async () => {
  const home = tempDir('harness-home-');
  const project = writeProject(home, 'alpha');
  calm(project, 'umbrellas', UMBRELLAS);
  await withApp(home, async ({ app }, page) => {
    await page.getByRole('button', { name: 'Focus', exact: true }).click();
    await expect(page.getByText("Nothing is waiting on you. You'll get a ping when something comes up.")).toBeVisible();
    await picture(page, 'empty-focus');
    ask(project, 'umbrellas', UMBRELLAS);
    const [ping] = await arrived(app, 1, 'the promised ping');
    expect(ping).toMatchObject({ title: UMBRELLAS, body: `Question: ${COLOUR}` });
  });
});

// Only Windows has the shortcut, so only there is this a test at all.
if (process.platform === 'win32') {
  // Every packaged start in this file writes the shortcut, so the developer's own is saved before the first
  // of them and put back, or what the tests made is removed, after the last.
  const link = path.join(process.env['APPDATA'] ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Harness.lnk');
  let own: Buffer | null = null;
  test.beforeAll(() => {
    own = fs.existsSync(link) ? fs.readFileSync(link) : null;
  });
  test.afterAll(() => {
    if (own === null) fs.rmSync(link, { force: true });
    else fs.writeFileSync(link, own);
  });

  test('the packaged app keeps its Start menu shortcut, also after it was moved (AC5)', async () => {
    test.skip(!packaged, 'only the packaged app writes the shortcut; run with HARNESS_APP=packaged');
    const original = packagedExecutable();
    const moved = fs.mkdtempSync(path.join(desktopDir, 'dist', 'moved-app-'));
    const linkOf = (app: ElectronApplication) => app.evaluate(({ app: electron, shell }) => {
      try {
        const link = shell.readShortcutLink(
          `${electron.getPath('appData')}\\Microsoft\\Windows\\Start Menu\\Programs\\Harness.lnk`);
        return { target: link.target.toLowerCase(), appUserModelId: link.appUserModelId ?? '' };
      } catch {
        return null;
      }
    });
    const startsAt = async (executable: string) => {
      const opened = await openApp({ executable });
      try {
        await expect.poll(() => linkOf(opened.app), { message: `the shortcut to ${executable}` })
          .toEqual({ target: executable.toLowerCase(), appUserModelId: 'dev.harness.desktop' });
      } finally {
        await opened.close();
      }
    };
    try {
      fs.cpSync(path.dirname(original), moved, { recursive: true });
      await startsAt(path.join(moved, path.basename(original)));
      // The app has left that folder.
      await startsAt(original);
    } finally {
      removeDir(moved);
    }
  });
}
