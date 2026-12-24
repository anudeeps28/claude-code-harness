// Decides a Feature's column, status word, dot and story bars from its facts (DESIGN.md section 2).
import { atPlanGate } from './board-files.js';
import type { FeatureFacts } from './board-files.js';
import { READY, WRITING_PLAN, ago, gateLine, prLine, questionLine, runningLine, span, stuckLine } from './board-line.js';
import { needOf } from './board-need.js';
import { NEEDS_READ } from './board-types.js';
import type { Bar, BoardCard, BoardStory, Dot, Lane, Need } from './board-types.js';
import { isBranchName } from './git.js';
import { mergedAt } from './readers/git.js';

export type Column = 'needsYou' | 'upNext' | 'running' | 'inPr' | 'merged' | 'completed';
export interface Placed {
  readonly column: Column;
  readonly card: BoardCard;
  // Board warnings about this card (a base git refuses is one).
  readonly warnings?: readonly string[];
}

const MINUTE = 60 * 1000;
const STALE_AFTER = 30 * MINUTE;
const DAY = 24 * 60 * MINUTE;
const RUN_STATUSES: ReadonlySet<string> = new Set(['committed', 'running', 'stuck', 'skipped']);
const READ_ONLY_REASON = 'started in a terminal';

function stamp(text: string): number | null {
  const t = Date.parse(text);
  return Number.isNaN(t) ? null : t;
}

// The newest sign of life, by the sources of `feature-state.js live`: the progress log's last line, every phase marker,
// the test-lock heartbeat and the claim.
function lastActivity(facts: FeatureFacts): number | null {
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
  readonly line: string;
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
  readonly runs: ReadonlySet<string>;
}

function card(facts: FeatureFacts, ctx: Context, options: CardOptions): BoardCard {
  const readOnly = hasRun(facts) && !ctx.runs.has(facts.fid);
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
    line: options.line,
    lane: options.lane,
    // The tracker's part of the board fills this in.
    waitsOn: null,
    need: options.need === undefined ? null : needOf(options.need, facts, title, ctx.project),
    [NEEDS_READ]: facts.needsRead,
  };
}

// A PR was opened, or, as a run can end without writing that line, every story is done and git says whether it merged.
async function shipped(facts: FeatureFacts, ctx: Context): Promise<Placed | null> {
  const opened = facts.log.find((l) => l.event === 'pr-opened');
  const committed = facts.state.stories.filter((s) => s.status === 'committed' && s.commit);
  const allDone = facts.state.stories.every((s) => s.status === 'committed' || s.status === 'skipped');
  if (opened === undefined && (!allDone || committed.length === 0)) return null;
  const head = facts.state.header['panel-head'] || committed[committed.length - 1]?.commit || '';
  const base = facts.state.header['base'] || 'main';
  const usable = await isBranchName(ctx.dir, base);
  const merge = head === '' || !usable ? null : await mergedAt(ctx.dir, head, base);
  if (merge === null) {
    if (opened === undefined) return null;
    const status = opened.detail.startsWith('PR') ? opened.detail : 'PR open';
    const inPr = card(facts, ctx, { status, dot: 'pr', line: prLine(opened.detail), lane: 'inPr' });
    const warnings = usable ? [] : [`${ctx.project}: tasks/features/${facts.fid}: base "${base}" is not a valid branch name, so the merge was not checked`];
    return { column: 'inPr', card: inPr, warnings };
  }
  // The time comes from git; the log's last line is only the fallback for a date git did not give.
  const merged = Math.min(merge.at ?? stamp(facts.log[facts.log.length - 1]?.ts ?? '') ?? ctx.now, ctx.now);
  const column = ctx.now - merged > DAY ? 'completed' : 'merged';
  const words = `Merged ${ago(ctx.now - merged)}`;
  return { column, card: card(facts, ctx, { status: words, dot: 'done', line: words, lane: column }) };
}

// A Feature that needs you keeps its place in the column it belongs in.
function needsYou(facts: FeatureFacts, ctx: Context): Placed | null {
  const ask = (options: CardOptions): Placed => ({ column: 'needsYou', card: card(facts, ctx, options) });
  if (atPlanGate(facts.state)) return ask({ status: 'Plan gate', dot: 'ask', line: gateLine(facts), lane: 'upNext', need: 'planGate' });
  const lane = isStarted(facts) ? 'running' : 'upNext';
  if (facts.state.stories.some((s) => s.status === 'stuck')) {
    return ask({ status: 'Stuck', dot: 'stuck', line: stuckLine(facts), lane, need: 'stuck' });
  }
  if (facts.openQuestions.length === 0) return null;
  return ask({ status: 'Question', dot: 'ask', line: questionLine(facts, ctx.now), lane, need: 'question', asked: true });
}

// Running needs an approved plan and a story that has left pending; planning activity alone never makes a Feature Running.
function isStarted(facts: FeatureFacts): boolean {
  return facts.state.header['plan-approved'] === 'yes' && hasRun(facts);
}

function started(facts: FeatureFacts, ctx: Context): Placed | null {
  if (!isStarted(facts)) return null;
  const running = facts.state.stories.find((s) => s.status === 'running');
  const activity = lastActivity(facts);
  const quiet = activity === null ? Infinity : ctx.now - activity;
  const stale = quiet >= STALE_AFTER;
  const quietFor = activity === null ? 'No new step recorded' : `No new step for ${span(quiet)}`;
  const status = stale ? quietFor : `Building · ${running?.title ?? 'between stories'}`;
  const line = stale ? quietFor : runningLine(facts);
  return { column: 'running', card: card(facts, ctx, { status, dot: 'live', stale, line, lane: 'running' }) };
}

function waiting(facts: FeatureFacts, ctx: Context): Placed {
  const approved = facts.state.header['plan-approved'] === 'yes';
  const status = approved ? READY : 'Planning';
  const line = approved ? READY : WRITING_PLAN;
  return { column: 'upNext', card: card(facts, ctx, { status, dot: 'hollow', line, lane: 'upNext' }) };
}

export async function place(facts: FeatureFacts, project: string, dir: string, now: number, runs: ReadonlySet<string>): Promise<Placed> {
  const ctx: Context = { project, dir, now, runs };
  if (!facts.hasState) return waiting(facts, ctx);
  return (await shipped(facts, ctx)) ?? needsYou(facts, ctx) ?? started(facts, ctx) ?? waiting(facts, ctx);
}
