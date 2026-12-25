// What Up next adds to the cards: a waiting Feature's number and what holds it, a started one's note, and the local
// tracker's open Feature items with no Feature folder (once each, by id).
import { NOT_QUEUED } from './board-classify.js';
import type { Placed } from './board-classify.js';
import { READY } from './board-line.js';
import { heldBy } from './blockers.js';
import type { BoardCard } from './board-types.js';
import type { Project } from './projects.js';
import type { TrackerItem } from './readers/tracker-local.js';
import { runKey } from './runs-file.js';
import { queuedStatus } from './up-next-view.js';
import type { UpNextView } from './up-next-view.js';

const NEEDS_PLAN = 'Needs a plan';
const STARTING = 'Starting';
// How many of the programs left on a card names.
const NAMED = 5;

const withCard = (placed: Placed, changes: Partial<BoardCard>): Placed => ({ ...placed, card: { ...placed.card, ...changes } });

// The status and the line under the title, both these words.
const saying = (words: string): Pick<BoardCard, 'status' | 'line'> => ({ status: words, line: words });

// What asks for the person on a waiting Feature that has been worked on since it was queued, as by a build in a
// terminal. What its files said already then is not shown.
function withOpen({ open }: Placed, waiting: string, queuedAt: number | undefined): string {
  if (open === undefined || queuedAt === undefined || open.since < queuedAt) return waiting;
  return waiting === READY ? open.status : `${open.status} · ${waiting}`;
}

// A Feature in Up next is in that column, whatever its own files say, so that no number is missing there.
function queuedCard(project: Project, placed: Placed, items: readonly TrackerItem[], view: UpNextView, position: number | null): Placed {
  const { fid } = placed.card;
  const key = runKey(project.id, fid);
  const parked = position === null ? view.controls.get(key) : undefined;
  const said = { said: view.reasons.get(key), resumes: view.resumes.has(key), plan: view.planning.has(key) };
  const waiting = parked?.status ?? queuedStatus(project, fid, items, said);
  const words = saying(withOpen(placed, waiting, view.queuedAt.get(key)));
  const control = parked?.control ?? null;
  // Only a parked entry has no number: the person put it aside, so it asks for nothing until it is resumed.
  const need = position === null ? null : placed.card.need;
  return { ...withCard(placed, { ...words, position, control, need, lane: 'upNext', dot: 'hollow', stale: false, lastMessage: null }), column: 'upNext' };
}

function waitingCard(project: Project, placed: Placed, items: readonly TrackerItem[], view: UpNextView): Placed {
  const { fid, status } = placed.card;
  const key = runKey(project.id, fid);
  if (view.starting.has(key)) {
    const note = view.notes.get(key);
    return withCard(placed, saying(note === undefined ? STARTING : `${STARTING} · ${note}`));
  }
  // An approved Feature that nobody put in Up next will not start, whatever it waits for.
  const held = status === NOT_QUEUED ? null : heldBy(project, fid, items);
  return held === null ? placed : withCard(placed, saying(held.why));
}

function reworded(project: Project, placed: Placed, items: readonly TrackerItem[], view: UpNextView): Placed {
  const key = runKey(project.id, placed.card.fid);
  const position = view.queued.get(key);
  if (position !== undefined) return queuedCard(project, placed, items, view, position);
  if (placed.column === 'upNext') return waitingCard(project, placed, items, view);
  const note = placed.column === 'running' && placed.card.control === null && view.starting.has(key) ? view.notes.get(key) : undefined;
  return note === undefined ? placed : withCard(placed, { status: `${placed.card.status} · ${note}`, line: `${placed.card.line} · ${note}` });
}

// The Feature a card of Up next waits on, also when its words say something else, as at its plan gate.
function withWaitsOn(project: Project, placed: Placed, items: readonly TrackerItem[]): Placed {
  const held = placed.card.lane === 'upNext' ? heldBy(project, placed.card.fid, items) : null;
  return held === null ? placed : withCard(placed, { waitsOn: held.on });
}

// The last run may have left programs on: said in every column, until the Feature is started again or a
// starting worker finds them gone.
function withLeftOn(project: Project, placed: Placed, view: UpNextView): Placed {
  const leftOn = view.leftOn.get(runKey(project.id, placed.card.fid));
  if (leftOn === undefined) return placed;
  const more = leftOn.length > NAMED ? ` and ${leftOn.length - NAMED} more` : '';
  const note = leftOn.length === 1
    ? `This program may still be running: ${leftOn[0]}. It could not be proven to be part of this run, so it was left on.`
    : `These programs may still be running: ${leftOn.slice(0, NAMED).join(', ')}${more}. They could not be proven to be part of this run, so they were left on.`;
  return withCard(placed, { status: `${placed.card.status} · ${note}` });
}

function fromItem(project: Project, item: TrackerItem, items: readonly TrackerItem[]): Placed {
  const card: BoardCard = {
    project: project.id,
    fid: item.id,
    title: item.title,
    ...saying(heldBy(project, item.id, items)?.why ?? NEEDS_PLAN),
    dot: 'hollow',
    stories: [],
    // A tracker item has no run yet, so nothing was started in a terminal.
    readOnly: false,
    readOnlyReason: null,
    stale: false,
    lane: 'upNext',
    waitsOn: null,
    need: null,
    position: null,
    control: null,
    lastMessage: null,
  };
  return { column: 'upNext', card };
}

// Said after the line, whatever the line says: how much of the Feature is merged.
const withAfter = (placed: Placed): Placed =>
  (placed.after === undefined ? placed : withCard(placed, { line: `${placed.card.line} · ${placed.after}` }));

// `placed` are the cards of the project's Feature folders; the result is those cards plus the tracker's.
export function withTracker(project: Project, placed: readonly Placed[], items: readonly TrackerItem[], view: UpNextView): readonly Placed[] {
  const folderFids = new Set(placed.map((p) => p.card.fid));
  const fromTracker = items
    .filter((i) => i.type === 'Feature' && i.state !== 'closed' && !folderFids.has(i.id))
    .map((item) => fromItem(project, item, items));
  return [...placed.map((p) => reworded(project, p, items, view)), ...fromTracker]
    .map(withAfter)
    .map((p) => withWaitsOn(project, p, items))
    .map((p) => withLeftOn(project, p, view));
}
