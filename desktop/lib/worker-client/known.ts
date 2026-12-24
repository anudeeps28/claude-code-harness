// The needs this app has been told of. A stream sends their ids when it connects again, so that the worker
// announces only what came up in between.

// The most the worker takes; the oldest are left out first.
const MOST = 200;

export interface Known {
  // The ids to ask with; null before the worker has greeted, when the app knows of nothing yet.
  readonly asked: () => readonly string[] | null;
  // A board: the first of a connection that asked without ids says what was already there.
  readonly board: (data: unknown, takeAll: boolean) => void;
  // A `feature` event.
  readonly card: (data: unknown) => void;
  // A need event.
  readonly need: (data: unknown) => void;
}

const fields = (value: unknown): Readonly<Record<string, unknown>> =>
  (value !== null && typeof value === 'object' ? value as Record<string, unknown> : {});

const idsIn = (value: unknown): readonly string[] => {
  const ids = fields(value)['ids'];
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && /^[^,]+$/.test(id)) : [];
};

const onBoard = (data: unknown): readonly string[] => {
  const cards = fields(fields(data)['columns'])['needsYou'];
  return Array.isArray(cards) ? cards.flatMap((card) => idsIn(fields(card)['need'])) : [];
};

// A stuck story's id ends in the time it got stuck, which is empty before the story's log line is written.
const TIMED_STUCK = /^(.*\/stuck:[^:]+:).+$/;

// One held without its time gives way to the same one listed with it.
function retimed(held: readonly string[], listed: readonly string[]): readonly string[] {
  const timed = new Map(listed.flatMap((id) => {
    const untimed = TIMED_STUCK.exec(id)?.[1];
    return untimed === undefined ? [] : [[untimed, id] as const];
  }));
  return [...new Set(held.map((id) => timed.get(id) ?? id))];
}

export function createKnown(): Known {
  let ids: readonly string[] | null = null;
  // The newest last.
  const keep = (more: readonly string[]): void => {
    const added = new Set(more);
    ids = [...(ids ?? []).filter((id) => !added.has(id)), ...added].slice(-MOST);
  };
  const retime = (listed: readonly string[]): void => {
    if (ids !== null) ids = retimed(ids, listed);
  };
  return {
    asked: () => ids,
    // An id that is not taken is only made newer, so that what is still on the board is the last to be left out.
    // What is new on such a board is taken from its need event, which may not have arrived yet.
    board: (data, takeAll) => {
      const listed = onBoard(data);
      retime(listed);
      const held = new Set(ids ?? []);
      keep(takeAll ? listed : listed.filter((id) => held.has(id)));
    },
    card: (data) => retime(idsIn(fields(fields(data)['card'])['need'])),
    need: (data) => keep(idsIn(data)),
  };
}
