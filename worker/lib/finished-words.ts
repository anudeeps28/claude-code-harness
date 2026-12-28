// What the card says when it asks "Is it finished?": the question, what is known and the two answers.
import type { FeatureFacts } from './board-files.js';
import { counted } from './board-need.js';
import type { Need } from './board-types.js';
import { plainLine } from './need-ids.js';
import { isAllIn } from './proof.js';
import type { Proof } from './proof.js';
import { baseOf } from './work-proof.js';

// 'merged': all is in. 'left': stories are left. 'unsure': the worker cannot tell whether all the work is there.
export type Kind = 'merged' | 'left' | 'unsure';

export interface Question {
  readonly kind: Kind;
  readonly leftOut: readonly string[];
  // Those of them that the app knows are not in.
  readonly without: readonly string[];
  // The ids of stories that are stuck, when the question takes the place of that need.
  readonly stuck?: readonly string[];
  // The kind the id is made from, where a failed lookup changed the kind shown.
  readonly idKind?: Kind;
  // Why it cannot be told.
  readonly cause?: string;
}

export interface Waiter {
  readonly title: string;
  // What it needs beside the answer.
  readonly also: readonly string[];
}

const TEXT_LIMIT = 1000;

export function titleOf(facts: FeatureFacts, sid: string): string {
  return facts.state.stories.find((s) => s.sid === sid)?.title || sid;
}

const titles = (facts: FeatureFacts, sids: readonly string[]): string => sids.map((sid) => titleOf(facts, sid)).join(', ');

const statusIn = (facts: FeatureFacts, sid: string): string | undefined => facts.state.stories.find((s) => s.sid === sid)?.status;

export const skippedOf = (facts: FeatureFacts, sids: readonly string[]): readonly string[] =>
  sids.filter((sid) => statusIn(facts, sid) === 'skipped');

// Why the worker cannot tell whether all the work is there, or undefined when the stories left are simply left.
export function causeOf(facts: FeatureFacts, proof: Proof, leftOut: readonly string[]): string | undefined {
  const base = baseOf(facts);
  if (proof.why === 'base') return `The base branch ${base} is missing or cannot be read, so the app cannot tell what is in it.`;
  if (proof.why === 'log') return `git could not read the commits of this project, so the app cannot tell whether the work is on ${base}.`;
  if (proof.why === 'branch') return 'The branch name in its feature-state.md cannot be used, so the app cannot tell what is on it.';
  if (proof.saves === null) return `git could not be read in this project folder, so the app cannot tell whether the work is on ${base}.`;
  if (proof.unprovenPr !== undefined) {
    const problem = proof.lacking === true ? 'its last commit cannot be fetched' : `git cannot show that it went into ${base}`;
    return `PR #${proof.unprovenPr} was merged, but ${problem}, so the app cannot tell what it brought in.`;
  }
  if (proof.why === 'commit') return 'git could not check a commit that feature-state.md names, so the app cannot tell whether that work is saved.';
  if (!proof.allRead || proof.unknown.length > 0) return `A merged PR cannot be confirmed on ${base}, so the app cannot tell what is in.`;
  const statusOf = (sid: string): string | undefined => statusIn(facts, sid);
  const skipped = skippedOf(facts, leftOut);
  if (skipped.length > 0) return `Skipped: ${titles(facts, skipped)}. The app cannot tell whether that is still to come.`;
  const unsaved = leftOut.filter((sid) => statusOf(sid) === 'committed' && !proof.saves?.has(sid));
  if (unsaved.length > 0) return `The files say ${titles(facts, unsaved)} is done, but git has no save of it.`;
  if (leftOut.some((sid) => proof.landed?.includes(sid) === true) || (leftOut.length === 0 && !isAllIn(proof))) {
    return `The branch has a commit that is not on ${base}, so the app cannot tell whether all of it is in.`;
  }
  return undefined;
}

function textOf({ kind, leftOut }: Question, name: string): string {
  if (kind === 'merged') return `${name} is merged. Is it finished?`;
  return kind === 'left' ? `${counted(leftOut.length, 'story', 'stories')} left` : `Is ${name} finished? The app cannot tell.`;
}

function yesOf({ kind }: Question, waiters: readonly Waiter[]): string {
  if (kind === 'left') return 'Yes, finished without them';
  if (kind === 'unsure') return 'Yes, it is finished';
  return waiters.length === 1 ? `Yes, start ${waiters[0]?.title}` : `Yes, start the ${waiters.length} that wait`;
}

interface Asked {
  readonly question: Question;
  readonly facts: FeatureFacts;
  readonly name: string;
  readonly waiters: readonly Waiter[];
  // The person said No to this question.
  readonly no: boolean;
}

function bodyOf({ question, facts, name, waiters, no }: Asked): string {
  const { kind, leftOut, cause } = question;
  const more = no
    ? [`You want to add more to ${name}. Add it in a terminal: /implement ${facts.fid} --add '<what you want>', or say that it is finished.`]
    : [];
  // A stuck story is named in its own sentence only.
  const others = leftOut.filter((sid) => question.stuck?.includes(sid) !== true);
  const left = kind === 'left' && others.length > 0 ? [`${no ? 'Still to come' : 'Nobody works on'}: ${titles(facts, others)}.`] : [];
  const why = cause === undefined ? [] : [cause];
  const stuck = (question.stuck ?? []).map((sid) => `${titleOf(facts, sid)} is stuck.`);
  return [...more, ...stuck, ...why, ...left, ...waiters.flatMap((w) => w.also)].join(' ');
}

const capped = (text: string): string => (text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text);

export function needWords(asked: Asked): Pick<Need, 'kind' | 'text' | 'body' | 'answers'> {
  const { question, name, waiters, no } = asked;
  const yes = { id: 'yes', label: plainLine(yesOf(question, waiters)), recommended: false };
  const later = question.kind === 'left' ? 'No, they are still to come' : 'No, I want to add more';
  return {
    kind: 'finished',
    text: plainLine(textOf(question, name)),
    body: capped(bodyOf(asked)),
    answers: no ? [yes] : [yes, { id: 'more', label: later, recommended: false }],
  };
}
