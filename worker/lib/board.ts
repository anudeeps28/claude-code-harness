// Builds the /api/board shape of worker/README.md's Interface from each project's files. Nothing is cached.
import { loadFeature, featureFolders } from './board-files.js';
import type { Read } from './board-files.js';
import { place } from './board-classify.js';
import type { Column, Placed } from './board-classify.js';
import { withTracker } from './board-tracker.js';
import type { Board, BoardCard, BoardOptions } from './board-types.js';
import type { Project } from './projects.js';
import { stepWarnings } from './steps-file.js';

export type { Bar, Board, BoardCard, BoardOptions, BoardStory, Dot } from './board-types.js';

async function projectCards(project: Project, options: BoardOptions): Promise<Read<readonly Placed[]>> {
  const now = options.now.getTime();
  const loaded = featureFolders(project.path).map((fid) => loadFeature(project.path, project.id, fid));
  const placed = await Promise.all(
    loaded.flatMap((r) => (r.value === null ? [] : [place(r.value, project.id, project.path, now, options.workerRuns)])),
  );
  const tracked = withTracker(project, placed);
  const placedWarnings = placed.flatMap((p) => p.warnings ?? []);
  return { value: tracked.value, warnings: [...loaded.flatMap((r) => r.warnings), ...placedWarnings, ...tracked.warnings, ...stepWarnings(project.path, project.id)] };
}

export async function buildBoard(projects: readonly Project[], options: BoardOptions): Promise<Board> {
  const lists: Record<Column, BoardCard[]> = { needsYou: [], upNext: [], running: [], inPr: [], merged: [], completed: [] };
  const built = [];
  for (const project of projects) built.push(await projectCards(project, options));
  for (const { column, card } of built.flatMap((b) => b.value)) lists[column].push(card);
  const warnings = built.flatMap((b) => b.warnings);
  const { completed, ...columns } = lists;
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
    warnings,
  };
}
