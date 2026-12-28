// Up next: what waits, and the start of the first entry that may start. One start at a time. It looks again when a run
// ends (which also ends every hold), when a project's tasks/ changes, when the queue or a merge answer changes, after a
// refusal and every 5 minutes.
import { loadFeature } from './board-files.js';
import { unstartable, waitingFor, waitingNow } from './blockers.js';
import { checkClean, CostlyRefusal, updateBase } from './git-update.js';
import { HttpError } from './http-json.js';
import { KEPT_MS, onLookupAnswer } from './platform-lookup.js';
import { isAllIn, isMerged, peekProof, proveFeature } from './proof.js';
import type { Proof } from './proof.js';
import { readProjects } from './projects.js';
import type { Project } from './projects.js';
import { addToQueue, checkAddable, dropFromQueue, readQueue, removeFromQueue, reorderQueue } from './queue.js';
import type { QueueEntry, QueueKey } from './queue.js';
import { readTrackerItems } from './readers/tracker-local.js';
import { refusedByFiles } from './run-checks.js';
import { entryOf, readRuns, readSavedRuns, runKey } from './runs-file.js';
import type { Runs } from './runs.js';
import { readRunSettings } from './settings.js';
import { featureOver, gateReached, hasRoom, proveEnded, saveFreed } from './slots.js';
import { exists } from './spawn.js';
import { queueView, upNextView } from './up-next-view.js';
import type { QueueItem, Said, UpNextView } from './up-next-view.js';

// Just longer than a merge answer is kept, so that each tick asks again.
const TICK_MS = KEPT_MS + 5000;
const COALESCE_MS = 500;
// How long a refused start is held back, so that constant writes under tasks/ do not repeat it. A list change ends it.
const HOLD_MS = 5000;
// The same after a fetch or an unexpected failure.
const LONG_HOLD_MS = 60 * 1000;
// Each further refusal of an entry doubles its hold: up to LONG_HOLD_MS after one that cost nothing, as the person may
// have put it right with no change the watcher sees, and up to this after the others.
const MAX_HOLD_MS = KEPT_MS;
const STOP_WAIT_MS = 3000;
// How long another worker on the home leaves a new entry to the one that added it.
const ADDER_FIRST_MS = 5000;

export interface SchedulerOptions {
  readonly home: string;
  readonly runs: Runs;
  // A Feature's card may have changed.
  readonly changed: (project: string, fid: string) => void;
  // How often it looks again by itself; only a test sets it.
  readonly tickMs?: number;
}

// A change to make before the entry is written; it gives back how to undo it, for an entry that was not.
type Before = () => Promise<() => Promise<void>>;

export interface Scheduler {
  // Puts an approved Feature, or a planning request, last in Up next and returns its number. `before` runs once
  // nothing refuses the start, just before the entry is written.
  add(project: Project, fid: string, kind?: 'plan', before?: Before, approval?: boolean): Promise<number>;
  reorder(items: readonly QueueKey[]): void;
  drop(project: string): void;
  list(): readonly QueueItem[];
  view(): UpNextView;
  // Something changed on disk or a run started or ended.
  wake(): void;
  // A run ended, so a slot may be free: an entry on hold is tried again before a later one takes it.
  runEnded(): void;
  start(): void;
  stop(): Promise<void>;
}

interface Hold {
  readonly ms: number;
  readonly until: number;
  // Only until its files allow the start.
  readonly byFiles?: boolean;
  // Why the start failed; null when that was its files, as those are read again at every look.
  readonly failure: string | null;
}

interface State extends Said {
  // Entry key -> how long its failed start is held back, and until when.
  holds: ReadonlyMap<string, Hold>;
  // Counts the new orders the person gave.
  order: number;
  started: boolean;
  closed: boolean;
  again: boolean;
  pass: Promise<void> | null;
  debounce: NodeJS.Timeout | undefined;
}

// The entry may no longer be started as it was decided: that start is given up, without a word of its own on the card.
class Overtaken extends Error {}

// Given up because an earlier entry may be started now: the next pass starts from the front.
class EarlierFreed extends Overtaken {}

// What a pass knows of the entries it has looked at so far.
interface Pass {
  // The new orders there had been when it began.
  readonly order: number;
  // One of them was turned away for want of a slot.
  readonly turnedAway: boolean;
  // Those that waited for a blocker or were refused by their files.
  readonly held: readonly { readonly project: Project; readonly entry: QueueEntry }[];
}

const without = <T>(map: ReadonlyMap<string, T>, key: string): ReadonlyMap<string, T> =>
  new Map([...map].filter(([other]) => other !== key));

// Keeps what a waiting card says, and tells when that changed.
function say(options: SchedulerOptions, state: State, entry: QueueKey, reason: string | null): void {
  const key = runKey(entry.project, entry.fid);
  if ((state.reasons.get(key) ?? null) === reason) return;
  state.reasons = reason === null ? without(state.reasons, key) : new Map([...state.reasons, [key, reason]]);
  options.changed(entry.project, entry.fid);
}

function leave(options: SchedulerOptions, state: State, entry: QueueEntry): void {
  removeFromQueue(options.home, entry);
  state.holds = without(state.holds, runKey(entry.project, entry.fid));
  say(options, state, entry, null);
  options.changed(entry.project, entry.fid);
}

// Whether nothing the Feature waits for holds it any more, by its files and what is proven: it never waits for a lookup.
function isReleased(project: Project, fid: string): boolean {
  const items = readTrackerItems(project.path);
  return unstartable(fid, items) === null && waitingNow(project, fid, items) === null;
}

// Whether an entry the pass left behind may be started now, as its blocker was finished or its plan approved meanwhile: it
// goes first. The next pass asks every lookup about it, so it is left behind again only with a proof that this reads too: a
// pass is repeated only after a change or a first proof.
const earlierFreed = (home: string, pass: Pass): boolean =>
  pass.held.some(({ project, entry: { fid, kind } }) =>
    refusedByFiles(home, project, fid, kind) === null && (kind === 'plan' || isReleased(project, fid)));

// Whether the entry may still be started as the pass that began with `order` decided. Read from the files, as another
// worker on the home may have changed them, and at once, so that nothing changes between the answer and the start.
function stillWanted(home: string, state: State, project: Project, entry: QueueEntry, order: number): boolean {
  if (state.order !== order) return false;
  if (!readProjects(home).some((p) => p.id === project.id && p.path === project.path)) return false;
  const same = (e: QueueEntry): boolean => e.project === entry.project && e.fid === entry.fid && e.id === entry.id;
  if (!readQueue(home).items.some((e) => same(e) && e.parked !== true)) return false;
  // A planning request needs only a free slot.
  if (entry.kind === 'plan') return true;
  return isReleased(project, entry.fid);
}

async function startEntry(options: SchedulerOptions, state: State, project: Project, entry: QueueEntry, pass: Pass): Promise<void> {
  const { home, runs } = options;
  const key = runKey(project.id, entry.fid);
  const base = loadFeature(project.path, project.id, entry.fid).value?.state.header['base'] || 'main';
  const still = (): void => {
    if (!stillWanted(home, state, project, entry, pass.order)) throw new Overtaken();
    if (earlierFreed(home, pass)) throw new EarlierFreed();
  };
  const plan = entry.kind === 'plan';
  // Main is brought up to date for a build only.
  const prepare = async (): Promise<void> => {
    if (plan) return still();
    const { note } = await updateBase(project, base, still);
    state.notes = note === undefined ? without(state.notes, key) : new Map([...state.notes, [key, note]]);
    // Once more, whether or not there was anything to fetch: the program starts in the folder as it is now.
    await checkClean(project, base);
    still();
  };
  await runs.start(project, entry.fid, {
    ...(entry.id === undefined ? {} : { queued: entry.id }),
    kind: entry.kind,
    room: (saved) => hasRoom(readProjects(home), saved, key, readRunSettings(home).slots),
    ...(plan ? {} : { precheck: () => checkClean(project, base) }),
    prepare,
  });
  leave(options, state, entry);
}

// Holds the entry back, each time twice as long.
function holdBack(options: SchedulerOptions, state: State, key: string, { first, most, byFiles = false, failure = null }: { first: number; most: number; byFiles?: boolean; failure?: string | null }): void {
  const ms = Math.min(most, Math.max(first, (state.holds.get(key)?.ms ?? 0) * 2));
  state.holds = new Map([...state.holds, [key, { ms, until: Date.now() + ms, byFiles, failure }]]);
  // What was refused may be put right without any change the watcher sees.
  setTimeout(() => wake(options, state), ms).unref();
}

const isHeldBack = (state: State, key: string): boolean => (state.holds.get(key)?.until ?? 0) > Date.now();

// Says what the files refuse the entry for, and looks again as after a refused start; once they allow it, nothing is left
// to wait for.
function sayRefused(options: SchedulerOptions, state: State, entry: QueueEntry, refused: string | null): void {
  const key = runKey(entry.project, entry.fid);
  if (refused === null) {
    if (state.holds.get(key)?.byFiles === true) state.holds = without(state.holds, key);
    return;
  }
  if (!isHeldBack(state, key)) holdBack(options, state, key, { first: HOLD_MS, most: LONG_HOLD_MS, byFiles: true });
  say(options, state, entry, refused);
}

function failed(options: SchedulerOptions, state: State, project: Project, entry: QueueEntry, error: unknown): void {
  if (error instanceof Overtaken) return;
  const refused = error instanceof HttpError;
  if (!refused) console.error(`up next: ${entry.project}/${entry.fid} could not be started: ${(error as Error).message}`);
  const costly = !refused || error instanceof CostlyRefusal;
  const [first, most] = costly ? [LONG_HOLD_MS, MAX_HOLD_MS] : [HOLD_MS, LONG_HOLD_MS];
  const why = refused ? error.message : `Could not start: ${(error as Error).message}`;
  const byItsFiles = refused && refusedByFiles(options.home, project, entry.fid, entry.kind) === why;
  holdBack(options, state, runKey(entry.project, entry.fid), { first, most, failure: byItsFiles ? null : why });
  say(options, state, entry, why);
}

// How much longer the entry is left to the worker that added it: nothing when that is this one, or it has gone.
function leftToAdder({ by, at = 0 }: QueueEntry): number {
  if (by === undefined || by === process.pid || !Number.isInteger(by) || by <= 1 || !exists(by)) return 0;
  return Math.max(0, at + ADDER_FIRST_MS - Date.now());
}

// What git and the code platform prove about the Feature, after every lookup; null while it has no saved state.
async function proofOf(project: Project, fid: string): Promise<Proof | null> {
  const facts = loadFeature(project.path, project.id, fid).value;
  return facts?.hasState === true ? proveFeature(project, facts) : null;
}

// Whether a build that waits was merged, or got an open PR, since it was added. One added when it had shipped already
// was asked for all the same, unless an approval added it: that one leaves when there is nothing to build, all its work
// being on the base branch.
async function shippedSince(project: Project, entry: QueueEntry): Promise<boolean> {
  if (entry.kind === 'plan' || entry.resume === true || (entry.over === true && entry.approval !== true)) return false;
  const proof = await proofOf(project, entry.fid);
  if (proof === null) return false;
  return entry.over === true ? isAllIn(proof) : isMerged(proof) || proof.openPr !== null;
}

// What a pass learns from one entry: 'full' when it waits for a slot only, 'held' when it waits for a blocker or its
// files refuse it, 'freed' when what an earlier entry waited for has come since, so that the pass is over.
type Considered = 'full' | 'held' | 'freed' | void;

async function consider(
  options: SchedulerOptions, state: State, project: Project, entry: QueueEntry, pass: Pass,
): Promise<Considered> {
  const { home } = options;
  const key = runKey(project.id, entry.fid);
  const saved = readSavedRuns(home);
  // Started already: a worker stopped between saving the run and taking the entry out.
  const startedAlready = entry.id !== undefined && saved.runs.some((r) => r.queued === entry.id && runKey(r.project, r.fid) === key);
  // Or finished since it was added, or with its PR open since: built in a terminal.
  // For a planning request: its gate was shown, or its plan approved, since.
  const builtSince = entry.over !== true && (featureOver(project, entry.fid, entryOf(saved.runs, entry)?.startedBy) || (entry.kind === 'plan' && gateReached(project, entry.fid)));
  if (startedAlready || builtSince) return leave(options, state, entry);
  if (await shippedSince(project, entry)) return leave(options, state, entry);
  const left = leftToAdder(entry);
  if (left > 0) {
    // Looks again then, in case that worker is gone.
    setTimeout(() => wake(options, state), left).unref();
    return;
  }
  const items = readTrackerItems(project.path);
  const held = entry.kind === 'plan' ? null : (unstartable(entry.fid, items) ?? (await waitingFor(project, entry.fid, items)));
  // A Feature merged since its run ended holds no slot.
  await proveEnded(home, readProjects(home), saved.runs);
  // Said whether or not a slot is free: it would not start in one.
  const refused = refusedByFiles(home, project, entry.fid, entry.kind);
  sayRefused(options, state, entry, refused);
  if (refused !== null) return 'held';
  const total = readRunSettings(home).slots;
  // The board works out what holds a Feature by itself, so only a failed start is kept here.
  const projects = readProjects(home);
  if (held !== null || !hasRoom(projects, saved, key, total)) {
    say(options, state, entry, null);
    return held === null ? 'full' : 'held';
  }
  // The files allow it, so what they refused before is no longer said: only why its last start failed.
  say(options, state, entry, state.holds.get(key)?.failure ?? null);
  if (isHeldBack(state, key) || state.closed) return;
  // A new order given while the lookup was out: the next pass decides.
  if (state.order !== pass.order) return;
  // With no slot to give, only an entry that holds one already has room. Any other would take the earlier entry's.
  if (pass.turnedAway && !hasRoom(projects, saved, key, 0)) return 'freed';
  if (earlierFreed(home, pass)) return 'freed';
  await startEntry(options, state, project, entry, pass);
}

// For a parked build an open PR is not the end of it: only one that is over, or merged, leaves.
async function parkedIsOver(home: string, project: Project, fid: string): Promise<boolean> {
  const proof = await proofOf(project, fid);
  if (proof !== null && isMerged(proof)) return true;
  return featureOver(project, fid, entryOf(readRuns(home), { project: project.id, fid })?.startedBy);
}

async function passOnce(options: SchedulerOptions, state: State): Promise<void> {
  saveFreed(options.home);
  const { items, problem } = readQueue(options.home);
  if (problem !== undefined) return console.warn(`up next: ${problem}`);
  let pass: Pass = { order: state.order, turnedAway: false, held: [] };
  for (const entry of items) {
    // A new order makes this pass stale; the change has asked for the next one.
    if (state.closed || state.order !== pass.order) return;
    const project = readProjects(options.home).find((p) => p.id === entry.project);
    // An entry may have left, or been parked, while the one before it was started.
    const current = readQueue(options.home).items.find((e) => e.project === entry.project && e.fid === entry.fid);
    if (project === undefined || current === undefined) continue;
    try {
      // Parking is only for unfinished builds, so one that is over now was built in a terminal and leaves the list.
      if (current.parked === true) {
        if (await parkedIsOver(options.home, project, current.fid)) leave(options, state, current);
        continue;
      }
      const found = await consider(options, state, project, current, pass);
      // The next pass starts from the front.
      if (found === 'freed') {
        state.again = true;
        return;
      }
      if (found === 'full') pass = { ...pass, turnedAway: true };
      if (found === 'held') pass = { ...pass, held: [...pass.held, { project, entry: current }] };
    } catch (error) {
      if (error instanceof EarlierFreed) {
        state.again = true;
        return;
      }
      failed(options, state, project, current, error);
    }
  }
}

// Passes run one after another; a call during a pass asks for one more.
function run(options: SchedulerOptions, state: State): void {
  if (!state.started || state.closed) return;
  if (state.pass !== null) {
    state.again = true;
    return;
  }
  state.pass = passOnce(options, state)
    .catch((error: unknown) => console.error(`up next: ${(error as Error).message}`))
    .finally(() => {
      state.pass = null;
      if (!state.again) return;
      state.again = false;
      run(options, state);
    });
}

// Changes that come close together are one pass. The wait is not restarted, so constant writes cannot put it off.
function wake(options: SchedulerOptions, state: State): void {
  if (state.debounce !== undefined) return;
  state.debounce = setTimeout(() => {
    state.debounce = undefined;
    run(options, state);
  }, COALESCE_MS);
  state.debounce.unref();
}

// A change the person made to the queue: failed starts are tried again.
function queueChanged(options: SchedulerOptions, state: State, items: readonly QueueKey[]): void {
  state.holds = new Map();
  for (const entry of items) options.changed(entry.project, entry.fid);
  wake(options, state);
}

interface Added {
  readonly project: Project;
  readonly fid: string;
  readonly kind?: 'plan' | undefined;
  readonly before?: Before | undefined;
  readonly approval?: boolean | undefined;
}

// The same as far as it is known now: what the person could see when they added it.
async function shownShipped(project: Project, fid: string): Promise<boolean> {
  const facts = loadFeature(project.path, project.id, fid).value;
  if (facts?.hasState !== true) return false;
  const proof = await peekProof(project, facts);
  return isMerged(proof) || proof.openPr !== null;
}

async function add(options: SchedulerOptions, state: State, { project, fid, kind, before, approval }: Added): Promise<number> {
  await options.runs.check(project, fid, kind);
  const over = (await shownShipped(project, fid)) || featureOver(project, fid);
  const added = { project: project.id, fid, kind, over, ...(approval === true ? { approval } : {}) };
  checkAddable(options.home, added);
  const undo = await before?.();
  let position: number;
  try {
    position = addToQueue(options.home, added, () => (options.runs.active(project.id, fid) ? `a run is already on: ${fid} is running` : null));
  } catch (error) {
    await undo?.().catch((failure: unknown) => console.error(`up next: ${project.id}/${fid}: ${(failure as Error).message}`));
    throw error;
  }
  state.reasons = without(state.reasons, runKey(project.id, fid));
  queueChanged(options, state, [added]);
  return position;
}

async function stop(state: State): Promise<void> {
  state.closed = true;
  clearTimeout(state.debounce);
  if (state.pass === null) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([state.pass, new Promise((resolve) => (timer = setTimeout(resolve, STOP_WAIT_MS)))]);
  clearTimeout(timer);
}

const orderOf = (home: string): string => readQueue(home).items.map((e) => runKey(e.project, e.fid)).join(',');

export function createScheduler(options: SchedulerOptions): Scheduler {
  const state: State = {
    reasons: new Map(), notes: new Map(), holds: new Map(), order: 0, started: false, closed: false, again: false, pass: null, debounce: undefined,
  };
  const { home } = options;
  const tick = setInterval(() => run(options, state), options.tickMs ?? TICK_MS);
  tick.unref();
  const stopAnswers = onLookupAnswer(() => wake(options, state));
  return {
    add: (project, fid, kind, before, approval) => add(options, state, { project, fid, kind, before, approval }),
    reorder: (items) => {
      const before = orderOf(home);
      reorderQueue(home, items);
      // The same order sent again is no new one, so a pass that is on still counts.
      if (orderOf(home) !== before) state.order += 1;
      queueChanged(options, state, items);
    },
    drop: (project) => {
      dropFromQueue(home, project);
      wake(options, state);
    },
    list: () => queueView(home, state),
    view: () => upNextView(home, state),
    wake: () => wake(options, state),
    runEnded: () => {
      state.holds = new Map();
      wake(options, state);
    },
    start: () => {
      state.started = true;
      run(options, state);
    },
    stop: () => {
      clearInterval(tick);
      stopAnswers();
      return stop(state);
    },
  };
}
