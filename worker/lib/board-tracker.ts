// The local tracker's part of the board: open Feature items with no Feature folder become Up next cards (once each, by id),
// and a card in Up next, from a folder or the tracker, waits while an item it is blocked_by is not merged.
import type { Placed } from './board-classify.js';
import { READY, startsAfter } from './board-line.js';
import type { Read } from './board-files.js';
import type { BoardCard, WaitsOn } from './board-types.js';
import type { Project } from './projects.js';
import { readTrackerItemsChecked } from './readers/tracker-local.js';
import type { TrackerItem } from './readers/tracker-local.js';

// The first blocker that is not merged, or null. A blocker with a Feature folder is merged when its card is;
// one without a folder is merged when its tracker item is closed; one that is nowhere does not block.
function waitingOn(project: Project, item: TrackerItem, items: readonly TrackerItem[], placed: readonly Placed[]): WaitsOn | null {
  for (const id of item.blockedBy) {
    const folder = placed.find((p) => p.card.fid === id);
    if (folder !== undefined) {
      if (folder.column !== 'merged' && folder.column !== 'completed') return { project: project.id, fid: id, title: folder.card.title };
      continue;
    }
    const blocker = items.find((i) => i.id === id);
    if (blocker !== undefined && blocker.state !== 'closed') return { project: project.id, fid: id, title: blocker.title };
  }
  return null;
}

// A waiting card says what it waits for in place of its own words; one at the plan gate keeps them.
function held(placed: Placed, waits: WaitsOn): Placed {
  const words = startsAfter(waits.title);
  const reworded = placed.column === 'upNext' ? { status: words, line: words } : {};
  return { ...placed, card: { ...placed.card, ...reworded, waitsOn: waits } };
}

function fromItem(project: Project, item: TrackerItem): Placed {
  const card: BoardCard = {
    project: project.id,
    fid: item.id,
    title: item.title,
    status: READY,
    dot: 'hollow',
    stories: [],
    // A tracker item has no run yet, so nothing was started in a terminal.
    readOnly: false,
    readOnlyReason: null,
    stale: false,
    line: READY,
    lane: 'upNext',
    waitsOn: null,
    need: null,
  };
  return { column: 'upNext', card };
}

// `placed` are the cards of the project's Feature folders; the result is those cards (waiting ones re-worded) plus the tracker's.
export function withTracker(project: Project, placed: readonly Placed[]): Read<readonly Placed[]> {
  const read = readTrackerItemsChecked(project.path);
  const items = read.value;
  const reworded = placed.map((p): Placed => {
    const item = items.find((i) => i.id === p.card.fid);
    const waits = p.card.lane === 'upNext' && item !== undefined ? waitingOn(project, item, items, placed) : null;
    return waits === null ? p : held(p, waits);
  });
  const folderFids = new Set(placed.map((p) => p.card.fid));
  const fromTracker = items
    .filter((i) => i.type === 'Feature' && i.state !== 'closed' && !folderFids.has(i.id))
    .map((item) => {
      const card = fromItem(project, item);
      const waits = waitingOn(project, item, items, placed);
      return waits === null ? card : held(card, waits);
    });
  return { value: [...reworded, ...fromTracker], warnings: read.warnings.map((w) => `${project.id}: ${w}`) };
}
