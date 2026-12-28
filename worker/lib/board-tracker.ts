// What Up next adds to the cards: a waiting Feature's number and what holds it, a started one's note, and the local
// tracker's open Feature items with no Feature folder (once each, by id).
import { NOT_QUEUED, noted } from './board-classify.js';
import type { Placed } from './board-classify.js';
import { READY, WRITING_PLAN } from './board-line.js';
import { heldBy } from './blockers.js';
import type { BoardCard } from './board-types.js';
import type { CardControl } from './control-view.js';
import type { Project } from './projects.js';
import type { TrackerItem } from './readers/tracker-local.js';
import { runKey } from './runs-file.js';
import { queuedStatus } from './up-next-view.js';
import type { UpNextView } from './up-next-view.js';

const NEEDS_PLAN = 'Needs a plan';
// What a planning run's card says when there is nothing more exact to say (lib/board-classify.ts).
const PLAIN: ReadonlySet<string> = new Set([WRITING_PLAN, 'Planning', NOT_QUEUED]);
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

// A parked Feature is in no column and asks for nothing. The stories it counts are those of its bar, so those saved in git.
function parkedCard(placed: Placed, control: CardControl | undefined): Placed {
  const { stories } = placed.card;
  const done = stories.filter((story) => story.bar === 'done').length;
  const count = stories.length === 0 ? 'no plan yet' : `${done} of ${stories.length} stories done`;
  // One whose processes will not stop says that.
  const words = control !== undefined && control.control !== 'parked' ? control.status : `Parked by you · ${count}${control?.note ?? ''}`;
  const card = {
    ...saying(words), position: null, control: control?.control ?? null, need: null, lane: 'parked' as const, dot: 'hollow' as const,
    stale: false, lastMessage: null,
  };
  return { ...withCard(placed, card), column: 'parked' };
}

// A Feature in Up next is in that column, whatever its own files say, so that no number is missing there.
function queuedCard(project: Project, placed: Placed, items: readonly TrackerItem[], view: UpNextView, position: number | null): Placed {
  const { fid } = placed.card;
  const key = runKey(project.id, fid);
  // Only a parked entry has no number.
  if (position === null) return parkedCard(placed, view.controls.get(key));
  const said = { said: view.reasons.get(key), resumes: view.resumes.has(key), plan: view.planning.has(key) };
  const words = saying(withOpen(placed, queuedStatus(project, fid, items, said), view.queuedAt.get(key)));
  return { ...withCard(placed, { ...words, position, control: null, lane: 'upNext', dot: 'hollow', stale: false, lastMessage: null }), column: 'upNext' };
}

// A run of a Feature with an open PR that is parked, or waits to be resumed, as one that CI owes a suite: its card says
// so after the PR.
function queuedPr(project: Project, placed: Placed, items: readonly TrackerItem[], view: UpNextView): Placed {
  const key = runKey(project.id, placed.card.fid);
  const parked = view.queued.get(key) === null ? view.controls.get(key) : undefined;
  if (parked === undefined && !view.resumes.has(key)) return placed;
  const said = { said: view.reasons.get(key), resumes: true, plan: false };
  const words = parked?.status ?? queuedStatus(project, placed.card.fid, items, said);
  const { status, line } = placed.card;
  return withCard(placed, { status: `${status} · ${words}`, line: `${line} · ${words}`, control: parked?.control ?? null });
}

function waitingCard(project: Project, placed: Placed, items: readonly TrackerItem[], view: UpNextView): Placed {
  const { fid, status } = placed.card;
  const key = runKey(project.id, fid);
  // A build whose program is on is in Running (lib/board-place.ts): here it is a planning run. That it is pausing, or why
  // it is quiet, says more than that it writes its plan.
  if (view.starting.has(key)) {
    if (!PLAIN.has(status)) return placed;
    const note = view.notes.get(key);
    return withCard(placed, saying(note === undefined ? WRITING_PLAN : `${WRITING_PLAN} · ${note}`));
  }
  // An approved Feature that nobody put in Up next says what it waits for too. A paused run stays "Paused": planning
  // waits for no blocker, and a paused build is in Running.
  const held = placed.card.control !== null ? null : heldBy(project, fid, items);
  return held === null ? placed : withCard(placed, saying(held.why));
}

function reworded(project: Project, placed: Placed, items: readonly TrackerItem[], view: UpNextView): Placed {
  const key = runKey(project.id, placed.card.fid);
  const position = view.queued.get(key);
  const { lane } = placed.card;
  // Its place in the list beats a branch and folder; merged work and an open PR beat its place.
  if (position !== undefined && (lane === 'upNext' || lane === 'running')) return queuedCard(project, placed, items, view, position);
  if (position !== undefined && lane === 'inPr') return queuedPr(project, placed, items, view);
  if (placed.column === 'upNext') return waitingCard(project, placed, items, view);
  const note = placed.column === 'running' && placed.card.control === null && view.starting.has(key) ? view.notes.get(key) : undefined;
  return note === undefined ? placed : withCard(placed, { status: `${placed.card.status} · ${note}`, line: `${placed.card.line} · ${note}` });
}

// The Feature a card of Up next waits on, also when its words say something else, as at its plan gate.
function withWaitsOn(project: Project, placed: Placed, items: readonly TrackerItem[]): Placed {
  const held = placed.card.lane === 'upNext' ? heldBy(project, placed.card.fid, items) : null;
  return held === null ? placed : withCard(placed, { waitsOn: held.on });
}

// What is said of the programs a run may have left on.
function leftOnNote(leftOn: readonly string[]): string {
  const more = leftOn.length > NAMED ? ` and ${leftOn.length - NAMED} more` : '';
  return leftOn.length === 1
    ? `This program may still be running: ${leftOn[0]}. It could not be proven to be part of this run, so it was left on.`
    : `These programs may still be running: ${leftOn.slice(0, NAMED).join(', ')}${more}. They could not be proven to be part of this run, so they were left on.`;
}

// The last run may have left programs on: said in every column, under the title and on the card that needs you, until
// the Feature is started again or a starting worker finds them gone.
function withLeftOn(project: Project, placed: Placed, view: UpNextView): Placed {
  const leftOn = view.leftOn.get(runKey(project.id, placed.card.fid));
  if (leftOn === undefined) return placed;
  const note = leftOnNote(leftOn);
  const { status, line, need } = placed.card;
  const body = need === null ? {} : { need: { ...need, body: noted(need.body, note) } };
  return { ...withCard(placed, { status: noted(status, note), line: noted(line, note), ...body }), leftOn: note };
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
    started: [],
  };
  return { column: 'upNext', card };
}

// Said around the line, whatever the line says: how much of the Feature is merged, and a PR closed without a merge.
function withAround(placed: Placed): Placed {
  const { before, after } = placed;
  if (before === undefined && after === undefined) return placed;
  return withCard(placed, { line: [before, placed.card.line, after].filter((words) => words !== undefined).join(' · ') });
}

// `placed` are the cards of the project's Feature folders; the result is those cards plus the tracker's.
export function withTracker(project: Project, placed: readonly Placed[], items: readonly TrackerItem[], view: UpNextView): readonly Placed[] {
  const folderFids = new Set(placed.map((p) => p.card.fid));
  const fromTracker = items
    .filter((i) => i.type === 'Feature' && i.state !== 'closed' && !folderFids.has(i.id))
    .map((item) => fromItem(project, item, items));
  return [...placed.map((p) => reworded(project, p, items, view)), ...fromTracker]
    .map(withAround)
    .map((p) => withWaitsOn(project, p, items))
    .map((p) => withLeftOn(project, p, view));
}
