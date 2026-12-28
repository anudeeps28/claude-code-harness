// The queue, a waiting run and the slots, in the built app over a real worker (story 6jFMvcrqW9R5jr3R: AC1, AC2, AC3).
import { expect, type Page, test } from '@playwright/test';
import {
  cardIn, column, decision, inQueueWorld, needs, parkedRow, picture, queue, show, startBuild, type WorkerBoard,
} from './support/queue-app.js';

const MESSAGE = 'Shall I keep the <b>old</b> names?';
const feature = (fid: string, title: string, more: object = {}) => ({ fid, title, stories: 2, ...more });

// The number on a card: a part of it that is that number and nothing else.
const numbered = async (page: Page, title: string, number: number) =>
  expect(cardIn(page, 'Up next', title).getByText(String(number), { exact: true }), `${title} is number ${number}`).toBeVisible();

test("Up next is numbered in the queue's order, with no parked card in it (AC1)", async () => {
  // The order in the queue is not that of the ids.
  const features = [
    feature('holder', 'Holder'), feature('zeta', 'Zeta feature'), feature('mid', 'Middle feature'), feature('alpha', 'Alpha feature'),
    feature('loose', 'Loose feature'), feature('aside', 'Search filters', { parked: true }),
  ];
  const before = async (world: Parameters<typeof startBuild>[0], worker: Parameters<typeof startBuild>[1]) => {
    await startBuild(world, worker, 'holder');
    for (const fid of ['zeta', 'mid', 'alpha']) await queue(world, worker, fid);
  };
  await inQueueWorld({ features, slots: 1, first: 'works', before }, async ({ page, world, worker }) => {
    await numbered(page, 'Zeta feature', 1);
    await numbered(page, 'Middle feature', 2);
    await numbered(page, 'Alpha feature', 3);
    await expect(cardIn(page, 'Up next', 'Loose feature')).toContainText('Approved · not in Up next');
    await expect(cardIn(page, 'Up next', 'Loose feature').getByText(/^\d+$/), 'not in the queue: no number').toHaveCount(0);
    await expect(cardIn(page, 'Up next', 'Search filters')).toHaveCount(0);
    await expect(parkedRow(page)).toContainText('Search filters');
    await expect(parkedRow(page)).toContainText('Parked by you');
    await expect(parkedRow(page).getByText(/^\d+$/), 'no number in the row').toHaveCount(0);
    await picture(page, 'queue-numbered');

    const order = ['alpha', 'zeta', 'mid', 'aside'].map((fid) => ({ project: 'shop', fid }));
    await world.ask(worker, 'PUT', '/api/queue', { items: order });
    await numbered(page, 'Alpha feature', 1);
    await numbered(page, 'Zeta feature', 2);
    await numbered(page, 'Middle feature', 3);
  });
});

test('a waiting run is a Needs-you card (AC2)', async () => {
  const features = [feature('asks', 'Team workspaces')];
  const before = async (world: Parameters<typeof startBuild>[0], worker: Parameters<typeof startBuild>[1]) => startBuild(world, worker, 'asks');
  await inQueueWorld({ features, slots: 2, first: { waits: MESSAGE }, before }, async ({ page, world, worker }) => {
    const card = needs(page).locator('article').filter({ hasText: 'Team workspaces' });
    await expect(card).toContainText('Waiting on you');
    // The tag is read as text, not drawn.
    await expect(card).toContainText(MESSAGE);
    await expect(card.locator('b')).toHaveCount(0);
    await expect(page.locator('header')).toContainText('1 need you');
    const board = await world.ask<WorkerBoard>(worker, 'GET', '/api/board');
    expect(board.columns['needsYou']?.[0]?.lastMessage).toBe(MESSAGE);
    await picture(page, 'queue-waiting');
    await show(page, 'Focus');
    await expect(decision(page)).toContainText('Waiting on you');
    await expect(decision(page)).toContainText(MESSAGE);
    await picture(page, 'queue-waiting-focus');
  });
});

for (const total of [3, 5]) {
  test(`slots in use is the worker's count, with ${total} slots (AC3)`, async () => {
    // A planning run holds a slot while its Feature is in Up next, so no card in Running stands for it.
    const features = [feature('plans', 'Versioned API docs', { approved: false })];
    const before = async (world: Parameters<typeof startBuild>[0], worker: Parameters<typeof startBuild>[1]) => {
      await world.ask(worker, 'POST', '/api/features/shop/plans/plan');
      await expect.poll(async () => (await world.ask<WorkerBoard>(worker, 'GET', '/api/board')).slots.inUse).toBe(1);
    };
    await inQueueWorld({ features, slots: total, first: 'works', before }, async ({ page, world, worker }) => {
      const board = await world.ask<WorkerBoard>(worker, 'GET', '/api/board');
      expect([board.slots, board.columns['running']]).toEqual([{ inUse: 1, total }, []]);
      await expect(column(page, 'Running')).toContainText(`1 of ${total} slots in use`);
      await show(page, 'Focus');
      await expect(page.getByRole('heading', { name: `Running · 1 of ${total} slots` })).toBeVisible();
    });
  });
}
