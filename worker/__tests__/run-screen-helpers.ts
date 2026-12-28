// What the run screen's worker tests share: a git project holding Feature F1 as /implement leaves it, its saved
// steps in the format of worker/README.md's Interface, and the new fields of the detail (not a test file).
import fs from 'node:fs';
import path from 'node:path';
import { git, makeFolder, tempDir } from './helpers.js';
import type { Worker } from './helpers.js';
import { featureDir, getDetail } from './detail-helpers.js';
import type { Detail } from './detail-helpers.js';

export interface LineEntry {
  readonly key: string;
  readonly label: string;
  readonly sub: string;
  readonly state: string;
}

export interface AgentRow {
  readonly agent: string;
  readonly name: string;
  readonly state: string;
  readonly line: string;
}

export type RunDetail = Detail & {
  readonly card?: unknown;
  readonly featureLine?: readonly LineEntry[];
  readonly tests?: { readonly passed: number; readonly total: number } | null;
  readonly agents?: readonly AgentRow[];
};

export const runDetail = async (worker: Worker): Promise<RunDetail> => (await getDetail(worker)) as RunDetail;

export const TITLES = ['Add the plan table', 'Meter the usage', 'Show the invoice'] as const;
export const SIDS = ['S1', 'S2', 'S3'] as const;

const isoAgo = (seconds: number): string => new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

// A repository on main whose tasks/ git ignores.
export function runRepo(): string {
  const folder = makeFolder(tempDir('worker-screen-'), 'proj');
  git(folder, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(folder, '.gitignore'), 'tasks/\n');
  git(folder, ['add', '.gitignore']);
  git(folder, ['commit', '-q', '-m', 'base']);
  return folder;
}

// A commit of the story on the Feature's branch; returns git's short id of it.
export function saveStory(folder: string, sid: string): string {
  const work = ownFolder(folder);
  fs.writeFileSync(path.join(work, `${sid}.txt`), 'work\n');
  git(work, ['add', `${sid}.txt`]);
  git(work, ['commit', '-q', '-m', `Work of ${sid}\n\nStory: #${sid}`]);
  return git(work, ['rev-parse', '--short', 'HEAD']).trim();
}

// The Feature's branch in a folder of its own, as a build has it: its card is then in Running.
export function ownFolder(folder: string): string {
  const work = `${folder}-wt`;
  if (!fs.existsSync(work)) git(folder, ['worktree', 'add', '-q', '-b', 'feature/F1-x', work, 'main']);
  return work;
}

export interface State {
  readonly phase?: string;
  readonly approved?: boolean;
  // What follows `story <sid>: ` for each story, without its title.
  readonly stories: readonly string[];
  // The lines of progress.log after `[harness] ts=... feature=F1 `.
  readonly log?: readonly string[];
  // How many checks of the panel have reported.
  readonly checks?: number;
  readonly question?: string;
  // false: the branch is given no folder, also while a story is under way.
  readonly ownFolder?: boolean;
  // How long ago the files were last written, in minutes.
  readonly ageMinutes?: number;
}

const CHECKS = ['security', 'architecture', 'acceptance', 'complexity', 'dead-code', 'made-false', 'loosened', 'tests'];

const option = (id: string, recommended: boolean) =>
  ({ id, label: id, recommended, means: 'm', pros: ['p'], cons: ['c'], pickIf: 'a', skipIf: 'b' });

// Writes the Feature's files anew, as they are a few seconds into what they say.
export function writeState(folder: string, state: State): void {
  const dir = featureDir(folder);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const approved = state.approved !== false;
  if (state.ownFolder !== false && state.stories.some((s) => !s.startsWith('status=pending'))) ownFolder(folder);
  const written = isoAgo(state.ageMinutes === undefined ? 5 : state.ageMinutes * 60);
  fs.writeFileSync(path.join(dir, 'feature-state.md'), [
    '# Feature state - F1', '', 'feature: F1', 'title: Usage billing', `plan-approved: ${approved ? 'yes' : 'no'}`, 'base: main',
    'feature-branch: feature/F1-x', `phase: ${state.phase ?? 'coding'}`, `updated: ${written}`, 'gate-shown: yes', '', '## Stories', '',
    ...state.stories.map((rest, i) => `story ${SIDS[i]}: ${rest.replace(/^status=(\S+)/, `status=$1 title=${TITLES[i]}`)} blockers= attempts=1`), '',
  ].join('\n'));
  const log = [`event=phase phase=${state.phase ?? 'coding'} detail="sample"`, ...(state.log ?? [])];
  fs.writeFileSync(path.join(dir, 'progress.log'), log.map((l) => `[harness] ts=${written} feature=F1 ${l}\n`).join(''));
  if (state.checks !== undefined) {
    fs.mkdirSync(path.join(dir, 'review'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'review', 'status.log'),
      CHECKS.slice(0, state.checks).map((c) => `check=${c} findings=0 result=clean updated=${isoAgo(5)}\n`).join(''));
  }
  if (state.question !== undefined) {
    fs.writeFileSync(path.join(dir, 'questions.json'), JSON.stringify([
      { id: 'pause-1', text: state.question, answer: null, options: [option('a', true), option('b', false)] },
    ]));
  }
}

export interface Step {
  readonly agent: string;
  readonly agentId?: string;
  readonly story?: string | null;
  readonly step?: string | null;
  readonly secondsAgo: number;
  // The id of the run that saved it.
  readonly run?: string;
}

// steps.jsonl, one record a line, oldest first as the worker appends them.
export function writeSteps(folder: string, steps: readonly Step[]): void {
  const lines = steps.map((s, i) => JSON.stringify({
    v: 1, n: i + 1, ts: isoAgo(s.secondsAgo), run: s.run ?? 'run-1', agent: s.agent,
    agentId: s.agent === 'orchestrator' ? null : (s.agentId ?? `${s.agent}-1`), story: s.story ?? null, step: s.step ?? null,
    kind: 'tool', tool: 'Bash', input: { command: 'npm test' }, result: 'ok', trimmed: false, isError: false, files: [],
    thinking: null, ms: 10,
  }));
  fs.writeFileSync(path.join(featureDir(folder), 'steps.jsonl'), lines.map((l) => `${l}\n`).join(''));
}
