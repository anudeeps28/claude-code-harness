// Builds the /api/board shape of worker/README.md's Interface from each project's files. Nothing is cached.
import { loadFeature, featureFolders } from './board-files.js';
import type { Read } from './board-files.js';
import { place } from './board-classify.js';
import type { Column, Placed } from './board-classify.js';
import { slotsInUse, summarize } from './board-summary.js';
import { withTracker } from './board-tracker.js';
import type { Board, BoardCard, BoardOptions } from './board-types.js';
import type { Project } from './projects.js';
import { DEFAULT_SLOTS } from './settings.js';

export type { Bar, Board, BoardCard, BoardOptions, BoardStory, Dot } from './board-types.js';

async function projectCards(project: Project, options: BoardOptions): Promise<Read<readonly Placed[]>> {
  const now = options.now.getTime();
  const loaded = featureFolders(project.path).map((fid) => loadFeature(project.path, project.id, fid));
  const placed = await Promise.all(
    loaded.flatMap((r) => (r.value === null ? [] : [place(r.value, project.id, project.path, now, options.workerRuns)])),
  );
  const tracked = withTracker(project, placed);
  const placedWarnings = placed.flatMap((p) => p.warnings ?? []);
  return { value: tracked.value, warnings: [...loaded.flatMap((r) => r.warnings), ...placedWarnings, ...tracked.warnings] };
}

function columnsOf(placed: readonly Placed[]): Record<Column, BoardCard[]> {
  const of = (column: Column): BoardCard[] => placed.filter((p) => p.column === column).map((p) => p.card);
  return {
    needsYou: of('needsYou'), upNext: of('upNext'), running: of('running'), inPr: of('inPr'), merged: of('merged'),
    completed: of('completed'),
  };
}

export async function buildBoard(projects: readonly Project[], options: BoardOptions): Promise<Board> {
  const built = [];
  for (const project of projects) built.push({ project, ...(await projectCards(project, options)) });
  const shown = built.filter((b) => options.only === undefined || b.project.id === options.only);
  const placed = shown.flatMap((b) => b.value);
  const { completed, ...columns } = columnsOf(placed);
  return {
    projects: shown.map((b) => ({ id: b.project.id, path: b.project.path, ...summarize(b.value) })),
    all: summarize(placed),
    slots: { inUse: slotsInUse(built.flatMap((b) => b.value)), total: options.slots ?? DEFAULT_SLOTS },
    columns,
    completed,
    counts: {
      needsYou: columns.needsYou.length,
      upNext: columns.upNext.length,
      running: columns.running.length,
      inPr: columns.inPr.length,
      merged: columns.merged.length,
    },
    warnings: shown.flatMap((b) => b.warnings),
  };
}
