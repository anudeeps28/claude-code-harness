// The local tracker's part of the board: open Feature items with no Feature folder become Up next cards (once each, by id),
// and a card in Up next, from a folder or the tracker, waits while an item it is blocked_by is not merged.
import type { Placed } from './board-classify.js';
import type { Read } from './board-files.js';
import type { BoardCard } from './board-types.js';
import type { Project } from './projects.js';
import { readTrackerItemsChecked } from './readers/tracker-local.js';
import type { TrackerItem } from './readers/tracker-local.js';

const READY = 'Ready · starts at the next free slot';

// The title of the first blocker that is not merged, or null. A blocker with a Feature folder is merged when its card is;
// one without a folder is merged when its tracker item is closed; one that is nowhere does not block.
function waitingOn(item: TrackerItem, items: readonly TrackerItem[], placed: readonly Placed[]): string | null {
  for (const id of item.blockedBy) {
    const folder = placed.find((p) => p.card.fid === id);
    if (folder !== undefined) {
      if (folder.column !== 'merged' && folder.column !== 'completed') return folder.card.title;
      continue;
    }
    const blocker = items.find((i) => i.id === id);
    if (blocker !== undefined && blocker.state !== 'closed') return blocker.title;
  }
  return null;
}

function startsAfter(waits: string): string {
  return `Starts after ${waits} is merged`;
}

function fromItem(project: Project, item: TrackerItem, status: string): Placed {
  const card: BoardCard = {
    project: project.id,
    fid: item.id,
    title: item.title,
    status,
    dot: 'hollow',
    stories: [],
    // A tracker item has no run yet, so nothing was started in a terminal.
    readOnly: false,
    readOnlyReason: null,
    stale: false,
  };
  return { column: 'upNext', card };
}

// `placed` are the cards of the project's Feature folders; the result is those cards (waiting ones re-worded) plus the tracker's.
export function withTracker(project: Project, placed: readonly Placed[]): Read<readonly Placed[]> {
  const read = readTrackerItemsChecked(project.path);
  const items = read.value;
  const reworded = placed.map((p): Placed => {
    const item = items.find((i) => i.id === p.card.fid);
    const waits = p.column === 'upNext' && item !== undefined ? waitingOn(item, items, placed) : null;
    return waits === null ? p : { column: p.column, card: { ...p.card, status: startsAfter(waits) } };
  });
  const folderFids = new Set(placed.map((p) => p.card.fid));
  const fromTracker = items
    .filter((i) => i.type === 'Feature' && i.state !== 'closed' && !folderFids.has(i.id))
    .map((item) => {
      const waits = waitingOn(item, items, placed);
      return fromItem(project, item, waits === null ? READY : startsAfter(waits));
    });
  return { value: [...reworded, ...fromTracker], warnings: read.warnings.map((w) => `${project.id}: ${w}`) };
}
