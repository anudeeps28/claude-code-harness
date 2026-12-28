// Which column a Feature is in, asked afresh from what is true now, and whether it needs the person. The first yes
// decides: all its work is on the base branch; it has an open PR; its build has started; none of these (Up next).
import type { FeatureFacts } from './board-files.js';
import {
  card, finishedWithoutPr, fromRun, hasRun, holding, inPrCard, isStarted, mergedCard, needsYou, running, stopped, storyMoved,
  waiting, withWords, workBegun, writing,
} from './board-classify.js';
import type { Context, Placed } from './board-classify.js';
import type { Lane } from './board-types.js';
import type { CardControl } from './control-view.js';
import { isAllIn, isClosed, isMerged, peekProof, prLinesOf, putRight } from './proof.js';
import type { Proof } from './proof.js';
import { currentLog, lastRunEvent } from './readers/progress-log.js';

// Merged, or with a PR open, by what git and the code platform prove (lib/proof.ts). A build of the worker's that has
// ended stays in its PR when that was merged and git does not show it yet.
async function shipped(facts: FeatureFacts, ctx: Context, proof: Proof): Promise<Placed | null> {
  if (isMerged(proof)) return mergedCard(facts, ctx, proof);
  if (proof.openPr !== null || proof.byLog) return inPrCard(facts, ctx, proof.openPr);
  const key = `${ctx.project}/${facts.fid}`;
  const ended = ctx.freed?.has(key) === true || ctx.stopped?.has(key) === true;
  return ended && proof.unprovenPr !== undefined ? inPrCard(facts, ctx, proof.unprovenPr) : null;
}

// What the worker knows of the runs of a project, as far as it says whether a build has started.
export type RunSigns = Pick<Context, 'project' | 'planning' | 'controls' | 'live' | 'starting' | 'stopped'>;

// The one answer for the board and the detail: the worker started it, or the Feature has its own branch and folder. A
// planning run is no build, and a parked build is in the Parked row.
export function hasStarted(facts: FeatureFacts, signs: RunSigns, proof: Proof | null): boolean {
  const key = `${signs.project}/${facts.fid}`;
  const control = signs.controls?.get(key)?.control;
  if (signs.planning?.has(key) === true || control === 'parked') return false;
  const byApp = control !== undefined || [signs.live, signs.starting, signs.stopped].some((runs) => runs?.has(key) === true);
  return byApp || (proof?.started ?? isStarted(facts));
}

// A build of the worker's that has ended and gave its slot back, and that nobody has put in Up next as parked or to be
// planned: no run is behind it.
function givenBack(ctx: Context, key: string): boolean {
  return ctx.freed?.has(key) === true && ctx.controls?.get(key)?.control !== 'parked' && ctx.planning?.has(key) !== true;
}

// Whether it is a build that has ended, by the worker's runs or by its log, and whose PR was closed without a merge.
function wasStopped(facts: FeatureFacts, ctx: Context, proof: Proof): boolean {
  const key = `${ctx.project}/${facts.fid}`;
  if (!isClosed(proof)) return false;
  const known = [ctx.live, ctx.starting, ctx.controls, ctx.planning].some((runs) => runs?.has(key) === true);
  return givenBack(ctx, key) || (!known && lastRunEvent(currentLog(facts)) === 'run-finished');
}

// How much of a Feature that is not merged is merged, before its line; a PR closed without a merge, after it.
function progress(placed: Placed, proof: Proof): Placed {
  if (isMerged(proof)) return placed;
  const merged = proof.there.length > 0 ? `${proof.there.length} of ${proof.stories.length} merged` : undefined;
  return {
    ...placed,
    ...(merged === undefined ? {} : { before: merged }),
    ...(isClosed(proof) ? { after: `PR #${proof.closedPr} was closed without merging` } : {}),
  };
}

// A build that is pausing or paused keeps its place; what asks for the person keeps its own card and says both, and so
// does a PR whose run was paused while CI owed it a suite. Any other PR or merge is shown as it is.
function controlled(facts: FeatureFacts, ctx: Context, said: Placed | null, { control, status }: CardControl, lane: Lane): Placed {
  if (said === null) {
    const dot = control === 'pausing' ? 'live' : 'hollow';
    return { column: lane, card: { ...card(facts, ctx, { status, dot, lane }), control } };
  }
  if (said.column !== 'needsYou' && control !== 'paused') return said;
  return { ...said, card: { ...withWords(said.card, status), control } };
}

// What the worker's run of it shows, for a card that asks for nothing from its files and whose run is on.
function byRun(facts: FeatureFacts, ctx: Context, shown: Placed | null, lane: Lane): Placed {
  const key = `${ctx.project}/${facts.fid}`;
  const view = ctx.live?.get(key);
  const asks = view?.kind === 'waiting' || view?.kind === 'stuck';
  if (view !== undefined && view.kind !== 'busy' && (asks || shown === null)) return fromRun(facts, ctx, view, lane);
  if (shown !== null) return shown;
  if (view !== undefined && ctx.planning?.has(key) === true) return writing(facts, ctx);
  if (lane !== 'running') return waiting(facts, ctx);
  const on = ctx.starting?.has(key) === true;
  return running(facts, ctx, { ownRun: view !== undefined, starting: on && ctx.moved !== true, ended: givenBack(ctx, key) });
}

interface Found {
  // Merged, in a PR, or finished without one.
  readonly shown: Placed | null;
  readonly finished: boolean;
  // Its PR was closed without a merge, and no run is on.
  readonly closed: boolean;
  readonly lane: Lane;
}

// The column's card, and over it what asks for the person, which is checked apart from the column.
function answer(facts: FeatureFacts, ctx: Context, { shown, finished, closed, lane }: Found): Placed {
  const key = `${ctx.project}/${facts.fid}`;
  const control = ctx.controls?.get(key);
  // A parked build asks for nothing; the rest of its card is put together with the other entries (lib/board-tracker.ts).
  const parked = control?.control === 'parked';
  const asked = parked || finished ? null : needsYou(facts, ctx, lane);
  const said = asked === null ? shown : { ...asked, ...(shown?.warnings === undefined ? {} : { warnings: shown.warnings }) };
  if (control !== undefined && !parked) return controlled(facts, ctx, said, control, lane);
  // An ended run that still holds a slot is added to what the card says, or is the card by itself.
  const holds = ctx.stopped?.has(key) === true && !parked;
  if (said !== null && holds) return holding(said, ctx);
  if (said !== null && (asked !== null || finished || parked)) return said;
  if (holds || (said === null && closed)) return stopped(facts, ctx, lane);
  return byRun(facts, ctx, said, lane);
}

// Whether its blockers no longer hold it. Wider than `hasStarted`, which says whether a build is on now or has its own
// folder: files that show a run, a save on its own branch or a PR count too. A save on the base alone does not, as story
// numbers come again in other Features. A parked one waits again.
function isPastWaiting(facts: FeatureFacts, ctx: Context, proof: Proof): boolean {
  if (ctx.controls?.get(`${ctx.project}/${facts.fid}`)?.control === 'parked') return false;
  const onBranch = (proof.tips?.length ?? 0) > 0 && (proof.saves?.size ?? 0) > 0;
  const shipped = proof.openPr !== null || proof.mergedPr || prLinesOf(facts).length > 0;
  return hasStarted(facts, ctx, proof) || hasRun(facts) || onBranch || shipped;
}

export async function place(facts: FeatureFacts, ctx: Context): Promise<Placed> {
  const proof = await (ctx.prove ?? peekProof)({ id: ctx.project, path: ctx.dir }, facts, ctx.refs);
  const building = hasStarted(facts, ctx, proof);
  const right = putRight(facts, proof, building);
  const context = { ...ctx, worked: workBegun(facts, proof), moved: storyMoved(facts, proof) };
  const merged = await shipped(right, context, proof);
  const finished = merged === null ? finishedWithoutPr(right, context, proof) : null;
  const shown = merged ?? finished;
  // Finished on the person's Yes: what its files still ask of the stories left out is over.
  const done = finished !== null || (proof.yes !== undefined && !isAllIn(proof));
  const closed = wasStopped(right, ctx, proof);
  const lane = shown?.card.lane ?? (building || closed ? 'running' : 'upNext');
  const placed = progress(answer(right, context, { shown, finished: done, closed, lane }), proof);
  const of = { facts, proof, begun: isPastWaiting(facts, ctx, proof) };
  return proof.unread === undefined ? { ...placed, of } : { ...placed, of, warnings: [...(placed.warnings ?? []), `${ctx.project}: ${proof.unread}`] };
}
