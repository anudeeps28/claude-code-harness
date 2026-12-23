// Decides a Feature's column, status word, dot and story bars from its facts (DESIGN.md section 2).
import type { FeatureFacts } from './board-files.js';
import type { Bar, BoardCard, BoardStory, Dot } from './board-types.js';
import type { CardControl } from './control-view.js';
import { isBranchName } from './git.js';
import { isLookupBranch, peekMerged } from './merged-prs.js';
import { atGate } from './readers/feature-state.js';
import { mergedAt } from './readers/git.js';
import { lastRunEvent } from './readers/progress-log.js';
import type { TrackerItem } from './readers/tracker-local.js';
import type { LiveView } from './watchdog.js';

export type Column = 'needsYou' | 'upNext' | 'running' | 'inPr' | 'merged' | 'completed';
export interface Placed {
  readonly column: Column;
  readonly card: BoardCard;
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
const WRITING = 'Writing its plan · plan gate next';
const UNAPPROVED = 'Plan gate · approve it again: an approval made during the planning run does not count';
const HOLDS = 'holds a slot';
const STOPPED = `Stopped before it finished · ${HOLDS} · start it again`;

function ago(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

function stamp(text: string): number | null {
  const t = Date.parse(text);
  return Number.isNaN(t) ? null : t;
}

// The newest sign of life, by the sources of `feature-state.js live`: the progress log's last line, every phase marker,
// the test-lock heartbeat and the claim.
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
  // The card's open question is shown on a story bar.
  readonly asked?: boolean;
  readonly stale?: boolean;
}

interface Context {
  readonly project: string;
  readonly dir: string;
  readonly now: number;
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
  return {
    project: ctx.project,
    fid: facts.fid,
    title: facts.state.header['title'] || facts.fid,
    status: options.status,
    dot: options.dot,
    stories: storiesOf(facts, options.asked ?? false),
    readOnly,
    readOnlyReason: readOnly ? READ_ONLY_REASON : null,
    stale: options.stale ?? false,
    position: null,
    control: null,
    lastMessage: null,
  };
}

// The work is finished and no PR was opened: it is never Merged, and closing its task is what completes it.
function finishedWithoutPr(facts: FeatureFacts, ctx: Context): Placed | null {
  if (facts.log.some((l) => l.event === 'pr-opened') || lastRunEvent(facts.log) !== 'run-finished') return null;
  if (ctx.task?.state === 'closed') return { column: 'completed', card: card(facts, ctx, { status: NO_PR, dot: 'done' }) };
  const next = ctx.task === undefined ? `it has no task file tasks/issues/${facts.fid}.md to close` : 'close its task to complete it';
  return { column: 'needsYou', card: card(facts, ctx, { status: `${NO_PR} · ${next}`, dot: 'ask' }) };
}

// Merged by the code platform's word, as far as it is known now; a lookup is started when nothing fresh is kept.
function platformMerge(facts: FeatureFacts, ctx: Context): { readonly at: number | null } | null {
  const branch = facts.state.header['feature-branch'] ?? '';
  if (!isLookupBranch(branch)) return null;
  const answer = peekMerged({ id: ctx.project, path: ctx.dir }, branch);
  return answer?.state === 'merged' ? { at: answer.at ?? null } : null;
}

async function shipped(facts: FeatureFacts, ctx: Context): Promise<Placed | null> {
  const opened = facts.log.find((l) => l.event === 'pr-opened');
  if (opened === undefined) return null;
  const committed = facts.state.stories.filter((s) => s.status === 'committed' && s.commit);
  const head = facts.state.header['panel-head'] || committed[committed.length - 1]?.commit || '';
  const base = facts.state.header['base'] || 'main';
  const usable = await isBranchName(ctx.dir, base);
  const local = head === '' || !usable ? null : await mergedAt(ctx.dir, head, base);
  // A squash merge leaves the commit off the base: the code platform's answer counts too.
  const merge = local ?? platformMerge(facts, ctx);
  if (merge === null) {
    const inPr = card(facts, ctx, { status: opened.detail.startsWith('PR') ? opened.detail : 'PR open', dot: 'pr' });
    const warnings = usable ? [] : [`${ctx.project}: tasks/features/${facts.fid}: base "${base}" is not a valid branch name, so the merge was not checked`];
    return { column: 'inPr', card: inPr, warnings };
  }
  // The time comes from git; the log's last line is only the fallback for a date git did not give.
  const merged = Math.min(merge.at ?? stamp(facts.log[facts.log.length - 1]?.ts ?? '') ?? ctx.now, ctx.now);
  const column = ctx.now - merged > DAY ? 'completed' : 'merged';
  return { column, card: card(facts, ctx, { status: `Merged ${ago(ctx.now - merged)}`, dot: 'done' }) };
}

function needsYou(facts: FeatureFacts, ctx: Context): Placed | null {
  const { header, stories } = facts.state;
  const ask = (status: string, dot: Dot, asked = false): Placed => {
    const open = { status, since: lastActivity(facts) ?? 0 };
    return { column: 'needsYou', card: card(facts, ctx, { status, dot, asked }), open };
  };
  if (atGate(header)) {
    return ask(ctx.unapproved?.has(`${ctx.project}/${facts.fid}`) === true ? UNAPPROVED : 'Plan gate', 'ask');
  }
  // A planning run writes its questions before its gate: they are asked there.
  if (ctx.planning?.has(`${ctx.project}/${facts.fid}`) === true) return null;
  if (stories.some((s) => s.status === 'stuck')) return ask('Stuck', 'stuck');
  return facts.openQuestions.length > 0 ? ask('Question', 'ask', true) : null;
}

// Why an ended run was not carried on after an answer, to end its card's status; empty when that was not refused.
function refused(ctx: Context, key: string): string {
  const why = ctx.stopped?.get(key);
  return why === undefined ? '' : ` · not restarted: ${why}`;
}

// A run that ended and left nothing else to act on keeps its slot until the person does something about it.
const stopped = (facts: FeatureFacts, ctx: Context): Placed => {
  const status = `${STOPPED}${refused(ctx, `${ctx.project}/${facts.fid}`)}`;
  return { column: 'needsYou', card: card(facts, ctx, { status, dot: 'stuck' }) };
};

const holding = (placed: Placed, why: string): Placed =>
  ({ ...placed, card: { ...placed.card, status: `${placed.card.status} · ${HOLDS}${why}` } });

// Running needs an approved plan and a story that has left pending; planning in a terminal never makes a Feature Running.
// `ownRun`: the worker's run of it is on, and its watchdog says when that is quiet for too long (lib/watchdog.ts).
function started(facts: FeatureFacts, ctx: Context, ownRun: boolean): Placed | null {
  if (facts.state.header['plan-approved'] !== 'yes' || !hasRun(facts)) return null;
  const running = facts.state.stories.find((s) => s.status === 'running');
  const activity = lastActivity(facts);
  const quiet = activity === null ? Infinity : ctx.now - activity;
  const stale = !ownRun && quiet >= STALE_AFTER;
  const quietFor = activity === null ? 'No new step recorded' : `No new step for ${Math.floor(quiet / MINUTE)} min`;
  const status = stale ? quietFor : `Building · ${running?.title ?? 'between stories'}`;
  return { column: 'running', card: card(facts, ctx, { status, dot: 'live', stale }) };
}

const LIVE_WORDS = {
  limit: 'Waiting for the usage limit to reset',
  retry: 'Retrying a request',
  command: 'A command is still running',
} as const;

// A run of the worker's that waits for the person, is stuck, or is busy with something that says why it is quiet.
function fromRun(facts: FeatureFacts, ctx: Context, view: Exclude<LiveView, { kind: 'busy' }>): Placed {
  if (view.kind !== 'waiting' && view.kind !== 'stuck') {
    return { column: 'running', card: card(facts, ctx, { status: LIVE_WORDS[view.kind], dot: 'live' }) };
  }
  const status = view.kind === 'waiting' ? 'Waiting on you' : `No new step for ${view.minutes} min`;
  const shown = card(facts, ctx, { status, dot: view.kind === 'waiting' ? 'ask' : 'stuck' });
  const lastMessage = view.kind === 'waiting' ? view.lastMessage : null;
  return { column: 'needsYou', card: { ...shown, lastMessage }, open: { status, since: lastActivity(facts) ?? 0 } };
}

function waiting(facts: FeatureFacts, ctx: Context): Placed {
  const approved = facts.state.header['plan-approved'] === 'yes';
  return { column: 'upNext', card: card(facts, ctx, { status: approved ? NOT_QUEUED : 'Planning', dot: 'hollow' }) };
}

// A build that is pausing or paused keeps its place in Running; what asks for the person keeps its own card and says
// both. A PR or a merge is shown as it is.
function controlled(facts: FeatureFacts, ctx: Context, said: Placed | null, { control, status }: CardControl): Placed {
  if (said === null) {
    const dot = control === 'pausing' ? 'live' : 'hollow';
    return { column: 'running', card: { ...card(facts, ctx, { status, dot }), control } };
  }
  if (said.column !== 'needsYou') return said;
  return { ...said, card: { ...said.card, status: `${said.card.status} · ${status}`, control } };
}

const writing = (facts: FeatureFacts, ctx: Context): Placed =>
  ({ column: 'running', card: card(facts, ctx, { status: WRITING, dot: 'live' }) });

export async function place(facts: FeatureFacts, ctx: Context): Promise<Placed> {
  const key = `${ctx.project}/${facts.fid}`;
  const planning = ctx.planning?.has(key) === true;
  if (!facts.hasState && !planning) return waiting(facts, ctx);
  // What the files say comes first; an ended run that still holds a slot is added to it, or is the card by itself.
  const holds = ctx.stopped?.has(key) === true;
  const said = (await shipped(facts, ctx)) ?? finishedWithoutPr(facts, ctx) ?? needsYou(facts, ctx);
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
