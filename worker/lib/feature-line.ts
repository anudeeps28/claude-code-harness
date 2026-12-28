// The feature line of the detail: the plan gate, each story, the review panel, Prove it and the PR. A story's state
// is its bar on the board card, so the two never disagree; its commit and the PR come from lib/proof.ts.
import { STEP_WORDS } from './board-line.js';
import type { FeatureFacts } from './board-files.js';
import type { BoardCard, BoardStory } from './board-types.js';
import { prLinesOf } from './proof.js';
import type { Proof } from './proof.js';
import { atGate } from './readers/feature-state.js';
import { prNumberOf } from './readers/progress-log.js';
import type { StoryState } from './readers/feature-state.js';
import type { RunState } from './run-state.js';

export type LineState = 'done' | 'ask' | 'live' | 'stuck' | 'pr' | 'todo' | 'gate';

export interface LineEntry {
  readonly key: string;
  readonly label: string;
  readonly sub: string;
  readonly state: LineState;
}

export interface LineSource {
  // The files' facts, put right by the proof.
  readonly facts: FeatureFacts;
  // git's short ids of the branch's commits.
  readonly commits: readonly { readonly sha: string }[];
  readonly card: BoardCard;
  readonly proof: Proof;
  readonly run: RunState;
}

type Shown = Pick<LineEntry, 'state' | 'sub'>;

const shown = (state: LineState, sub: string): Shown => ({ state, sub });

function gateEntry({ facts, run }: LineSource): Shown {
  const { header } = facts.state;
  if (header['plan-approved'] === 'yes' || run.merged || run.inPr) return shown('done', 'approved');
  return atGate(header) ? shown('ask', 'waiting on you') : shown('todo', 'not approved yet');
}

// git's short id of the story's commit; the usual seven characters where the branch no longer lists it.
function doneWords(story: StoryState | undefined, commits: LineSource['commits']): string {
  if (story?.status === 'skipped') return 'skipped';
  const commit = story?.commit;
  if (commit === undefined) return 'committed';
  return commits.find(({ sha }) => commit.startsWith(sha) || sha.startsWith(commit))?.sha ?? commit.slice(0, 7);
}

function storyShown(bar: BoardStory['bar'], story: StoryState | undefined, { card, run, commits }: LineSource): Shown {
  if (bar === 'done') return shown('done', doneWords(story, commits));
  if (run.leftOut) return shown('todo', 'left out');
  if (bar === 'question') return shown('ask', run.asks === 'waiting' ? 'waiting on you' : 'question waiting');
  if (bar === 'stuck') return shown('stuck', 'stuck');
  if (bar === 'empty') return shown('todo', story?.status === 'held' ? 'held' : 'next');
  const step = STEP_WORDS[story?.['step'] ?? ''] ?? 'in progress';
  // What moves a card in Up next is no build: it is being planned, or its build is only starting.
  return run.moving && card.lane !== 'upNext' ? shown('live', step) : shown('todo', run.halted ?? 'not running');
}

function storyEntries(source: LineSource): readonly LineEntry[] {
  const { facts, card, run } = source;
  if (card.stories.length === 0) {
    const post = run.merged || run.inPr;
    return [{ key: 'stories', label: 'Stories', ...shown(post ? 'done' : 'todo', post ? 'all committed' : 'not started') }];
  }
  return card.stories.map(({ sid, title, bar }, at) => ({
    key: `story:${sid}`,
    label: title === '' ? `Story ${at + 1}` : `${at + 1} ${title}`,
    ...storyShown(bar, facts.state.stories.find((s) => s.sid === sid), source),
  }));
}

// How far past its stories the Feature is: 0 not there, 1 at the panel, 2 at Prove it, 3 opening the PR, 4 in a PR.
function stageOf({ facts, card, run }: LineSource): number {
  // A story still to be built, as one added after a merge: what came after the stories is to do again for it.
  if (!run.leftOut && card.stories.some((s) => s.bar !== 'done')) return 0;
  if (run.merged || run.inPr) return 4;
  return ['reviewing', 'testing', 'shipping'].indexOf(facts.state.header['phase'] ?? '') + 1;
}

// The step after the stories that the Feature is at.
function atNow(run: RunState, words: string): Shown {
  if (run.asks === 'stuck') return shown('stuck', 'stuck');
  if (run.asks !== null) return shown('ask', 'waiting on you');
  return run.moving ? shown('live', words) : shown('gate', run.halted ?? 'not running');
}

interface Middle {
  readonly at: number;
  readonly now: string;
  readonly later: string;
}

function middleEntry(stage: number, run: RunState, { at, now, later }: Middle): Shown {
  if (stage > at) return shown('done', 'passed');
  return stage === at ? atNow(run, now) : shown('gate', later);
}

function prNumber({ facts, proof }: LineSource): string {
  const number = proof.openPr ?? proof.unprovenPr ?? prNumberOf(prLinesOf(facts).at(-1)?.detail ?? '');
  return number === undefined ? '' : `#${number}`;
}

function prEntry(source: LineSource, stage: number): Shown {
  const { run } = source;
  if (run.merged) return shown('done', 'merged');
  if (run.inPr) return shown('pr', [prNumber(source), 'watching'].filter(Boolean).join(' · '));
  return stage === 3 ? atNow(run, 'opening the PR') : shown('gate', 'then watch until merged');
}

export function featureLine(source: LineSource): readonly LineEntry[] {
  const stage = stageOf(source);
  const checks = source.facts.checksDone;
  const panel = { at: 1, now: `${checks} ${checks === 1 ? 'check' : 'checks'} done`, later: 'whole branch' };
  return [
    { key: 'gate', label: 'Plan gate', ...gateEntry(source) },
    ...storyEntries(source),
    { key: 'panel', label: 'Review panel', ...middleEntry(stage, source.run, panel) },
    { key: 'prove', label: 'Prove it', ...middleEntry(stage, source.run, { at: 2, now: 'on the real app', later: 'real system' }) },
    { key: 'pr', label: 'PR', ...prEntry(source, stage) },
  ];
}
