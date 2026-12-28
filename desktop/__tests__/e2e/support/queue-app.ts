// The app on the Board over a queue world and its worker, and the parts of its screens (not a test file).
import { expect, type Locator, type Page } from '@playwright/test';
import path from 'node:path';
import { type OpenApp, openApp, packaged } from './launch.js';
import {
  type Build, desktopDir, type QueueFeature, type QueueWorld, removeDir, tempDir, type Worker, writeQueueWorld,
} from './world.js';

const kind = packaged ? 'packaged' : 'built';
export const picture = (page: Page, name: string) => page.screenshot({
  path: path.join(desktopDir, 'dist', 'screenshots', `${name}-${process.platform}-${kind}.png`), fullPage: true,
});

export const needs = (page: Page) => page.locator('main section[aria-label="Needs you"]');
export const decision = (page: Page) => page.locator('main section[aria-label="Decision"]');
export const column = (page: Page, name: string) => page.locator(`main section[aria-label="Board"] [aria-label="${name}"]`);
const titled = (page: Page, title: string) => page.locator('.board-card-title', { hasText: title });
export const cardIn = (page: Page, name: string, title: string) =>
  column(page, name).locator('button.board-card').filter({ has: titled(page, title) });
// The card with the buttons that stand beside it.
export const framedIn = (page: Page, name: string, title: string) =>
  column(page, name).locator('.board-framed, .board-slot').filter({ has: titled(page, title) });
export const parkedRow = (page: Page) => page.getByRole('region', { name: 'Parked', exact: true });
export const show = (page: Page, screen: 'Board' | 'Focus') => page.getByRole('button', { name: screen, exact: true }).click();
export const titleRow = (page: Page) => page.locator('main .title-row p');

// The smallest part of the Parked row that holds the title and says it is parked, with its Resume.
export const parkedEntry = (page: Page, title: string): Locator =>
  parkedRow(page).locator('div, li, article')
    .filter({ hasText: title }).filter({ hasText: 'Parked by you' }).filter({ has: page.getByRole('button', { name: 'Resume' }) })
    .last();

export interface Opened {
  readonly page: Page;
  readonly app: OpenApp;
  readonly world: QueueWorld;
  readonly worker: Worker;
}

export interface Setup {
  readonly features: readonly QueueFeature[];
  readonly slots: number;
  readonly first: Build;
  // What happens before the app opens.
  readonly before?: (world: QueueWorld, worker: Worker) => Promise<void>;
}

export async function inQueueWorld(setup: Setup, run: (opened: Opened) => Promise<void>): Promise<void> {
  const home = tempDir('harness-home-');
  let world: QueueWorld | undefined;
  try {
    world = writeQueueWorld(home, setup.features, setup.slots, setup.first);
    const worker = await world.start();
    try {
      await setup.before?.(world, worker);
      const app = await openApp({ home, port: worker.port });
      try {
        const page = await app.app.firstWindow();
        await expect(page.getByText('Connected', { exact: true })).toBeVisible();
        await expect(page.locator('main section[aria-label="Board"]'), 'the board').toBeVisible();
        await run({ page, app, world, worker });
      } finally {
        await app.close();
      }
    } finally {
      await worker.stop();
    }
  } finally {
    world?.end();
    removeDir(home);
  }
}

// Puts the Feature in Up next; with a free slot its build starts, and this waits for it.
export async function startBuild(world: QueueWorld, worker: Worker, fid: string): Promise<void> {
  await world.ask(worker, 'POST', `/api/features/shop/${fid}/start`);
  await expect.poll(() => world.started(fid), { message: `a build of ${fid}` }).toHaveLength(1);
}

export const queue = (world: QueueWorld, worker: Worker, fid: string) =>
  world.ask(worker, 'POST', `/api/features/shop/${fid}/start`);

export interface WorkerCard { readonly fid: string; readonly status: string; readonly lastMessage: string | null }
export interface WorkerBoard {
  readonly columns: Readonly<Record<string, readonly WorkerCard[]>>;
  readonly slots: { readonly inUse: number; readonly total: number };
}

// The names of the worker's lists that hold the Feature.
export const listsOf = async (world: QueueWorld, worker: Worker, fid: string): Promise<string[]> => {
  const board = await world.ask<WorkerBoard>(worker, 'GET', '/api/board');
  return Object.entries(board.columns).filter(([, cards]) => cards.some((c) => c.fid === fid)).map(([name]) => name);
};
