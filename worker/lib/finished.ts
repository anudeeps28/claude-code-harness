// "Is it finished?": which question a Feature's card asks, its id, and who started although it is not finished. It is
// worked out over a project's cards, as it depends on the Features that wait for one another.
import { createHash } from 'node:crypto';
import { cameAtAll, hasComeIn, heldBy, isFinished } from './blockers.js';
import { firstLookupOn, noLookup, notAsked } from './branch-prs.js';
import { lastActivity, noted, STALE_AFTER } from './board-classify.js';
import type { About, Placed } from './board-classify.js';
import { ASK_PENDING, ASKED, NEED_HELD, NEED_ITEMS } from './board-types.js';
import type { BoardCard, Need, Started } from './board-types.js';
import { answerFor } from './finished-file.js';
import type { Answer, Covered } from './finished-file.js';
import { causeOf, needWords, skippedOf } from './finished-words.js';
import type { Question, Waiter } from './finished-words.js';
import { leadOf } from './need-ids.js';
import type { Project } from './projects.js';
import { isAllIn, isMerged, prLinesOf, putRight } from './proof.js';
import { prNumberOf } from './readers/progress-log.js';
import type { TrackerItem } from './readers/tracker-local.js';
import { runKey } from './runs-file.js';
import type { UpNextView } from './up-next-view.js';

export interface FinishedOptions {
  readonly now: number;
  // What waits and what is on; without it nothing does.
  readonly upNext: UpNextView | undefined;
  // `<project>/<fid>` of each run of the worker's own.
  readonly workerRuns: ReadonlySet<string>;
}

interface Around extends FinishedOptions {
  readonly project: Project;
  readonly items: readonly TrackerItem[];
  readonly cards: ReadonlyMap<string, Placed>;
}

// The open Features that name `fid` as a blocker.
function dependents(fid: string, { items, cards }: Around): readonly TrackerItem[] {
  return items.filter((i) => i.blockedBy.includes(fid) && i.state !== 'closed' && (i.type === 'Feature' || cards.has(i.id)));
}

// Whether it waits no longer: it is past waiting by its own card, and not merely in line, where it waits again.
function noLongerWaits(around: Around, fid: string): boolean {
  const key = runKey(around.project.id, fid);
  const inLine = around.upNext?.queued.has(key) === true && !around.upNext.starting.has(key);
  return !inLine && around.cards.get(fid)?.of?.begun === true;
}

// What a waiting Feature needs beside this answer.
function alsoNeeds(around: Around, item: TrackerItem, blocker: string): readonly string[] {
  const title = around.cards.get(item.id)?.card.title ?? item.title;
  const approved = around.cards.get(item.id)?.of?.facts.state.header['plan-approved'] === 'yes';
  const others = around.items.map((i) => (i.id === item.id ? { ...i, blockedBy: i.blockedBy.filter((b) => b !== blocker) } : i));
  const other = heldBy(around.project, item.id, others);
  return [
    ...(approved ? [] : [`${title} also needs its plan approved.`]),
    ...(other === null ? [] : [`${title} also waits for ${other.on.title}.`]),
  ];
}

function waitersOf(fid: string, around: Around): readonly Waiter[] {
  return dependents(fid, around).filter((i) => !noLongerWaits(around, i.id)).map((item) => ({
    title: around.cards.get(item.id)?.card.title ?? item.title,
    also: alsoNeeds(around, item, fid),
  }));
}

// Those that started and are not merged themselves.
function startedOf(fid: string, around: Around): readonly Started[] {
  const { project, upNext } = around;
  return dependents(fid, around).flatMap((item) => {
    const placed = around.cards.get(item.id);
    if (!noLongerWaits(around, item.id) || placed?.of === undefined || isMerged(placed.of.proof)) return [];
    const key = runKey(project.id, item.id);
    const canPause = upNext !== undefined && upNext.starting.has(key) && !upNext.controls.has(key) && !upNext.planning.has(key);
    return [{ project: project.id, fid: item.id, title: placed.card.title, canPause }];
  });
}

// A run of the worker's that is on, or a terminal session heard from in the last 30 minutes.
function atWork({ facts }: About, around: Around): boolean {
  const key = runKey(around.project.id, facts.fid);
  if (around.upNext?.starting.has(key) === true) return true;
  if (around.workerRuns.has(key)) return false;
  const activity = lastActivity(facts);
  return activity !== null && around.now - activity < STALE_AFTER;
}

const NOT_ASKED_CAUSE =
  'GitHub could not be asked, so the app cannot tell whether a PR of it is still open. What waits starts once GitHub answers.';

// The log names a PR, nothing of it is on the base and no lookup can ever say more: only the person can end the wait.
function unlookable({ facts, proof }: About, waiters: readonly Waiter[], around: Around): Question | null {
  if (waiters.length === 0 || !noLookup(around.project, proof.branch)) return null;
  const number = prLinesOf(facts).map((line) => prNumberOf(line.detail)).filter(Boolean).at(-1);
  const named = number === undefined ? 'its PR' : `PR #${number}`;
  const cause = `The app cannot look up pull requests in this project, so it cannot tell whether ${named} is merged.`;
  const leftOut = proof.stories.filter((sid) => !proof.there.includes(sid));
  return { kind: 'unsure', leftOut, without: skippedOf(facts, leftOut), cause };
}

// What would be asked, with nothing said of a lookup that failed.
function askedOf(about: About, waiters: readonly Waiter[], around: Around): Question | null {
  const { facts, proof } = about;
  if (isAllIn(proof)) return waiters.length === 0 ? null : { kind: 'merged', leftOut: [], without: [] };
  // The log's word of a PR counts while nothing of the Feature has come in.
  if (atWork(about, around) || !cameAtAll(proof, facts)) return null;
  if (proof.byLog && !hasComeIn(proof)) return unlookable(about, waiters, around);
  if (!hasComeIn(proof) && proof.saves !== null && proof.why !== 'base' && proof.why !== 'log' && proof.why !== 'branch') return null;
  const leftOut = proof.stories.filter((sid) => !proof.there.includes(sid));
  const cause = causeOf(facts, proof, leftOut);
  if (cause === undefined) return leftOut.length === 0 ? null : { kind: 'left', leftOut, without: leftOut };
  // With some stories in and some not, it is asked whether or not a Feature waits.
  const partly = proof.there.length > 0 && leftOut.length > 0;
  return partly || waiters.length > 0 ? { kind: 'unsure', leftOut, without: skippedOf(facts, leftOut), cause } : null;
}

const lookupPending = ({ proof }: About, { project }: Around): boolean =>
  proof.branch !== null && firstLookupOn(project, proof.branch);

// The question the Feature asks, or null. While its PRs cannot be asked the card says so.
function questionOf(about: About, waiters: readonly Waiter[], around: Around): Question | null {
  const { proof } = about;
  const { project } = around;
  if (proof.unread !== undefined || proof.openPr !== null) return null;
  const question = askedOf(about, waiters, around);
  if (question === null || proof.branch === null || !notAsked(project, proof.branch)) return question;
  return { ...question, kind: 'unsure', idKind: question.kind, cause: NOT_ASKED_CAUSE };
}

// The question that takes the place of a stuck story's need: only when nobody is at work and something of the Feature is
// proven on the base, so that there is a way to end the wait in the app.
function inPlaceOfStuck(about: About, question: Question | null, around: Around): Question | null {
  const { facts, proof } = about;
  if (question === null || atWork(about, around) || (proof.there.length === 0 && !proof.mergedPr)) return null;
  // By what git shows: a story with a save is not stuck, whatever its files say.
  const stuck = putRight(facts, proof, false).state.stories.filter((s) => s.status === 'stuck').map((s) => s.sid);
  return { ...question, stuck };
}

const sorted = (texts: readonly string[]): readonly string[] => [...texts].sort();

// Made from the kind of question, the stories, what is left out and the branch's last commit.
function idOf(project: string, fid: string, kind: string, { stories, leftOut, tips }: Covered): string {
  const made = JSON.stringify([kind, sorted(stories), sorted(leftOut), sorted(tips)]);
  return `${leadOf(project, fid)}finished:${createHash('sha256').update(made).digest('hex').slice(0, 16)}`;
}

// A No to this question: a story written down since makes it a new one.
function saidNo(answer: Answer | undefined, { stories, leftOut }: Covered): boolean {
  return answer?.answer === 'more' && stories.every((sid) => answer.stories.includes(sid)) &&
    leftOut.length === answer.leftOut.length && leftOut.every((sid) => answer.leftOut.includes(sid));
}

function needFor(placed: Placed, about: About, question: Question, waiters: readonly Waiter[], around: Around): Need {
  const { facts, proof } = about;
  const covered = {
    stories: proof.stories, leftOut: question.leftOut, without: question.without, tips: proof.tips ?? [], pr: proof.lastPr ?? 0,
    prListed: proof.prListed === true, logPrs: proof.byLog ? (proof.prLines ?? 0) : 0,
  };
  const no = saidNo(answerFor(around.project.path, facts.fid), covered);
  const words = needWords({ question, facts, name: placed.card.title, waiters, no });
  const id = idOf(around.project.id, facts.fid, question.idKind ?? question.kind, covered);
  return { ...words, body: noted(words.body, placed.leftOn), ids: [id], [NEED_ITEMS]: [{ id, kind: 'finished', text: words.text }], [ASKED]: covered };
}

// Whether the card may ask: it asks nothing else but about a stuck story, and it is not in line, parked or being planned.
function mayAsk({ card }: Placed, around: Around): boolean {
  const key = runKey(around.project.id, card.fid);
  const waits = around.upNext?.queued.has(key) === true || around.upNext?.planning.has(key) === true;
  return (card.need === null || card.need.kind === 'stuck') && card.lastMessage === null && card.control !== 'parked' && !waits;
}

// "<name> has started already", after how much is merged. It takes the place of the step words of a build that is on,
// and of nothing else: whatever else the line says is kept.
function withStarted(placed: Placed, started: readonly Started[]): Placed {
  if (started.length === 0) return placed;
  const names = started.map((s) => s.title).join(', ');
  const words = `${names} ${started.length === 1 ? 'has' : 'have'} started already`;
  const { before, step, card } = placed;
  // The line begins with `before` already (lib/board-tracker.ts).
  const said = before === undefined ? card.line : card.line.slice(before.length + ' · '.length);
  // A line can be the step words alone, or go on after them.
  const lead = `${step} · `;
  const rest = said.startsWith(lead) ? said.slice(lead.length) : said;
  const line = [before, words, said === step ? undefined : rest].filter((part) => part !== undefined).join(' · ');
  return { ...placed, card: { ...placed.card, started, line } };
}

// The card while the first lookup is on: nothing is asked, and a stuck need the question may replace is held.
function pendingCard(placed: Placed, about: About, around: Around): Placed {
  const replaceable = placed.card.need?.kind === 'stuck' && mayAsk(placed, around) &&
    inPlaceOfStuck(about, askedOf(about, waitersOf(about.facts.fid, around), around), around) !== null;
  return { ...placed, card: { ...placed.card, [ASK_PENDING]: true, ...(replaceable ? { [NEED_HELD]: true } : {}) } };
}

function ask(placed: Placed, around: Around): Placed {
  const about = placed.of;
  if (about === undefined) return placed;
  const { facts, proof } = about;
  const item = around.items.find((i) => i.id === facts.fid);
  if (isFinished(proof, facts, item)) return placed;
  const started = withStarted(placed, startedOf(facts.fid, around));
  // Nothing is asked while the first lookup is on.
  if (lookupPending(about, around)) return pendingCard(started, about, around);
  if (!mayAsk(started, around)) return started;
  const waiters = waitersOf(facts.fid, around);
  const found = questionOf(about, waiters, around);
  const question = started.card.need === null ? found : inPlaceOfStuck(about, found, around);
  if (question === null) return started;
  const need = needFor(started, about, question, waiters, around);
  const card: BoardCard = { ...started.card, need, dot: 'ask' };
  return { ...started, column: 'needsYou', card };
}

export function askFinished(
  project: Project, placed: readonly Placed[], items: readonly TrackerItem[], options: FinishedOptions,
): readonly Placed[] {
  const around: Around = { ...options, project, items, cards: new Map(placed.map((p) => [p.card.fid, p])) };
  return placed.map((p) => ask(p, around));
}
