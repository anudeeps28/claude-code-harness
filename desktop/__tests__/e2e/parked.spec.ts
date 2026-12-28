// The Parked row, Resume and Park, and a program left running, in the built app over a real worker (story
// 6jFMvcrqW9R5jr3R: AC7, AC9, AC11, AC12).
import { expect, type Locator, test } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  cardIn, column, decision, framedIn, inQueueWorld, listsOf, needs, parkedEntry, parkedRow, picture, queue, show,
  startBuild, titleRow, type WorkerBoard,
} from './support/queue-app.js';
import { type QueueFeature, type QueueWorld, type Worker, writeWhole } from './support/world.js';

const feature = (fid: string, title: string, more: Partial<QueueFeature> = {}): QueueFeature => ({ fid, title, stories: 2, ...more });
const TWO_PARKED = [
  feature('filters', 'Search filters', { stories: 5, saved: 3, parked: true }),
  feature('export', 'Export to PDF', { stories: 3, saved: 1, parked: true }),
];
const resume = (within: Locator) => within.getByRole('button', { name: 'Resume' });
const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox();
  expect(box, 'it is drawn').not.toBeNull();
  return box!;
};

test('the Parked row stands below the columns, two entries side by side, one below the other when narrow (AC7)', async () => {
  await inQueueWorld({ features: TWO_PARKED, slots: 1, first: 'works' }, async ({ page, app }) => {
    const first = parkedEntry(page, 'Search filters');
    const second = parkedEntry(page, 'Export to PDF');
    await expect(first).toContainText('Parked by you · 3 of 5 stories done');
    await expect(second).toContainText('Parked by you · 1 of 3 stories done');
    await expect(titleRow(page)).toContainText('2 parked');
    const width = async (pixels: number) => {
      await app.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, 640), pixels);
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(pixels);
    };
    for (const theme of ['first', 'second']) {
      await width(1200);
      expect((await boxOf(parkedRow(page))).y).toBeGreaterThan((await boxOf(column(page, 'Up next'))).y);
      const [a, b] = [await boxOf(first), await boxOf(second)];
      expect(Math.abs(a.y - b.y), 'side by side').toBeLessThan(2);
      await picture(page, `parked-wide-${theme}`);
      await width(700);
      const [c, d] = [await boxOf(first), await boxOf(second)];
      expect(Math.abs(c.y - d.y), 'one below the other').toBeGreaterThan(20);
      await picture(page, `parked-narrow-${theme}`);
      await page.getByRole('button', { name: /theme|light|dark/i }).click();
    }
  });
});

test('Resume puts it in Up next, then in Running (AC9)', async () => {
  const features = [feature('holder', 'Holder'), feature('ahead', 'Team invites'), ...TWO_PARKED.slice(0, 1)];
  const before = async (world: QueueWorld, worker: Worker) => {
    await startBuild(world, worker, 'holder');
    await queue(world, worker, 'ahead');
  };
  await inQueueWorld({ features, slots: 1, first: 'works', before }, async ({ page, world, worker }) => {
    await expect(resume(parkedEntry(page, 'Search filters'))).toBeEnabled();
    await picture(page, 'resume-before');
    await resume(parkedEntry(page, 'Search filters')).click();

    const card = cardIn(page, 'Up next', 'Search filters');
    await expect(card).toContainText('Resumes at the next free slot');
    await expect(card.getByText('2', { exact: true }), 'last in line, with its number').toBeVisible();
    await expect(parkedRow(page)).toHaveCount(0);
    expect(world.started('filters'), 'the slot is held').toEqual([]);
    await picture(page, 'resume-queued');

    world.slots(3);
    // A change to the queue that changes nothing: the worker looks again.
    const { items } = await world.ask<{ items: { project: string; fid: string }[] }>(worker, 'GET', '/api/queue');
    await world.ask(worker, 'PUT', '/api/queue', { items: items.map(({ project, fid }) => ({ project, fid })) });
    const running = cardIn(page, 'Running', 'Search filters');
    await expect(running).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => world.started('filters')).toHaveLength(1);
    await expect(running.getByRole('img', { name: '3 of 5 stories done' }), 'its earlier stories are kept').toBeVisible();
    await picture(page, 'resume-running');
  });
});

test('Park a paused and a stuck build (AC12)', async () => {
  const features = [feature('first', 'Checkout', { saved: 1 }), feature('second', 'Invoices'), feature('third', 'Refunds')];
  const before = async (world: QueueWorld, worker: Worker) => {
    await startBuild(world, worker, 'first');
    await queue(world, worker, 'second');
    await world.ask(worker, 'POST', '/api/features/shop/first/pause');
    await expect.poll(async () => (await world.ask<WorkerBoard>(worker, 'GET', '/api/board')).columns['running']?.[0]?.status).toBe('Paused');
  };
  await inQueueWorld({ features, slots: 1, first: { waits: 'Which name?' }, before }, async ({ page, world, worker }) => {
    const saves = () => spawnSync('git', ['-C', world.project, 'rev-parse', 'feature/first-work'], { encoding: 'utf8' }).stdout.trim();
    const state = path.join(world.project, 'tasks', 'features', 'first', 'feature-state.md');
    const [head, text] = [saves(), fs.readFileSync(state, 'utf8')];
    const park = framedIn(page, 'Running', 'Checkout').getByRole('button', { name: /^Park/ });
    await expect(resume(framedIn(page, 'Running', 'Checkout'))).toBeEnabled();
    await expect(park).toBeEnabled();
    expect(world.started('second'), 'the next in line waits for the slot').toEqual([]);
    await picture(page, 'park-paused-before');
    // The next build gets stuck on its first story and ends.
    world.builds({ stuckOn: 'second-1' });
    await park.click();

    await expect(parkedEntry(page, 'Checkout')).toContainText('Parked by you · 1 of 2 stories done');
    await expect(cardIn(page, 'Running', 'Checkout')).toHaveCount(0);
    await expect.poll(() => world.started('second'), { message: 'the next in line starts' }).toHaveLength(1);
    expect([saves(), fs.readFileSync(state, 'utf8')], 'its saves and files are as they were').toEqual([head, text]);
    await picture(page, 'park-paused-after');

    const stuck = needs(page).locator('article').filter({ hasText: 'Invoices' });
    await expect(stuck).toContainText('Stuck');
    await queue(world, worker, 'third');
    expect(world.started('third'), 'the stuck build keeps the slot').toEqual([]);
    await picture(page, 'park-stuck-before');
    world.builds('works');
    await show(page, 'Focus');
    await expect(decision(page)).toContainText('Invoices');
    await decision(page).getByRole('button', { name: 'Park it, free the slot' }).click();
    await expect.poll(() => world.started('third'), { message: 'the next in line starts' }).toHaveLength(1);
    await show(page, 'Board');
    await expect(parkedEntry(page, 'Invoices')).toContainText('Parked by you');
    await expect(needs(page).locator('article')).toHaveCount(0);
    expect((await world.ask<WorkerBoard>(worker, 'GET', '/api/board')).slots.inUse).toBe(1);
    expect(await listsOf(world, worker, 'second')).toEqual(['parked']);
    await picture(page, 'park-stuck-after');
  });
});

const LAST_WORDS = 'so it was left on.';

// Whether the last words of the note are drawn inside every box that cuts off what leaves it.
async function readable(within: Locator, what: string): Promise<void> {
  await expect(within, what).toContainText(LAST_WORDS);
  await within.scrollIntoViewIfNeeded();
  const cut = await within.evaluate((root, words) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? '').indexOf(words);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + words.length);
      const drawn = Array.from(range.getClientRects());
      if (drawn.length === 0) return 'not drawn';
      for (let box = node.parentElement; box !== null && box !== document.body; box = box.parentElement) {
        const style = getComputedStyle(box);
        if (style.overflow === 'visible' && box !== root) continue;
        const edge = box.getBoundingClientRect();
        const outside = drawn.some((r) => r.left < edge.left - 1 || r.right > edge.right + 1 || r.top < edge.top - 1 || r.bottom > edge.bottom + 1);
        if (outside) return `cut off by ${box.tagName}.${box.className}`;
      }
      return '';
    }
    return 'the words are in no one piece of text';
  }, LAST_WORDS);
  expect(cut, what).toBe('');
}

test('a program left running is named where you look (AC11)', async () => {
  // Our own program stands for the one left on, so that a worker that looks finds it there.
  const program = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000); setTimeout(() => {}, 300000)'], { stdio: 'ignore' });
  const name = process.platform === 'win32' ? `node (process ${program.pid})` : `process ${program.pid}`;
  const features = [
    feature('pr', 'Dark mode', { saved: 2 }), feature('done', 'Login page', { saved: 2 }),
    feature('aside', 'Export to PDF', { stories: 3, saved: 1, parked: true }), feature('asks', 'Invoices'),
  ];
  const before = async (world: QueueWorld, worker: Worker) => {
    const git = (...args: string[]) => spawnSync('git', ['-C', world.project, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args]);
    git('merge', '-q', '--no-ff', '-m', 'merge', 'feature/done-work');
    const log = (fid: string, line: string) => fs.appendFileSync(path.join(world.project, 'tasks', 'features', fid, 'progress.log'),
      `[harness] ts=${new Date().toISOString()} feature=${fid} ${line}\n`);
    // The code platform's answer: Dark mode's branch has an open PR.
    const open = JSON.stringify([{ number: 41, state: 'open', headSha: git('rev-parse', 'feature/pr-work').stdout.toString().trim(), base: 'main', createdAt: new Date().toISOString(), mergedAt: null }]);
    fs.writeFileSync(path.join(world.project, '.claude', 'code-platform', 'active', 'get-branch-prs.sh'),
      `#!/bin/bash\nif [ "$1" = feature/pr-work ]; then echo '${open}'; else echo '[]'; fi\n`);
    log('pr', 'event=pr-opened phase=shipping detail="PR #41"');
    log('pr', 'event=run-finished phase=shipping detail=""');
    fs.writeFileSync(path.join(world.project, 'tasks', 'features', 'asks', 'questions.json'), JSON.stringify([{
      id: 'q1', text: 'Email it at once?', answer: null, options: [],
    }]));
    // The saved runs, as a worker that could not end a program leaves them.
    const home = path.resolve(world.project, '..', '..');
    const runs = features.map((f, i) => ({
      project: 'shop', fid: f.fid, run: `00000000-0000-4000-8000-00000000000${i + 1}`, pid: 2 ** 30 + i, state: 'ended',
      leftOn: [name], ...(f.parked ? { control: 'parked' } : {}),
    }));
    writeWhole(path.join(home, 'runs.json'), JSON.stringify({ runs }));
    const where = () => Promise.all(['pr', 'done', 'asks'].map((fid) => listsOf(world, worker, fid)));
    await expect.poll(where, { message: 'companion: each card is where the test looks for it' }).toEqual([['inPr'], ['merged'], ['needsYou']]);
  };
  try {
    await inQueueWorld({ features, slots: 5, first: 'works', before }, async ({ page }) => {
      const asking = needs(page).locator('article').filter({ hasText: 'Invoices' });
      await readable(cardIn(page, 'In PR', 'Dark mode'), 'the In PR card');
      await readable(cardIn(page, 'Merged', 'Login page'), 'the Merged card');
      await readable(parkedEntry(page, 'Export to PDF'), 'the Parked entry');
      await readable(asking, 'the Needs you card');
      await picture(page, 'left-running');
      await show(page, 'Focus');
      await expect(decision(page)).toContainText('Invoices');
      await readable(decision(page), 'Focus');
      await picture(page, 'left-running-focus');
    });
  } finally {
    program.kill('SIGKILL');
  }
});

const gitIn = (world: QueueWorld, ...args: string[]) =>
  spawnSync('git', ['-C', world.project, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' });

test('a parked build with an open PR stays in In PR, and its Resume there carries it on (AC9)', async () => {
  const before = async (world: QueueWorld) => {
    const head = gitIn(world, 'rev-parse', 'feature/pr-work').stdout.trim();
    const folder = path.join(world.project, 'tasks', 'features', 'pr');
    // Its PR is open and CI still owes it a suite, so the build is not over.
    fs.appendFileSync(path.join(folder, 'feature-state.md'), 'ci-owed: e2e\n');
    const open = JSON.stringify([{ number: 41, state: 'open', headSha: head, base: 'main', createdAt: new Date().toISOString(), mergedAt: null }]);
    fs.writeFileSync(path.join(world.project, '.claude', 'code-platform', 'active', 'get-branch-prs.sh'),
      `#!/bin/bash\nif [ "$1" = feature/pr-work ]; then echo '${open}'; else echo '[]'; fi\n`);
    fs.appendFileSync(path.join(folder, 'progress.log'),
      `[harness] ts=${new Date().toISOString()} feature=pr event=pr-opened phase=shipping detail="PR #41"\n`);
  };
  const features = [feature('pr', 'Dark mode', { saved: 2, parked: true })];
  await inQueueWorld({ features, slots: 1, first: 'works', before }, async ({ page, world }) => {
    const framed = framedIn(page, 'In PR', 'Dark mode');
    await expect(framed).toContainText('PR #41 · Parked by you');
    await expect(parkedRow(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Resume' })).toHaveCount(1);
    await picture(page, 'in-pr-parked');
    await resume(framed).click();
    await expect.poll(() => world.started('pr'), { message: 'its build is carried on' }).toHaveLength(1);
    await expect(cardIn(page, 'In PR', 'Dark mode')).not.toContainText('Parked by you');
    await expect(page.getByRole('button', { name: 'Resume' })).toHaveCount(0);
  });
});

test('a parked entry pauses the Feature that started although it waits for it (AC7)', async () => {
  const features = [feature('base', 'Sign-in', { saved: 1, parked: true }), feature('dark', 'Dark mode')];
  const before = async (world: QueueWorld, worker: Worker) => {
    await startBuild(world, worker, 'dark');
    const issue = path.join(world.project, 'tasks', 'issues', 'dark.md');
    const text = fs.readFileSync(issue, 'utf8');
    expect(text, 'companion: the line that is changed is there').toContain('blocked_by: []');
    fs.writeFileSync(issue, text.replace('blocked_by: []', 'blocked_by: [base]'));
  };
  await inQueueWorld({ features, slots: 2, first: 'works', before }, async ({ page, app }) => {
    const entry = parkedEntry(page, 'Sign-in');
    await expect(entry).toContainText('Dark mode has started already · Parked by you · 1 of 2 stories done');
    const pause = entry.getByRole('button', { name: 'Pause Dark mode' });
    await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(700, 640));
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(700);
    const inside = await boxOf(entry);
    for (const button of [pause, resume(entry)]) {
      const box = await boxOf(button);
      expect(box.x, 'inside the entry').toBeGreaterThanOrEqual(inside.x);
      expect(box.x + box.width, 'inside the entry').toBeLessThanOrEqual(inside.x + inside.width);
    }
    await picture(page, 'parked-pause');
    await pause.click();
    await expect(cardIn(page, 'Running', 'Dark mode')).toContainText('Paus');
    await expect(pause).toHaveCount(0);
  });
});
