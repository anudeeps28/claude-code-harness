// Builds the /api/board shape of worker/README.md's Interface from each project's files. Nothing is cached.
import { loadFeature, featureFolders, unmadeFacts } from './board-files.js';
import type { Read } from './board-files.js';
import { place } from './board-classify.js';
import type { Column, Placed } from './board-classify.js';
import { withTracker } from './board-tracker.js';
import type { Board, BoardCard, BoardOptions } from './board-types.js';
import type { Project } from './projects.js';
import { readTrackerItemsChecked } from './readers/tracker-local.js';
import { stepWarnings } from './steps-file.js';
import { EMPTY_UP_NEXT } from './up-next-view.js';

export type { Bar, Board, BoardCard, BoardOptions, BoardStory, Dot } from './board-types.js';

// Numbered cards first, in their order; the others stay as they were.
const byPosition = (a: BoardCard, b: BoardCard): number => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER);

async function projectCards(project: Project, options: BoardOptions): Promise<Read<readonly Placed[]>> {
  const now = options.now.getTime();
  const folders = featureFolders(project.path);
  const tracker = readTrackerItemsChecked(project.path);
  const items = tracker.value;
  const upNext = options.upNext ?? EMPTY_UP_NEXT;
  // A Feature that is being planned has its card before it has a folder.
  const unmade = items.filter((i) => !folders.includes(i.id) && upNext.planning.has(`${project.id}/${i.id}`));
  const loaded = [
    ...folders.map((fid) => loadFeature(project.path, project.id, fid)),
    ...unmade.map((i) => ({ value: unmadeFacts(i.id, i.title), warnings: [] })),
  ];
  const placed = await Promise.all(
    loaded.flatMap((r) => {
      if (r.value === null) return [];
      const fid = r.value.fid;
      const { stopped, controls, planning, unapproved } = upNext;
      const context = { project: project.id, dir: project.path, now, runs: options.workerRuns, stopped, controls, planning, unapproved, live: options.live };
      return [place(r.value, { ...context, task: items.find((i) => i.id === fid) })];
    }),
  );
  const tracked = withTracker(project, placed, items, upNext);
  const placedWarnings = placed.flatMap((p) => p.warnings ?? []);
  const trackerWarnings = tracker.warnings.map((w) => `${project.id}: ${w}`);
  return { value: tracked, warnings: [...loaded.flatMap((r) => r.warnings), ...placedWarnings, ...trackerWarnings, ...stepWarnings(project.path, project.id)] };
}

export async function buildBoard(projects: readonly Project[], options: BoardOptions): Promise<Board> {
  const lists: Record<Column, BoardCard[]> = { needsYou: [], upNext: [], running: [], inPr: [], merged: [], completed: [] };
  const built = [];
  for (const project of projects) built.push(await projectCards(project, options));
  for (const { column, card } of built.flatMap((b) => b.value)) lists[column].push(card);
  const upNext = options.upNext ?? EMPTY_UP_NEXT;
  const warnings = [...built.flatMap((b) => b.warnings), ...upNext.warnings];
  const { completed, ...rest } = lists;
  const columns = { ...rest, upNext: [...rest.upNext].sort(byPosition) };
  return {
    projects: projects.map((p) => ({ id: p.id, path: p.path })),
    columns,
    completed,
    counts: {
      needsYou: columns.needsYou.length,
      upNext: columns.upNext.length,
      running: columns.running.length,
      inPr: columns.inPr.length,
      merged: columns.merged.length,
    },
    slots: upNext.slots,
    warnings,
  };
}
