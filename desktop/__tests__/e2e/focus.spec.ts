// Home · Focus of the built app, or of the packaged one, over a real worker and real project files.
import { expect, type Page, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { openApp, packaged } from './support/launch.js';
import {
  desktopDir, HOSTILE_TITLE, removeDir, tempDir, writeBoardWorld, writeFeature,
} from './support/world.js';

const kind = packaged ? 'packaged' : 'built';
const picture = (page: Page, name: string) => page.screenshot({
  path: path.join(desktopDir, 'dist', 'screenshots', `focus-${name}-${process.platform}-${kind}.png`), fullPage: true,
});

const decision = (page: Page) => page.locator('main section[aria-label="Decision"]');
const since = (page: Page) => page.locator('main section[aria-label="Since you left"]');

// The app over a home that `write` has filled, on its Focus screen.
async function onFocus(write: (home: string) => void, run: (page: Page) => Promise<void>): Promise<void> {
  const home = tempDir('harness-home-');
  try {
    write(home);
    const opened = await openApp({ home });
    try {
      const page = await opened.app.firstWindow();
      await expect(page.getByText('Connected', { exact: true })).toBeVisible();
      await expect(page.locator('main section[aria-label="Board"]'), 'the board').toBeVisible();
      await page.getByRole('button', { name: 'Focus', exact: true }).click();
      await run(page);
    } finally {
      await opened.close();
    }
  } finally {
    removeDir(home);
  }
}

const address = (page: Page) =>
  page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('worker'));

test('three decisions, one at a time (AC1)', async () => {
  await onFocus(writeBoardWorld, async (page) => {
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Three things need you. The rest is moving.');
    const board = (await (await fetch(`${await address(page)}/api/board`)).json()) as {
      columns: { needsYou: { project: string; title: string; need: { text: string } }[] };
    };
    const needs = board.columns.needsYou;
    expect(needs).toHaveLength(3);
    expect(new Set(needs.map((n) => n.title)).size, 'three different titles').toBe(3);

    await expect(decision(page)).toHaveCount(1);
    const shows = async (i: number) => {
      await expect(decision(page).getByText(`${i + 1} of 3`, { exact: true })).toBeVisible();
      await expect(decision(page)).toContainText(`${needs[i]!.project} · ${needs[i]!.title}`);
      await expect(decision(page).getByRole('heading', { level: 2 })).toHaveText(needs[i]!.need.text);
    };
    const press = (name: string) => decision(page).getByRole('button', { name }).click();

    await shows(0);
    await picture(page, 'one-of-three');
    await press('Next decision');
    await shows(1);
    await picture(page, 'two-of-three');
    await press('Next decision');
    await shows(2);
    await press('Next decision');
    await shows(0);
    await press('Previous decision');
    await shows(2);
  });
});

interface Line { readonly minutesAgo: number; readonly rest: string }

// Writes a Feature's progress log with each line at its own time, and returns those times.
function writeLog(project: string, fid: string, now: number, lines: readonly Line[]): string[] {
  const times = lines.map((l) => new Date(now - l.minutesAgo * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z'));
  fs.writeFileSync(path.join(project, 'tasks', 'features', fid, 'progress.log'),
    lines.map((l, i) => `[harness] ts=${times[i]} feature=${fid} ${l.rest}\n`).join(''));
  return times;
}

const committed = (minutesAgo: number, sid: string): Line =>
  ({ minutesAgo, rest: `story=${sid} event=story-committed phase=coding detail="committed"` });
const started = (minutesAgo: number, sid: string): Line =>
  ({ minutesAgo, rest: `story=${sid} event=story-started phase=coding detail="started"` });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// The hour without a leading zero, on a 24-hour clock, after the day when that is not the day of `now`. The app
// runs in this process's time zone.
const clock = (ts: string, now: Date): string => {
  const date = new Date(ts);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (date.toDateString() === now.toDateString()) return time;
  const year = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()} `;
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${year}${time}`;
};

// Exactly the time as written on the day the test started or on the day it looks, which differ only when the
// run crosses midnight.
const timeOf = (ts: string, started: number): RegExp =>
  new RegExp(`^(${clock(ts, new Date(started))}|${clock(ts, new Date())})$`);

test('Since you left lists what happened, with times (AC3)', async () => {
  const now = Date.now();
  // Two projects whose logs overlap in time, with nine events between them.
  let billing: string[] = [];
  let docs: string[] = [];
  const write = (home: string) => {
    const [alpha, beta] = ['alpha', 'beta'].map((id) => path.join(home, 'fixtures', id)) as [string, string];
    const stories = ['committed', 'committed', 'running:code'];
    writeFeature(alpha, 'billing', { title: 'Usage billing', stories });
    writeFeature(beta, 'search', { title: HOSTILE_TITLE, stories });
    billing = writeLog(alpha, 'billing', now, [
      started(90, 's10'), committed(70, 's10'), started(50, 's20'), committed(30, 's20'), started(10, 's30'),
      { minutesAgo: 1, rest: 'story=s30 event=step phase=coding detail="code written"' },
    ]);
    docs = writeLog(beta, 'search', now, [
      started(80, 's10'), committed(60, 's10'), started(40, 's20'),
      { minutesAgo: 20, rest: 'event=pr-opened phase=shipping detail="PR #102"' },
    ]);
    fs.writeFileSync(path.join(home, 'projects.json'),
      JSON.stringify({ projects: [{ id: 'alpha', path: alpha }, { id: 'beta', path: beta }] }));
  };

  await onFocus(write, async (page) => {
    const newest: [string, string][] = [
      ['Usage billing started story 3', billing[4]!],
      [`${HOSTILE_TITLE} opened PR #102`, docs[3]!],
      ['Usage billing: story 2 committed', billing[3]!],
      [`${HOSTILE_TITLE} started story 2`, docs[2]!],
      ['Usage billing started story 2', billing[2]!],
      [`${HOSTILE_TITLE}: story 1 committed`, docs[1]!],
      ['Usage billing: story 1 committed', billing[1]!],
      [`${HOSTILE_TITLE} started story 1`, docs[0]!],
    ];
    const rows = since(page).getByRole('listitem');
    await expect(rows).toHaveCount(8);
    for (const [i, [text, ts]] of newest.entries()) {
      await expect(rows.nth(i)).toContainText(text);
      await expect(rows.nth(i).getByText(timeOf(ts, now))).toBeVisible();
    }
    await expect(since(page), 'the ninth is left out').not.toContainText('Usage billing started story 1');
    await expect(page.locator('main img'), 'no element was made of a title').toHaveCount(0);

    const reply = (await (await fetch(`${await address(page)}/api/activity`)).json()) as { events: { text: string }[] };
    console.log('GET /api/activity:', JSON.stringify(reply));
    expect(reply.events.map((e) => e.text)).toEqual(newest.map(([text]) => text));
    await picture(page, 'since-you-left');

    await page.getByRole('navigation', { name: 'Projects' }).getByRole('button').filter({ hasText: 'alpha' }).click();
    await expect(rows).toHaveCount(5);
    await expect(since(page)).toContainText('Usage billing started story 1');
    await expect(since(page)).not.toContainText(HOSTILE_TITLE);
  });
});
