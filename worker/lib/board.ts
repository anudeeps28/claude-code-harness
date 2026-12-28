// Builds the /api/board shape of worker/README.md's Interface from each project's files, read afresh for each board.
// What git and the code platform said is kept (readers/git-cache.ts, branch-prs.ts).
import { loadFeature, featureFolders, unmadeFacts } from './board-files.js';
import type { Read } from './board-files.js';
import { place } from './board-place.js';
import type { Column, Placed } from './board-classify.js';
import { slotsInUse, summarize } from './board-summary.js';
import { withTracker } from './board-tracker.js';
import { askFinished } from './finished.js';
import type { Board, BoardCard, BoardOptions } from './board-types.js';
import { readingsOnce } from './proof.js';
import type { Project } from './projects.js';
import { historyWarnings } from './readers/git-proof.js';
import { readTrackerItemsChecked } from './readers/tracker-local.js';
import type { TrackerItem } from './readers/tracker-local.js';
import { DEFAULT_SLOTS } from './settings.js';
import { stepWarnings } from './steps-file.js';
import { EMPTY_UP_NEXT } from './up-next-view.js';

export type { Bar, Board, BoardCard, BoardOptions, BoardStory, Dot } from './board-types.js';

// The Feature, those its task says it waits for and those that wait for it.
function around(fid: string, items: readonly TrackerItem[]): ReadonlySet<string> {
  const blockers = items.find((i) => i.id === fid)?.blockedBy ?? [];
  return new Set([fid, ...blockers, ...items.filter((i) => i.blockedBy.includes(fid)).map((i) => i.id)]);
}

// Numbered cards first, in their order; the others stay as they were.
const byPosition = (a: BoardCard, b: BoardCard): number => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER);

async function projectCards(project: Project, options: BoardOptions): Promise<Read<readonly Placed[]>> {
  const now = options.now.getTime();
  const folders = featureFolders(project.path);
  const tracker = readTrackerItemsChecked(project.path);
  const items = tracker.value;
  const upNext = options.upNext ?? EMPTY_UP_NEXT;
  const refs = (options.readings ?? readingsOnce())(project);
  // A Feature that is being planned has its card before it has a folder.
  const wanted = options.of === undefined ? undefined : around(options.of, items);
  const isWanted = (fid: string): boolean => wanted?.has(fid) !== false;
  const unmade = items.filter((i) => !folders.includes(i.id) && upNext.planning.has(`${project.id}/${i.id}`) && isWanted(i.id));
  const loaded = [
    ...folders.filter(isWanted).map((fid) => loadFeature(project.path, project.id, fid)),
    ...unmade.map((i) => ({ value: unmadeFacts(i.id, i.title), warnings: [] })),
  ];
  const placed = await Promise.all(
    loaded.flatMap((r) => {
      if (r.value === null) return [];
      const fid = r.value.fid;
      const { starting, stopped, freed, controls, planning, unapproved } = upNext;
      const { workerRuns: runs, live, prove } = options;
      const context = {
        project: project.id, dir: project.path, now, refs, runs, starting, stopped, freed, controls, planning, unapproved, live,
        ...(prove === undefined ? {} : { prove }),
      };
      return [place(r.value, { ...context, task: items.find((i) => i.id === fid) })];
    }),
  );
  const tracked = askFinished(project, withTracker(project, placed, items, upNext), items, {
    now, upNext, workerRuns: options.workerRuns,
  });
  const loadWarnings = loaded.flatMap((r) => r.warnings);
  // A plan.md that cannot be read may be named by both.
  const placedWarnings = placed.flatMap((p) => p.warnings ?? []).filter((w) => !loadWarnings.includes(w));
  const trackerWarnings = tracker.warnings.map((w) => `${project.id}: ${w}`);
  return { value: tracked, warnings: [...loadWarnings, ...placedWarnings, ...trackerWarnings, ...historyWarnings(project.path, project.id), ...stepWarnings(project.path, project.id)] };
}

function columnsOf(placed: readonly Placed[]): Record<Column, BoardCard[]> {
  const of = (column: Column): BoardCard[] => placed.filter((p) => p.column === column).map((p) => p.card);
  return {
    needsYou: of('needsYou'), upNext: of('upNext').sort(byPosition), running: of('running'), inPr: of('inPr'), merged: of('merged'),
    completed: of('completed'), parked: of('parked'),
  };
}

export async function buildBoard(projects: readonly Project[], options: BoardOptions): Promise<Board> {
  const { only, upNext } = options;
  const isShown = (project: Project): boolean => only === undefined || project.id === only;
  const built = [];
  // The other projects are read only to count the slots, which `upNext` knows already.
  for (const project of projects) {
    if (upNext === undefined || isShown(project)) built.push({ project, ...(await projectCards(project, options)) });
  }
  const shown = built.filter((b) => isShown(b.project));
  const placed = shown.flatMap((b) => b.value);
  const { completed, ...columns } = columnsOf(placed);
  return {
    projects: shown.map((b) => ({ id: b.project.id, path: b.project.path, ...summarize(b.value) })),
    all: summarize(placed),
    slots: upNext?.slots ?? { inUse: slotsInUse(built.flatMap((b) => b.value)), total: DEFAULT_SLOTS },
    columns,
    completed,
    counts: {
      needsYou: columns.needsYou.length,
      upNext: columns.upNext.length,
      running: columns.running.length,
      inPr: columns.inPr.length,
      merged: columns.merged.length,
      parked: columns.parked.length,
    },
    warnings: [...shown.flatMap((b) => b.warnings), ...(upNext?.warnings ?? [])],
  };
}
