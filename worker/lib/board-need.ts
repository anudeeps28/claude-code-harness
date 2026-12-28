// What a card that needs you carries: the question with its answers, the plan gate's counts or the stuck story's cause.
import type { FeatureFacts } from './board-files.js';
import { NEED_ITEMS } from './board-types.js';
import type { ASKED, Need } from './board-types.js';
import { needItems, waitingItem } from './need-ids.js';
import type { ProgressLine } from './readers/progress-log.js';

// The longest text taken from a file into one field of a card.
const TEXT_LIMIT = 1000;

const capped = (text: string): string => (text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text);

export const counted = (n: number, word: string, plural = `${word}s`): string => `${n} ${n === 1 ? word : plural}`;

// A story's place in the Feature, from 1; null when the Feature does not list it.
function placeOf(facts: FeatureFacts, sid: string | undefined): number | null {
  const at = facts.state.stories.findIndex((s) => s.sid === sid);
  return at < 0 ? null : at + 1;
}

export function stuckStory(facts: FeatureFacts): number | null {
  return placeOf(facts, facts.state.stories.find((s) => s.status === 'stuck')?.sid);
}

// What `feature-state.js stuck` records when it is given no --reason.
const NO_REASON = 'no reason given';

// The reason on the stuck story's line, else the detail of its story-stuck line. An earlier step's detail is no cause.
export function stuckCause(facts: FeatureFacts, sid?: string): string | null {
  const story = facts.state.stories.find((s) => s.status === 'stuck' && (sid === undefined || s.sid === sid));
  const logged = facts.log.filter((l) => l.event === 'story-stuck' && l.story === story?.sid).at(-1)?.detail;
  const reason = story?.['reason'];
  const cause = (reason === NO_REASON ? '' : reason) || logged;
  return cause ? capped(cause) : null;
}

// The run-paused line of the question asked now: the one whose detail names the question's id.
function pausedLine(facts: FeatureFacts): ProgressLine | null {
  const id = facts.openQuestions[0]?.id ?? '';
  if (id === '') return null;
  const names = new RegExp(`(^|[^A-Za-z0-9-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9-])`);
  return facts.log.filter((l) => l.event === 'run-paused' && names.test(l.detail)).at(-1) ?? null;
}

export function askedAt(facts: FeatureFacts): number | null {
  const at = Date.parse(pausedLine(facts)?.ts ?? '');
  return Number.isNaN(at) ? null : at;
}

// The story of the question: the one its run-paused line names, else the running one.
export function askedStory(facts: FeatureFacts): number | null {
  const named = pausedLine(facts)?.story ?? '';
  return placeOf(facts, named !== '' ? named : facts.state.stories.find((s) => s.status === 'running')?.sid);
}

function toAnswer(raw: unknown): Need['answers'][number] | null {
  const o = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const { id, label } = o;
  if (typeof id !== 'string' || typeof label !== 'string') return null;
  return { id, label: capped(label), recommended: o['recommended'] === true };
}

type Words = Omit<Need, 'ids' | typeof NEED_ITEMS | typeof ASKED>;

// The kinds a Feature's files ask for; "Is it finished?" is worked out from git (lib/finished.ts).
export type FileKind = Exclude<Need['kind'], 'finished' | 'waiting'>;

function questionNeed(facts: FeatureFacts): Words {
  const open = facts.openQuestions;
  const answers = (open[0]?.options ?? []).flatMap((raw) => toAnswer(raw) ?? []);
  return {
    kind: 'question',
    text: capped(open[0]?.text ?? ''),
    body: `1 of ${counted(open.length, 'open question')}`,
    answers: [...answers.filter((a) => a.recommended), ...answers.filter((a) => !a.recommended)],
  };
}

// The same rule as source-lines.js plan-coverage: a cell counts only as `#<id> AC<n>` or "Out of scope".
const MAPPED = /^(#\S+\s+AC\d+|out of scope\b)/i;

const cellsOf = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());

// The plan's lines, those of a code fence blanked, so an example in one is never read.
function unfenced(plan: string): readonly string[] {
  let fenced = false;
  return plan.split(/\r?\n/).map((line) => {
    if (line.trimStart().startsWith('```')) {
      fenced = !fenced;
      return '';
    }
    return fenced ? '' : line;
  });
}

// The first table with "Id" and "Mapped to" columns under "## Coverage", as source-lines.js reads it: its
// header's cells and its rows, up to the first line that is not of the table.
function coverageTable(plan: string): { readonly header: readonly string[]; readonly rows: readonly string[][] } | null {
  const lines = unfenced(plan);
  const start = lines.findIndex((l) => /^## Coverage\s*$/.test(l));
  if (start < 0) return null;
  const after = lines.slice(start + 1);
  const end = after.findIndex((l) => l.startsWith('## '));
  const section = end < 0 ? after : after.slice(0, end);
  const named = (line: string): string[] => cellsOf(line).map((c) => c.toLowerCase());
  const at = section.findIndex((l) => l.trim().startsWith('|') && ['id', 'mapped to'].every((c) => named(l).includes(c)));
  if (at < 0) return null;
  const body = section.slice(at + 1);
  const past = body.findIndex((l) => !l.trim().startsWith('|'));
  const rows = (past < 0 ? body : body.slice(0, past)).map(cellsOf);
  return { header: named(section[at] ?? ''), rows: rows.filter((cells) => !cells.every((c) => /^:?-+:?$/.test(c))) };
}

// How many rows of that table are not mapped; null when the plan has no such table.
export function unmappedLines(plan: string): number | null {
  const table = coverageTable(plan);
  if (table === null || table.rows.length === 0) return null;
  const mapped = table.header.indexOf('mapped to');
  return table.rows.filter((cells) => !MAPPED.test(cells[mapped] ?? '')).length;
}

function gateBody(facts: FeatureFacts): string {
  const stories = facts.state.stories.length;
  const missing = facts.plan === null ? null : unmappedLines(facts.plan);
  const coverage = missing === null ? '' : missing === 0 ? ', every spec line covered' : `, ${counted(missing, 'spec line')} not covered`;
  const open = facts.openQuestions.length;
  const questions = open === 0 ? 'All questions answered.' : `${counted(open, 'question')} still open.`;
  return `${stories} ${stories === 1 ? 'story' : 'stories'}${coverage}. ${questions}`;
}

function wordsOf(kind: FileKind, facts: FeatureFacts, title: string): Words {
  if (kind === 'question') return questionNeed(facts);
  if (kind === 'planGate') return { kind, text: `The plan for ${title} is ready for you.`, body: gateBody(facts), answers: [] };
  return { kind, text: `${title} is stuck.`, body: stuckCause(facts) ?? 'Stuck', answers: [] };
}

export function needOf(kind: FileKind, facts: FeatureFacts, title: string, project: string): Need {
  const items = needItems(project, facts, (sid) => stuckCause(facts, sid));
  return { ...wordsOf(kind, facts, title), ids: items.map((item) => item.id), [NEED_ITEMS]: items };
}

// A run that waits for the person: its last message is what it asks. Another message is another wait, with its own id.
export function waitingNeed(project: string, fid: string, title: string, lastMessage: string): Need {
  const item = waitingItem(project, fid, lastMessage);
  const text = capped(lastMessage) || `${title} is waiting for you.`;
  return { kind: 'waiting', text, body: '', answers: [], ids: [item.id], [NEED_ITEMS]: [item] };
}
