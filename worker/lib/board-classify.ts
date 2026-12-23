// Decides a Feature's column, status word, dot and story bars from its facts (DESIGN.md section 2).
import type { FeatureFacts } from './board-files.js';
import type { Bar, BoardCard, BoardStory, Dot } from './board-types.js';
import type { CardControl } from './control-view.js';
import { isBranchName } from './git.js';
import { mergedAt } from './readers/git.js';
import { lastRunEvent } from './readers/progress-log.js';
import type { TrackerItem } from './readers/tracker-local.js';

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
  readonly runs: ReadonlySet<string>;
  // `<project>/<fid>` of each Feature that holds a slot although its run has ended.
  readonly stopped: ReadonlySet<string>;
  // Builds that are pausing, paused or parked, by `<project>/<fid>`.
  readonly controls: ReadonlyMap<string, CardControl>;
  // The Feature's local task file, when it has one.
  readonly task: TrackerItem | undefined;
}

function card(facts: FeatureFacts, ctx: Context, options: CardOptions): BoardCard {
  const readOnly = hasRun(facts) && !ctx.runs.has(`${ctx.project}/${facts.fid}`);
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
  };
}

// The work is finished and no PR was opened: it is never Merged, and closing its task is what completes it.
function finishedWithoutPr(facts: FeatureFacts, ctx: Context): Placed | null {
  if (facts.log.some((l) => l.event === 'pr-opened') || lastRunEvent(facts.log) !== 'run-finished') return null;
  if (ctx.task?.state === 'closed') return { column: 'completed', card: card(facts, ctx, { status: NO_PR, dot: 'done' }) };
  const next = ctx.task === undefined ? `it has no task file tasks/issues/${facts.fid}.md to close` : 'close its task to complete it';
  return { column: 'needsYou', card: card(facts, ctx, { status: `${NO_PR} · ${next}`, dot: 'ask' }) };
}

async function shipped(facts: FeatureFacts, ctx: Context): Promise<Placed | null> {
  const opened = facts.log.find((l) => l.event === 'pr-opened');
  if (opened === undefined) return null;
  const committed = facts.state.stories.filter((s) => s.status === 'committed' && s.commit);
  const head = facts.state.header['panel-head'] || committed[committed.length - 1]?.commit || '';
  const base = facts.state.header['base'] || 'main';
  const usable = await isBranchName(ctx.dir, base);
  const merge = head === '' || !usable ? null : await mergedAt(ctx.dir, head, base);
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
  if (header['gate-shown'] === 'yes' && header['plan-approved'] !== 'yes') return ask('Plan gate', 'ask');
  if (stories.some((s) => s.status === 'stuck')) return ask('Stuck', 'stuck');
  return facts.openQuestions.length > 0 ? ask('Question', 'ask', true) : null;
}

// A run that ended and left nothing else to act on keeps its slot until the person does something about it.
const stopped = (facts: FeatureFacts, ctx: Context): Placed => ({ column: 'needsYou', card: card(facts, ctx, { status: STOPPED, dot: 'stuck' }) });

const holding = (placed: Placed): Placed => ({ ...placed, card: { ...placed.card, status: `${placed.card.status} · ${HOLDS}` } });

// Running needs an approved plan and a story that has left pending; planning activity alone never makes a Feature Running.
function started(facts: FeatureFacts, ctx: Context): Placed | null {
  if (facts.state.header['plan-approved'] !== 'yes' || !hasRun(facts)) return null;
  const running = facts.state.stories.find((s) => s.status === 'running');
  const activity = lastActivity(facts);
  const quiet = activity === null ? Infinity : ctx.now - activity;
  const stale = quiet >= STALE_AFTER;
  const quietFor = activity === null ? 'No new step recorded' : `No new step for ${Math.floor(quiet / MINUTE)} min`;
  const status = stale ? quietFor : `Building · ${running?.title ?? 'between stories'}`;
  return { column: 'running', card: card(facts, ctx, { status, dot: 'live', stale }) };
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

export async function place(facts: FeatureFacts, ctx: Context): Promise<Placed> {
  if (!facts.hasState) return waiting(facts, ctx);
  // What the files say comes first; an ended run that still holds a slot is added to it, or is the card by itself.
  const key = `${ctx.project}/${facts.fid}`;
  const holds = ctx.stopped.has(key);
  const said = (await shipped(facts, ctx)) ?? finishedWithoutPr(facts, ctx) ?? needsYou(facts, ctx);
  const control = ctx.controls.get(key);
  // A parked build is in Up next, which is put together with the other entries (lib/board-tracker.ts).
  if (control !== undefined && control.control !== 'parked') return controlled(facts, ctx, said, control);
  if (said !== null) return holds ? holding(said) : said;
  return holds ? stopped(facts, ctx) : (started(facts, ctx) ?? waiting(facts, ctx));
}
