// Writes Feature folders in the shapes the /implement scripts write them (not a test file itself).
import fs from 'node:fs';
import path from 'node:path';
import { FIXTURE_TIME, makeFolder, tempDir } from './helpers.js';
import type { Board, BoardCard } from '../lib/board.js';

export const T0 = Date.parse(FIXTURE_TIME);
export const MINUTE = 60 * 1000;
export const at = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export interface Story {
  readonly sid: string;
  readonly status: 'pending' | 'running' | 'committed' | 'skipped' | 'stuck' | 'held';
  readonly step?: string;
  readonly title?: string;
  // A committed story's commit id; without it one that is in no repository.
  readonly commit?: string;
  // Why a stuck story is stuck, as `feature-state.js stuck --reason` writes it.
  readonly reason?: string;
}

export interface Feature {
  readonly panelHead?: string;
  readonly title?: string;
  readonly approved?: boolean;
  readonly gateShown?: boolean;
  // The Feature's own phase, in feature-state.md and its phase.md.
  readonly phase?: string;
  readonly stories?: readonly Story[];
  // The time of the log lines and markers; without it five minutes after T0 is "now" and they are at T0.
  readonly ts?: number;
  // Extra progress.log lines, after the feature: e.g. 'story=s20 event=story-stuck phase=coding detail="x"'. A line
  // that starts "ts=<time> " has that time, not the Feature's.
  readonly log?: readonly string[];
  readonly questions?: readonly unknown[];
  readonly checks?: readonly string[];
  readonly plan?: string;
}

export const COMMITTED: readonly Story[] = [{ sid: 's10', status: 'committed' }, { sid: 's20', status: 'committed' }];
export const PENDING: readonly Story[] = [{ sid: 's10', status: 'pending' }, { sid: 's20', status: 'pending' }];
// The second story runs at `step`.
export const atStep = (step: string): readonly Story[] => [
  { sid: 's10', status: 'committed' }, { sid: 's20', status: 'running', step }, { sid: 's30', status: 'pending' },
];

export const question = (id: string, text: string, answer: string | null = null): unknown => ({
  id, text, answer,
  options: [
    { id: 'search', label: 'A search page', recommended: false, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'a', skipIf: 'b' },
    { id: 'home', label: "That version's home", recommended: true, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'a', skipIf: 'b' },
  ],
});

function storyLine(s: Story): string {
  const step = s.step === undefined ? '' : ` step=${s.step}`;
  const commit = s.status === 'committed' ? ` commit=${s.commit ?? 'aaaaaaa'}` : '';
  const reason = s.reason === undefined ? '' : ` reason=${s.reason}`;
  return `story ${s.sid}: status=${s.status}${step} title=${s.title ?? `Title of ${s.sid}`} blockers=${commit} attempts=0${reason}`;
}

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

export function addFeature(project: string, fid: string, f: Feature): void {
  const dir = path.join(project, 'tasks', 'features', fid);
  const ts = at(f.ts ?? T0);
  const phase = f.phase ?? (f.approved === false ? 'planning' : 'coding');
  write(path.join(dir, 'feature-state.md'), [
    `# Feature state — ${fid}`, '', `feature: ${fid}`, `title: ${f.title ?? `Feature ${fid}`}`, 'run-mode: autonomous',
    `plan-approved: ${f.approved === false ? 'no' : 'yes'}`, 'base: main', `feature-branch: feature/${fid}-work`,
    `phase: ${phase}`, `updated: ${ts}`, ...(f.gateShown === false ? [] : ['gate-shown: yes']),
    ...(f.panelHead === undefined ? [] : [`panel-head: ${f.panelHead}`]),
    '', '## Stories', '', ...(f.stories ?? PENDING).map(storyLine), '',
  ].join('\n'));
  write(path.join(dir, 'phase.md'),
    `schemaVersion: 1\nphase: ${phase}\nrole: builder\nupdated: ${ts}\nskill: implement\ndetail: sample\nfeature: ${fid}\n`);
  const lines = [`event=phase phase=${phase} detail="sample"`, ...(f.log ?? [])];
  write(path.join(dir, 'progress.log'), lines.map((l) => {
    const own = /^ts=(\S+) (.*)$/.exec(l);
    return `[harness] ts=${own?.[1] ?? ts} feature=${fid} ${own?.[2] ?? l}\n`;
  }).join(''));
  if (f.questions) write(path.join(dir, 'questions.json'), JSON.stringify(f.questions));
  if (f.checks) {
    write(path.join(dir, 'review', 'status.log'),
      f.checks.map((c) => `check=${c} findings=0 result=clean updated=${ts}\n`).join(''));
  }
  if (f.plan !== undefined) write(path.join(dir, 'plan.md'), f.plan);
}

export function addIssue(project: string, id: string, title: string, blockedBy: readonly string[] = []): void {
  write(path.join(project, 'tasks', 'issues', `${id}.md`), [
    '---', `id: ${id}`, `title: ${title}`, 'state: open', 'labels: []', 'type: Feature', 'parent: null',
    'assignee: null', `blocked_by: [${blockedBy.join(', ')}]`, 'created: 2026-12-01T09:00:00Z', 'closed: null',
    'close_reason: null', '---', '', 'Body.', '',
  ].join('\n'));
}

// An empty project folder; remove it with cleanup(path.dirname(folder)).
export const emptyProject = (name: string): string => makeFolder(tempDir('worker-board-'), name);

export const allCards = (board: Board): BoardCard[] => [...Object.values(board.columns).flat(), ...board.completed];

export function cardOf(board: Board, fid: string): BoardCard {
  const found = allCards(board).filter((c) => c.fid === fid);
  if (found.length !== 1) throw new Error(`${found.length} cards for ${fid}`);
  return found[0] as BoardCard;
}

export const columnOf = (board: Board, fid: string): string =>
  Object.entries({ ...board.columns, completed: board.completed }).find(([, cards]) => cards.some((c) => c.fid === fid))?.[0] ?? 'none';
