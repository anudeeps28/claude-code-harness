// `event: need`: what each connection of the stream has been told of, and what on a board is new for it.
import type { Writable } from 'node:stream';
import { ASK_PENDING, NEED_HELD, NEED_ITEMS, NEEDS_READ } from './board-types.js';
import type { Board, BoardCard } from './board-types.js';
import { cardKey, frame, locate } from './events-owed.js';
import { leadOf, plainLine } from './need-ids.js';

// A stuck id with no time: the story's log line was not written yet when it was read.
const UNTIMED = /\/stuck:[^:]+:$/;
const STUCK = /^(.*\/stuck:[^:]+:)/;

const untimedOf = (id: string): string | undefined => STUCK.exec(id)?.[1];

// The same stuck story read before and after its log line is one need.
function isTold(told: ReadonlySet<string>, id: string): boolean {
  if (told.has(id)) return true;
  const untimed = untimedOf(id);
  if (untimed === undefined) return false;
  return id === untimed ? [...told].some((known) => known.startsWith(untimed)) : told.has(untimed);
}

// What is told after these ids were seen. An untimed id gives way to the timed one, so that a story that gets
// stuck again is new.
function withSeen(told: ReadonlySet<string>, ids: readonly string[]): ReadonlySet<string> {
  const timed = new Set(ids.filter((id) => !UNTIMED.test(id)).map(untimedOf));
  return new Set([...[...told].filter((id) => !timed.has(id)), ...ids]);
}

// One announcement for one card, or none; the sentence is that of the card's own kind when that is new.
function announcement(card: BoardCard, told: ReadonlySet<string>): string | null {
  const need = card.need;
  if (need === null) return null;
  const fresh = (need[NEED_ITEMS] ?? []).filter((item) => !isTold(told, item.id));
  const first = fresh.find((item) => item.kind === need.kind) ?? fresh[0];
  if (first === undefined) return null;
  return frame('need', {
    project: card.project, fid: card.fid, title: plainLine(card.title), kind: first.kind, text: first.text,
    ids: fresh.map((item) => item.id),
  });
}

// An id is forgotten once its Feature's card is there, was read whole and no longer lists it, so that a question
// asked again under its id is new. A stuck id with its time never comes again, and is kept; so is a question's id while
// the card cannot say yet whether it asks.
function withoutClosed(told: ReadonlySet<string>, cards: readonly BoardCard[]): ReadonlySet<string> {
  const read = cards.filter((card) => card[NEEDS_READ] === true)
    .map((card) => ({ lead: leadOf(card.project, card.fid), ids: card.need?.ids ?? [], pending: card[ASK_PENDING] === true }));
  const isClosed = (id: string): boolean => {
    if (untimedOf(id) !== undefined && !UNTIMED.test(id)) return false;
    const own = read.find((card) => id.startsWith(card.lead));
    if (own === undefined || (own.pending && id.startsWith(`${own.lead}finished:`))) return false;
    const untimed = untimedOf(id);
    return !own.ids.some((listed) => listed === id || (untimed !== undefined && listed.startsWith(untimed)));
  };
  return new Set([...told].filter((id) => !isClosed(id)));
}

const idsOf = (cards: readonly BoardCard[]): readonly string[] => cards.flatMap((card) => card.need?.ids ?? []);

export function createNeedTracker() {
  const clients = new WeakMap<Writable, ReadonlySet<string>>();

  // The frames a client is owed for this board; a card in `waiting` has its own flush to come.
  const news = (client: Writable, board: Board, waiting: ReadonlySet<string>): readonly string[] => {
    const before = clients.get(client);
    if (before === undefined) return [];
    const ready = locate(board).map((entry) => entry.card).filter((card) => !waiting.has(cardKey(card)));
    const told = withoutClosed(before, ready);
    // A held need is neither announced nor taken as told.
    const cards = ready.filter((card) => card.need !== null && card[NEED_HELD] !== true);
    const frames = cards.flatMap((card) => announcement(card, told) ?? []);
    clients.set(client, withSeen(told, idsOf(cards)));
    return frames;
  };

  return {
    news,
    // Without `known` what is on the board is taken as told; with it, what it leaves out is owed at once.
    join(client: Writable, board: Board, known: readonly string[] | null): readonly string[] {
      clients.set(client, new Set(known ?? idsOf(locate(board).map((entry) => entry.card))));
      return news(client, board, new Set());
    },
  };
}
