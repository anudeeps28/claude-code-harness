// What every question to the code platform shares: how long an answer is kept, a few at once, those that wait are
// dropped at a stop, and the word that a new answer came.
export const KEPT_MS = 5 * 60 * 1000;
const AT_ONCE = 4;

let keptMs = KEPT_MS;

// Only a test shortens it.
export function keepAnswersFor(ms: number): void {
  keptMs = ms;
}

export const keptFor = (): number => keptMs;

let listeners: ReadonlySet<(project: string) => void> = new Set();

// Called with the project id when a lookup gives an answer that was not known before.
export function onLookupAnswer(listener: (project: string) => void): () => void {
  listeners = new Set([...listeners, listener]);
  return () => {
    listeners = new Set([...listeners].filter((other) => other !== listener));
  };
}

export function announce(project: string): void {
  for (const listener of listeners) listener(project);
}

interface Waiter {
  // Names the lookup, for `hurry`.
  readonly key: string;
  // Something waits for its answer.
  readonly urgent: boolean;
  // Told whether to run: false when it is dropped.
  readonly tell: (run: boolean) => void;
}

let lookingUp = 0;
// The urgent ones first; each part in the order they came.
let waiting: readonly Waiter[] = [];

// The lookup `key`, if it still waits, goes before those that nothing waits for: a start must not wait for the board's.
export function hurry(key: string): void {
  const found = waiting.find((w) => w.key === key && !w.urgent);
  if (found === undefined) return;
  const others = waiting.filter((w) => w !== found);
  waiting = [...others.filter((w) => w.urgent), { ...found, urgent: true }, ...others.filter((w) => !w.urgent)];
}

// Runs `work` when it is its turn; `dropped` is the answer of one that never began.
export async function inTurn<T>(key: string, work: () => Promise<T>, dropped: T): Promise<T> {
  if (lookingUp < AT_ONCE) lookingUp += 1;
  else if (!(await new Promise<boolean>((tell) => (waiting = [...waiting, { key, urgent: false, tell }])))) return dropped;
  try {
    return await work();
  } finally {
    // The turn goes to the next one that waits.
    const [next, ...rest] = waiting;
    waiting = rest;
    if (next === undefined) lookingUp -= 1;
    else next.tell(true);
  }
}

// For a stop of the worker: a lookup that has not begun never does.
export function dropWaitingLookups(): void {
  const dropped = waiting;
  waiting = [];
  for (const { tell } of dropped) {
    tell(false);
  }
}
