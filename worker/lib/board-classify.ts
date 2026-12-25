// Decides a Feature's column, status word, dot and story bars from its facts (DESIGN.md section 2).
import type { FeatureFacts } from './board-files.js';
import { WRITING_PLAN, ago, gateLine, prLine, questionLine, runningLine, span, stuckLine } from './board-line.js';
import { needOf } from './board-need.js';
import { NEEDS_READ } from './board-types.js';
import type { Bar, BoardCard, BoardStory, Dot, Lane, Need } from './board-types.js';
import type { CardControl } from './control-view.js';
import { atGate } from './readers/feature-state.js';
import { isMerged, peekProof } from './proof.js';
import type { Proof, RefsOf } from './proof.js';
import { usableBase } from './readers/git-proof.js';
import { lastRunEvent } from './readers/progress-log.js';
import type { TrackerItem } from './readers/tracker-local.js';
import type { LiveView } from './watchdog.js';

export type Column = 'needsYou' | 'upNext' | 'running' | 'inPr' | 'merged' | 'completed';
export interface Placed {
  readonly column: Column;
  readonly card: BoardCard;
  // What the line under the title ends in, whatever else it says (lib/board-tracker.ts).
  readonly after?: string;
  // Board warnings about this card (a base git refuses is one).
  readonly warnings?: readonly string[];
  // What asks for the person, and the Feature's newest sign of life (ms).
  readonly open?: { readonly status: string; readonly since: number };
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
const STOPPED = `Stopped before it finished · ${HOLDS} · start it again`;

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

// A run exists once a story has left pending/held; only then can it have been started outside the worker.
export function hasRun(facts: FeatureFacts): boolean {
  return facts.state.stories.some((s) => RUN_STATUSES.has(s.status));
}

interface CardOptions {
  readonly status: string;
  readonly dot: Dot;
  // The text under the title, when it is not the status.
  readonly line?: string;
  readonly lane: Lane;
  readonly need?: Need['kind'];
  // The card's open question is shown on a story bar.
  readonly asked?: boolean;
  readonly stale?: boolean;
}

interface Context {
  readonly project: string;
  readonly dir: string;
  readonly now: number;
  // The project's branches, read once for all its cards.
  readonly refs?: RefsOf;
  // What the worker knows of its runs; each is left out where only the files count (lib/retention.ts).
  readonly runs?: ReadonlySet<string>;
  // `<project>/<fid>` of each Feature that holds a slot although its run has ended, with why it was not carried on.
  readonly stopped?: ReadonlyMap<string, string | undefined>;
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
}

function card(facts: FeatureFacts, ctx: Context, options: CardOptions): BoardCard {
  const readOnly = hasRun(facts) && ctx.runs?.has(`${ctx.project}/${facts.fid}`) !== true;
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
  };
}

// The work is finished and no PR was opened: it is never Merged, and closing its task is what completes it.
function finishedWithoutPr(facts: FeatureFacts, ctx: Context, proof: Proof): Placed | null {
  const logged = facts.log.some((l) => l.event === 'pr-opened');
  if (proof.broughtByPr || (logged && !proof.answered) || lastRunEvent(facts.log) !== 'run-finished') return null;
  if (ctx.task?.state === 'closed') return { column: 'completed', card: card(facts, ctx, { status: NO_PR, dot: 'done', lane: 'completed' }) };
  const next = ctx.task === undefined ? `it has no task file tasks/issues/${facts.fid}.md to close` : 'close its task to complete it';
  return { column: 'needsYou', card: card(facts, ctx, { status: `${NO_PR} · ${next}`, dot: 'ask', lane: 'running' }) };
}

function mergedCard(facts: FeatureFacts, ctx: Context, proof: Proof): Placed {
  // The time comes from git or the code platform; the log's last line is only the fallback for one they did not give.
  const merged = Math.min(proof.mergedAt ?? stamp(facts.log[facts.log.length - 1]?.ts ?? '') ?? ctx.now, ctx.now);
  const column = ctx.now - merged > DAY ? 'completed' : 'merged';
  const words = `Merged ${ago(ctx.now - merged)}`;
  return { column, card: card(facts, ctx, { status: words, dot: 'done', line: words, lane: column }) };
}

async function inPrCard(facts: FeatureFacts, ctx: Context, proof: Proof): Promise<Placed> {
  const base = facts.state.header['base'] || 'main';
  // A check that git could not make says nothing about the name.
  const warnings = (await usableBase(ctx.dir, base)) === false
    ? [`${ctx.project}: tasks/features/${facts.fid}: base "${base}" is not a valid branch name, so the merge was not checked`] : [];
  // A run asks after its PR opens too (CI that ran nothing, or never appeared): the card then needs the person.
  const asked = facts.openQuestions.length > 0 ? needsYou(facts, ctx, 'inPr') : null;
  if (asked !== null) return { ...asked, warnings };
  // The code platform's number counts; the log's words only where it cannot say.
  const detail = proof.openPr === null ? (facts.log.find((l) => l.event === 'pr-opened')?.detail ?? '') : `PR #${proof.openPr}`;
  const status = detail.startsWith('PR') ? detail : 'PR open';
  return { column: 'inPr', card: card(facts, ctx, { status, dot: 'pr', line: prLine(detail), lane: 'inPr' }), warnings };
}

// Merged, or with a PR open, by what git and the code platform prove (lib/proof.ts).
async function shipped(facts: FeatureFacts, ctx: Context, proof: Proof): Promise<Placed | null> {
  if (isMerged(proof)) return mergedCard(facts, ctx, proof);
  return proof.openPr !== null || proof.byLog ? inPrCard(facts, ctx, proof) : null;
}

// What a Feature that is not merged says about its work, after its line.
function progress(placed: Placed, proof: Proof): Placed {
  if (isMerged(proof)) return placed;
  const closed = proof.openPr === null && !proof.byLog && proof.closedPr !== null;
  const words = [
    ...(closed ? [`PR #${proof.closedPr} was closed without merging`] : []),
    ...(proof.there.length > 0 ? [`${proof.there.length} of ${proof.stories.length} merged`] : []),
  ];
  return words.length === 0 ? placed : { ...placed, after: words.join(' · ') };
}

// Running needs an approved plan and a story that has left pending; planning in a terminal never makes a Feature Running.
function isStarted(facts: FeatureFacts): boolean {
  return facts.state.header['plan-approved'] === 'yes' && hasRun(facts);
}

// A Feature that needs you keeps its place in the column it belongs in, its `lane`.
function needsYou(facts: FeatureFacts, ctx: Context, lane: Lane = isStarted(facts) ? 'running' : 'upNext'): Placed | null {
  const { header, stories } = facts.state;
  const ask = (options: CardOptions): Placed => {
    const open = { status: options.status, since: lastActivity(facts) ?? 0 };
    return { column: 'needsYou', card: card(facts, ctx, options), open };
  };
  if (atGate(header)) {
    const again = ctx.unapproved?.has(`${ctx.project}/${facts.fid}`) === true;
    const words = again ? { status: UNAPPROVED } : { status: 'Plan gate', line: gateLine(facts) };
    return ask({ ...words, dot: 'ask', lane: 'upNext', need: 'planGate' });
  }
  // A planning run writes its questions before its gate: they are asked there.
  if (ctx.planning?.has(`${ctx.project}/${facts.fid}`) === true) return null;
  if (stories.some((s) => s.status === 'stuck')) {
    return ask({ status: 'Stuck', dot: 'stuck', line: stuckLine(facts), lane, need: 'stuck' });
  }
  if (facts.openQuestions.length === 0) return null;
  return ask({ status: 'Question', dot: 'ask', line: questionLine(facts, ctx.now), lane, need: 'question', asked: true });
}

// `words` at the end of what the card says already.
const withWords = (shown: BoardCard, words: string): BoardCard =>
  ({ ...shown, status: `${shown.status} · ${words}`, line: `${shown.line} · ${words}` });

// Why an ended run was not carried on after an answer, to end its card's status; empty when that was not refused.
function refused(ctx: Context, key: string): string {
  const why = ctx.stopped?.get(key);
  return why === undefined ? '' : ` · not restarted: ${why}`;
}

// A run that ended and left nothing else to act on keeps its slot until the person does something about it.
const stopped = (facts: FeatureFacts, ctx: Context): Placed => {
  const status = `${STOPPED}${refused(ctx, `${ctx.project}/${facts.fid}`)}`;
  return { column: 'needsYou', card: card(facts, ctx, { status, dot: 'stuck', lane: 'running' }) };
};

const holding = (placed: Placed, why: string): Placed => ({ ...placed, card: withWords(placed.card, `${HOLDS}${why}`) });

// `ownRun`: the worker's run of it is on, and its watchdog says when that is quiet for too long (lib/watchdog.ts).
function started(facts: FeatureFacts, ctx: Context, ownRun: boolean): Placed | null {
  if (!isStarted(facts)) return null;
  const running = facts.state.stories.find((s) => s.status === 'running');
  const activity = lastActivity(facts);
  const quiet = activity === null ? Infinity : ctx.now - activity;
  const stale = !ownRun && quiet >= STALE_AFTER;
  const quietFor = activity === null ? 'No new step recorded' : `No new step for ${span(quiet)}`;
  const status = stale ? quietFor : `Building · ${running?.title ?? 'between stories'}`;
  const line = stale ? quietFor : runningLine(facts);
  return { column: 'running', card: card(facts, ctx, { status, dot: 'live', stale, line, lane: 'running' }) };
}

const LIVE_WORDS = {
  limit: 'Waiting for the usage limit to reset',
  retry: 'Retrying a request',
  command: 'A command is still running',
} as const;

// A run of the worker's that waits for the person, is stuck, or is busy with something that says why it is quiet.
function fromRun(facts: FeatureFacts, ctx: Context, view: Exclude<LiveView, { kind: 'busy' }>): Placed {
  if (view.kind !== 'waiting' && view.kind !== 'stuck') {
    return { column: 'running', card: card(facts, ctx, { status: LIVE_WORDS[view.kind], dot: 'live', lane: 'running' }) };
  }
  const status = view.kind === 'waiting' ? 'Waiting on you' : `No new step for ${view.minutes} min`;
  const shown = card(facts, ctx, { status, dot: view.kind === 'waiting' ? 'ask' : 'stuck', lane: 'running' });
  const lastMessage = view.kind === 'waiting' ? view.lastMessage : null;
  return { column: 'needsYou', card: { ...shown, lastMessage }, open: { status, since: lastActivity(facts) ?? 0 } };
}

function waiting(facts: FeatureFacts, ctx: Context): Placed {
  const approved = facts.state.header['plan-approved'] === 'yes';
  const words = approved ? { status: NOT_QUEUED } : { status: 'Planning', line: WRITING_PLAN };
  return { column: 'upNext', card: card(facts, ctx, { ...words, dot: 'hollow', lane: 'upNext' }) };
}

// A build that is pausing or paused keeps its place in Running; what asks for the person keeps its own card and says
// both, and so does a PR whose run was paused while CI owed it a suite. Any other PR or merge is shown as it is.
function controlled(facts: FeatureFacts, ctx: Context, said: Placed | null, { control, status }: CardControl): Placed {
  if (said === null) {
    const dot = control === 'pausing' ? 'live' : 'hollow';
    return { column: 'running', card: { ...card(facts, ctx, { status, dot, lane: 'running' }), control } };
  }
  if (said.column !== 'needsYou' && control !== 'paused') return said;
  return { ...said, card: { ...withWords(said.card, status), control } };
}

const writing = (facts: FeatureFacts, ctx: Context): Placed =>
  ({ column: 'running', card: card(facts, ctx, { status: WRITING_PLAN, dot: 'live', lane: 'running' }) });

// What the files and the worker's own runs say, for a Feature that is neither merged nor in a PR.
function byFiles(facts: FeatureFacts, ctx: Context, said: Placed | null): Placed {
  const key = `${ctx.project}/${facts.fid}`;
  const planning = ctx.planning?.has(key) === true;
  // What the files say comes first; an ended run that still holds a slot is added to it, or is the card by itself.
  const holds = ctx.stopped?.has(key) === true;
  const control = ctx.controls?.get(key);
  // A parked build is in Up next, which is put together with the other entries (lib/board-tracker.ts).
  if (control !== undefined && control.control !== 'parked') return controlled(facts, ctx, said, control);
  if (said !== null) return holds ? holding(said, refused(ctx, key)) : said;
  if (holds) return stopped(facts, ctx);
  const view = ctx.live?.get(key);
  if (view !== undefined && view.kind !== 'busy') return fromRun(facts, ctx, view);
  if (view !== undefined && planning) return writing(facts, ctx);
  return started(facts, ctx, view !== undefined) ?? waiting(facts, ctx);
}

export async function place(facts: FeatureFacts, ctx: Context): Promise<Placed> {
  if (!facts.hasState && ctx.planning?.has(`${ctx.project}/${facts.fid}`) !== true) return waiting(facts, ctx);
  const proof = await peekProof({ id: ctx.project, path: ctx.dir }, facts, ctx.refs);
  const said = (await shipped(facts, ctx, proof)) ?? finishedWithoutPr(facts, ctx, proof) ?? needsYou(facts, ctx);
  const placed = progress(byFiles(facts, ctx, said), proof);
  return proof.unread === undefined ? placed : { ...placed, warnings: [...(placed.warnings ?? []), `${ctx.project}: ${proof.unread}`] };
}
