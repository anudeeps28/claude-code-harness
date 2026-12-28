// The cards of a Feature, one for each thing it can show (DESIGN.md section 2); lib/board-place.ts picks among them.
import type { FeatureFacts } from './board-files.js';
import { STARTING, WRITING_PLAN, ago, gateLine, prLine, questionLine, runningLine, span, stuckLine } from './board-line.js';
import { counted, needOf, waitingNeed } from './board-need.js';
import type { FileKind } from './board-need.js';
import { NEEDS_READ } from './board-types.js';
import type { Bar, BoardCard, BoardStory, Dot, Lane } from './board-types.js';
import type { CardControl } from './control-view.js';
import { atGate } from './readers/feature-state.js';
import { isAllIn, isClosed, prLinesOf } from './proof.js';
import type { peekProof, Proof, RefsOf } from './proof.js';
import { usableBase } from './readers/git-proof.js';
import { currentLog, lastRunEvent } from './readers/progress-log.js';
import type { TrackerItem } from './readers/tracker-local.js';
import type { LiveView } from './watchdog.js';

export type Column = 'needsYou' | 'upNext' | 'running' | 'inPr' | 'merged' | 'completed' | 'parked';
export interface Placed {
  readonly column: Column;
  readonly card: BoardCard;
  // What the line under the title begins and ends with, whatever else it says (lib/board-tracker.ts).
  readonly before?: string;
  readonly after?: string;
  // The step words of a build that is on, where its line begins with them (lib/finished.ts).
  readonly step?: string;
  // What is said of programs left running, for whoever words the card anew (lib/finished.ts).
  readonly leftOn?: string;
  // Board warnings about this card (a base git refuses is one).
  readonly warnings?: readonly string[];
  // What asks for the person, and the Feature's newest sign of life (ms).
  readonly open?: { readonly status: string; readonly since: number };
  // What the card was made from, for what depends on other cards (lib/finished.ts).
  readonly of?: About;
}

export interface About {
  // As the files say them.
  readonly facts: FeatureFacts;
  readonly proof: Proof;
  // Its build has started: it no longer waits for what blocks it.
  readonly begun: boolean;
}

const MINUTE = 60 * 1000;
export const STALE_AFTER = 30 * MINUTE;
const DAY = 24 * 60 * MINUTE;
const RUN_STATUSES: ReadonlySet<string> = new Set(['committed', 'running', 'stuck', 'skipped']);
const READ_ONLY_REASON = 'started in a terminal';
export const NOT_QUEUED = 'Approved · not in Up next';
const NO_PR = 'Finished, no PR';
const UNAPPROVED = 'Plan gate · approve it again: an approval made during the planning run does not count; check the answers first, as that run may have given them';
const HOLDS = 'holds a slot';
const STOPPED = 'Stopped before it finished';
const AGAIN = 'start it again';

function stamp(text: string): number | null {
  const t = Date.parse(text);
  return Number.isNaN(t) ? null : t;
}

// The newest sign of life, by the sources of `feature-state.js live`: the progress log's last line, every phase marker,
// the session's heartbeat and the claim.
export function lastActivity(facts: FeatureFacts): number | null {
  const times = [...facts.log.map((l) => l.ts), ...facts.markers.map((m) => m.updated)]
    .map(stamp)
    .filter((t): t is number => t !== null);
  const all = [...times, ...facts.signals];
  return all.length === 0 ? null : Math.max(...all);
}

function barOf(status: string, isAsked: boolean): Bar {
  if (isAsked) return 'question';
  if (status === 'committed' || status === 'skipped') return 'done';
  if (status === 'running') return 'inProgress';
  return status === 'stuck' ? 'stuck' : 'empty';
}

function storiesOf(facts: FeatureFacts, asked: boolean): readonly BoardStory[] {
  const target = facts.state.stories.find((s) => s.status === 'running') ?? facts.state.stories.find((s) => s.status !== 'committed');
  return facts.state.stories.map((s) => ({ sid: s.sid, title: s.title, bar: barOf(s.status, asked && s === target) }));
}

// Stories have run once one has left pending/held.
export function hasRun(facts: FeatureFacts): boolean {
  return facts.state.stories.some((s) => RUN_STATUSES.has(s.status));
}

// Whether something of the Feature has been worked on: a story has left pending by its files, or git has a save.
export const storyMoved = (facts: FeatureFacts, proof: Proof | null): boolean => hasRun(facts) || (proof?.saves?.size ?? 0) > 0;

// Whether work on it has begun: that, or its branch has a folder of its own. It only says whether the card is read-only,
// so no run of the worker's and no PR count here (those are `hasStarted` and `isPastWaiting` in lib/board-place.ts).
export const workBegun = (facts: FeatureFacts, proof: Proof | null): boolean =>
  proof?.started === true || storyMoved(facts, proof);

// Work was done on it, and not by a run of the worker's: it is read-only, on the board and in the detail alike.
export const startedInTerminal = (facts: FeatureFacts, worked: boolean, ownRun: boolean): boolean =>
  (worked || hasRun(facts)) && !ownRun;

interface CardOptions {
  readonly status: string;
  readonly dot: Dot;
  // The text under the title, when it is not the status.
  readonly line?: string;
  readonly lane: Lane;
  readonly need?: FileKind;
  // The card's open question is shown on a story bar.
  readonly asked?: boolean;
  readonly stale?: boolean;
}

export interface Context {
  readonly project: string;
  readonly dir: string;
  readonly now: number;
  // The project's branches, read once for all its cards.
  readonly refs?: RefsOf;
  // What proves a Feature's work; only a test that gives the answers by hand sets it.
  readonly prove?: typeof peekProof;
  // What the worker knows of its runs; each is left out where only the files count (lib/retention.ts).
  readonly runs?: ReadonlySet<string>;
  // `<project>/<fid>` of each Feature whose program is on.
  readonly starting?: ReadonlySet<string>;
  // `<project>/<fid>` of each Feature that holds a slot although its run has ended, with why it was not carried on.
  readonly stopped?: ReadonlyMap<string, string | undefined>;
  // `<project>/<fid>` of each build of the worker's that has ended and holds no slot.
  readonly freed?: ReadonlySet<string>;
  // `<project>/<fid>` of each Feature that is being planned, or waits to be.
  readonly planning?: ReadonlySet<string>;
  // `<project>/<fid>` of each Feature whose planning run approved its own plan.
  readonly unapproved?: ReadonlySet<string>;
  // Builds that are pausing, paused or parked, by `<project>/<fid>`.
  readonly controls?: ReadonlyMap<string, CardControl>;
  // The Feature's local task file, when it has one.
  readonly task?: TrackerItem | undefined;
  // What the worker's own run of each Feature shows beyond the files, by `<project>/<fid>`.
  readonly live?: ReadonlyMap<string, LiveView> | undefined;
  // Work on this Feature has begun, by git or its files: outside the worker's runs, it was in a terminal.
  readonly worked?: boolean;
  // A story of it has left pending, or has a save.
  readonly moved?: boolean;
}

export function card(facts: FeatureFacts, ctx: Context, options: CardOptions): BoardCard {
  const readOnly = startedInTerminal(facts, ctx.worked === true, ctx.runs?.has(`${ctx.project}/${facts.fid}`) === true);
  const title = facts.state.header['title'] || facts.fid;
  return {
    project: ctx.project,
    fid: facts.fid,
    title,
    status: options.status,
    dot: options.dot,
    stories: storiesOf(facts, options.asked ?? false),
    readOnly,
    readOnlyReason: readOnly ? READ_ONLY_REASON : null,
    stale: options.stale ?? false,
    line: options.line ?? options.status,
    lane: options.lane,
    // The tracker's part of the board fills this in.
    waitsOn: null,
    need: options.need === undefined ? null : needOf(options.need, facts, title, ctx.project),
    [NEEDS_READ]: facts.needsRead,
    position: null,
    control: null,
    lastMessage: null,
    started: [],
  };
}

// The work is finished and no PR was opened: it is never Merged, and closing its task is what completes it.
export function finishedWithoutPr(facts: FeatureFacts, ctx: Context, proof: Proof): Placed | null {
  const logged = prLinesOf(facts).length > 0;
  if (proof.broughtByPr || (logged && !proof.answered) || lastRunEvent(currentLog(facts)) !== 'run-finished') return null;
  if (ctx.task?.state === 'closed') return { column: 'completed', card: card(facts, ctx, { status: NO_PR, dot: 'done', lane: 'completed' }) };
  // It had a PR, which was closed: a stopped build (lib/board-place.ts).
  if (isClosed(proof)) return null;
  const next = ctx.task === undefined ? `it has no task file tasks/issues/${facts.fid}.md to close` : 'close its task to complete it';
  return { column: 'needsYou', card: card(facts, ctx, { status: `${NO_PR} · ${next}`, dot: 'ask', lane: 'running' }) };
}

// After a Yes where not all is proven: how many stories are known to be left out, else only that the person said so.
function saidWords(said: Proof['yes']): string {
  if (said === undefined) return '';
  return said.without === 0 ? ' · you said it is finished' : ` · finished without ${counted(said.without, 'story', 'stories')}`;
}

export function mergedCard(facts: FeatureFacts, ctx: Context, proof: Proof): Placed {
  // Merged on the person's Yes, although not all is in: from the time of that Yes.
  const said = isAllIn(proof) ? undefined : proof.yes;
  // The time comes from git or the code platform; the log's last line is only the fallback for one they did not give.
  const merged = Math.min(said?.at ?? proof.mergedAt ?? stamp(facts.log[facts.log.length - 1]?.ts ?? '') ?? ctx.now, ctx.now);
  const column = ctx.now - merged > DAY ? 'completed' : 'merged';
  const words = `Merged ${ago(ctx.now - merged)}${saidWords(said)}`;
  return { column, card: card(facts, ctx, { status: words, dot: 'done', line: words, lane: column }) };
}

// `number`: the PR the code platform names; null where only the log can say.
export async function inPrCard(facts: FeatureFacts, ctx: Context, number: number | null): Promise<Placed> {
  const base = facts.state.header['base'] || 'main';
  // A check that git could not make says nothing about the name.
  const warnings = (await usableBase(ctx.dir, base)) === false
    ? [`${ctx.project}: tasks/features/${facts.fid}: base "${base}" is not a valid branch name, so the merge was not checked`] : [];
  // The code platform's number counts; the log's words only where it cannot say.
  const detail = number === null ? (currentLog(facts).find((l) => l.event === 'pr-opened')?.detail ?? '') : `PR #${number}`;
  const status = detail.startsWith('PR') ? detail : 'PR open';
  return { column: 'inPr', card: card(facts, ctx, { status, dot: 'pr', line: prLine(detail), lane: 'inPr' }), warnings };
}

// Whether the files alone say a build has started, for where git cannot: an approved plan and a story that left pending.
export function isStarted(facts: FeatureFacts): boolean {
  return facts.state.header['plan-approved'] === 'yes' && hasRun(facts);
}

// What asks for the person, apart from the column: the card stays in `lane`.
export function needsYou(facts: FeatureFacts, ctx: Context, lane: Lane): Placed | null {
  const { header, stories } = facts.state;
  const ask = (options: CardOptions): Placed => {
    const open = { status: options.status, since: lastActivity(facts) ?? 0 };
    return { column: 'needsYou', card: card(facts, ctx, options), open };
  };
  if (atGate(header)) {
    const again = ctx.unapproved?.has(`${ctx.project}/${facts.fid}`) === true;
    const words = again ? { status: UNAPPROVED } : { status: 'Plan gate', line: gateLine(facts) };
    return ask({ ...words, dot: 'ask', lane, need: 'planGate' });
  }
  // A planning run writes its questions before its gate: they are asked there.
  if (ctx.planning?.has(`${ctx.project}/${facts.fid}`) === true) return null;
  if (stories.some((s) => s.status === 'stuck')) {
    return ask({ status: 'Stuck', dot: 'stuck', line: stuckLine(facts), lane, need: 'stuck' });
  }
  if (facts.openQuestions.length === 0) return null;
  return ask({ status: 'Question', dot: 'ask', line: questionLine(facts, ctx.now), lane, need: 'question', asked: true });
}

export const noted = (words: string, note: string | undefined): string =>
  (note === undefined ? words : words === '' ? note : `${words} · ${note}`);

// `words` at the end of what the card says already.
export const withWords = (shown: BoardCard, words: string): BoardCard =>
  ({ ...shown, status: `${shown.status} · ${words}`, line: `${shown.line} · ${words}` });

// Why an ended run was not carried on after an answer, to end its card's status; empty when that was not refused.
function refused(ctx: Context, key: string): string {
  const why = ctx.stopped?.get(key);
  return why === undefined ? '' : ` · not restarted: ${why}`;
}

// A run that ended and left nothing else to act on: it asks for the person, and keeps its slot until they do something
// about it unless that was given back, as for a PR that was then closed without a merge.
export function stopped(facts: FeatureFacts, ctx: Context, lane: Lane): Placed {
  const key = `${ctx.project}/${facts.fid}`;
  const slot = ctx.stopped?.has(key) === true ? ` · ${HOLDS}` : '';
  const status = `${STOPPED}${slot} · ${AGAIN}${refused(ctx, key)}`;
  return { column: 'needsYou', card: card(facts, ctx, { status, dot: 'stuck', lane }) };
}

// The card of an ended run that keeps its slot and has something else to show: it says both, and needs the person.
export function holding(placed: Placed, ctx: Context): Placed {
  const shown = withWords(placed.card, `${HOLDS}${refused(ctx, `${placed.card.project}/${placed.card.fid}`)}`);
  if (placed.column === 'needsYou') return { ...placed, card: shown };
  return { ...placed, column: 'needsYou', card: { ...shown, dot: 'stuck' } };
}

// A build that has started. `ownRun`: the worker's run of it is on, and its watchdog says when that is quiet for too
// long (lib/watchdog.ts). `ended`: that run has ended, so it says how quiet it is. `starting`: the program is on and no story has left pending or been saved yet.
export function running(facts: FeatureFacts, ctx: Context, { ownRun, starting, ended }: { ownRun: boolean; starting: boolean; ended: boolean }): Placed {
  const current = facts.state.stories.find((s) => s.status === 'running');
  const activity = lastActivity(facts);
  const quiet = activity === null ? Infinity : ctx.now - activity;
  const stale = ended || (!ownRun && quiet >= STALE_AFTER);
  const quietFor = activity === null ? 'No new step recorded' : `No new step for ${span(quiet)}`;
  const building = starting ? STARTING : `Building · ${current?.title ?? 'between stories'}`;
  const status = stale ? quietFor : building;
  const line = stale ? quietFor : starting ? STARTING : runningLine(facts);
  const shown = card(facts, ctx, { status, dot: 'live', stale, line, lane: 'running' });
  // How long it has been quiet is not a step.
  return { column: 'running', card: shown, ...(stale ? {} : { step: line }) };
}

const LIVE_WORDS = {
  limit: 'Waiting for the usage limit to reset',
  retry: 'Retrying a request',
  command: 'A command is still running',
} as const;

// A run of the worker's that waits for the person, is stuck, or is busy with something that says why it is quiet.
export function fromRun(facts: FeatureFacts, ctx: Context, view: Exclude<LiveView, { kind: 'busy' }>, lane: Lane): Placed {
  if (view.kind !== 'waiting' && view.kind !== 'stuck') {
    return { column: lane, card: card(facts, ctx, { status: LIVE_WORDS[view.kind], dot: 'live', lane }) };
  }
  const status = view.kind === 'waiting' ? 'Waiting on you' : `No new step for ${view.minutes} min`;
  // A wait is amber, its current story too, as a question's is.
  const asked = view.kind === 'waiting';
  const shown = card(facts, ctx, { status, dot: asked ? 'ask' : 'stuck', lane, asked });
  const asks = view.kind === 'waiting'
    ? { lastMessage: view.lastMessage, need: waitingNeed(ctx.project, facts.fid, shown.title, view.lastMessage) }
    : {};
  return { column: 'needsYou', card: { ...shown, ...asks }, open: { status, since: lastActivity(facts) ?? 0 } };
}

// A Feature whose build has not started.
export function waiting(facts: FeatureFacts, ctx: Context): Placed {
  const approved = facts.state.header['plan-approved'] === 'yes';
  const words = approved ? { status: NOT_QUEUED } : { status: 'Planning', line: WRITING_PLAN };
  return { column: 'upNext', card: card(facts, ctx, { ...words, dot: 'hollow', lane: 'upNext' }) };
}

// A planning run is no build, so its card is in Up next.
export const writing = (facts: FeatureFacts, ctx: Context): Placed =>
  ({ column: 'upNext', card: card(facts, ctx, { status: WRITING_PLAN, dot: 'hollow', lane: 'upNext' }) });
