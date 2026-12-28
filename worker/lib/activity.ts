// GET /api/activity: what happened, as plain sentences, from each Feature's progress.log.
import { featureFolders, loadFeature } from './board-files.js';
import type { FeatureFacts } from './board-files.js';
import { prLine } from './board-line.js';
import type { Project } from './projects.js';
import { prNumberOf } from './readers/progress-log.js';
import type { ProgressLine } from './readers/progress-log.js';

const NEWEST = 8;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
// There is no event of its own for the plan gate: a planning step or pause says so in its detail.
const GATE_SHOWN = /\bgate shown\b/i;

export type ActivityKind = 'done' | 'live' | 'ask' | 'stuck' | 'pr';

export interface ActivityEvent {
  readonly ts: string;
  readonly project: string;
  readonly fid: string;
  readonly kind: ActivityKind;
  readonly text: string;
}

interface Told {
  readonly kind: ActivityKind;
  readonly text: string;
}

interface Subject {
  readonly title: string;
  // "story 3", or "a story" for one the state does not list.
  readonly story: string;
  readonly detail: string;
}

const openedPr = (detail: string): string => {
  const pr = prLine(detail);
  return pr === 'PR open' ? 'a PR' : pr;
};

// The events that are told, by their name in progress.log. Every other event is left out.
const SENTENCES: ReadonlyMap<string, (subject: Subject) => Told> = new Map<string, (subject: Subject) => Told>([
  ['run-started', ({ title }) => ({ kind: 'live', text: `${title} started` })],
  ['run-resumed', ({ title }) => ({ kind: 'live', text: `${title} resumed` })],
  ['run-paused', ({ title }) => ({ kind: 'ask', text: `${title} is waiting for you` })],
  ['run-finished', ({ title }) => ({ kind: 'done', text: `${title} finished` })],
  ['story-started', ({ title, story }) => ({ kind: 'live', text: `${title} started ${story}` })],
  ['story-committed', ({ title, story }) => ({ kind: 'done', text: `${title}: ${story} committed` })],
  ['story-stuck', ({ title, story }) => ({ kind: 'stuck', text: `${title} stuck on ${story}` })],
  ['pr-opened', ({ title, detail }) => ({ kind: 'pr', text: `${title} opened ${openedPr(detail)}` })],
]);

const showsGate = ({ event, phase, detail }: ProgressLine): boolean =>
  (event === 'step' || event === 'run-paused') && phase === 'planning' && GATE_SHOWN.test(detail);

function tell(line: ProgressLine, facts: FeatureFacts): Told | null {
  const title = facts.state.header['title'] || facts.fid;
  if (showsGate(line)) return { kind: 'ask', text: `${title}: plan ready for you` };
  const at = facts.state.stories.findIndex((s) => s.sid === line.story);
  const story = at < 0 ? 'a story' : `story ${at + 1}`;
  return SENTENCES.get(line.event)?.({ title, story, detail: line.detail }) ?? null;
}

interface Timed {
  readonly at: number;
  readonly event: ActivityEvent;
}

// A PR is logged again after a later push to it: only the first line of each tells that it was opened.
function withoutRepeats(log: readonly ProgressLine[]): readonly ProgressLine[] {
  const numbers = log.map((l) => (l.event === 'pr-opened' ? prNumberOf(l.detail) : undefined));
  return log.filter((_, at) => numbers[at] === undefined || numbers.indexOf(numbers[at]) === at);
}

// The last line comes first, so that of two lines with one time the later one counts as newer.
function eventsOf(project: string, facts: FeatureFacts): readonly Timed[] {
  return [...withoutRepeats(facts.log)].reverse().flatMap((line): Timed[] => {
    const at = TIME.test(line.ts) ? Date.parse(line.ts) : Number.NaN;
    const told = Number.isNaN(at) ? null : tell(line, facts);
    return told === null ? [] : [{ at, event: { ts: line.ts, project, fid: facts.fid, ...told } }];
  });
}

// A Feature that cannot be read has no events; the board is where its warning is shown.
function projectEvents(project: Project): readonly Timed[] {
  return featureFolders(project.path).flatMap((fid) => {
    const facts = loadFeature(project.path, project.id, fid).value;
    return facts === null ? [] : eventsOf(project.id, facts);
  });
}

// All the events of one Feature, oldest first, from the log the caller has read already.
export const featureActivity = (project: string, facts: FeatureFacts): readonly ActivityEvent[] =>
  [...eventsOf(project, facts)].sort((a, b) => b.at - a.at).reverse().map((timed) => timed.event);

// The newest events of these projects, newest first.
export function recentActivity(projects: readonly Project[]): readonly ActivityEvent[] {
  return projects
    .flatMap(projectEvents)
    .sort((a, b) => b.at - a.at)
    .slice(0, NEWEST)
    .map((timed) => timed.event);
}
