// The plan gate: what the detail says of it, which typed answers are in the plan, and ending a planning run there.
import { createHash } from 'node:crypto';
import type { Project } from './projects.js';
import { questionsOf } from './run-questions.js';
import type { Question } from './readers/questions.js';
import { loadFeature } from './board-files.js';
import type { RunEntry } from './runs-file.js';
import { gateReached } from './slots.js';
import { touchesFeature } from './watch.js';
import type { WatchListener } from './watch.js';

export interface GateView {
  readonly shown: boolean;
  readonly approved: boolean;
  readonly unanswered: readonly string[];
  readonly needsRevision: boolean;
  readonly canApprove: boolean;
}

// How long a planning run whose turn goes on is left after the gate was shown, so that its last message is not cut.
const GATE_MS = 60 * 1000;
// Looks this often, for a change the watcher does not report.
const LOOK_MS = 1000;

// The typed text of an answer, or null for an offered option and for none.
function typedOf({ answer }: Question): string | null {
  const custom = (answer as { custom?: unknown } | null)?.custom;
  return typeof custom === 'string' ? custom : null;
}

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');

// By question id, what a planning run that starts now has to work into the plan.
export function typedAnswers(project: Project, fid: string): Readonly<Record<string, string>> {
  return Object.fromEntries(questionsOf(project.path, fid).questions.flatMap((q) => {
    const typed = typedOf(q);
    return typed === null ? [] : [[q.id, hashOf(typed)] as const];
  }));
}

// The ids of the typed answers that are not in the plan: those in it are the ones the last planning run started with,
// unchanged, once that run itself has shown its gate.
export function notInPlan(questions: readonly Question[], shown: boolean, saved: RunEntry | undefined): readonly string[] {
  const itsGate = shown && saved?.kind === 'plan' && (saved.reached === true || saved.state === 'running');
  const worked = itsGate ? (saved.asked ?? {}) : {};
  return questions.flatMap((q) => {
    const typed = typedOf(q);
    return typed === null || (Object.hasOwn(worked, q.id) && worked[q.id] === hashOf(typed)) ? [] : [q.id];
  });
}

export const openIds = (questions: readonly Question[]): readonly string[] =>
  questions.filter((q) => q.answer === null).map((q) => q.id);

// `saved`: the worker's saved run of the Feature.
export function gateOf(project: Project, fid: string, saved: RunEntry | undefined): GateView {
  const header = loadFeature(project.path, project.id, fid).value?.state.header ?? {};
  const shown = header['gate-shown'] === 'yes';
  const approved = header['plan-approved'] === 'yes';
  const { questions } = questionsOf(project.path, fid);
  const unanswered = openIds(questions);
  const needsRevision = !approved && notInPlan(questions, shown, saved).length > 0;
  const canApprove = shown && !approved && unanswered.length === 0 && !needsRevision && saved?.state !== 'running';
  return { shown, approved, unanswered, needsRevision, canApprove };
}

export interface GateWatchOptions {
  readonly project: Project;
  readonly fid: string;
  readonly waitMs?: number | undefined;
  readonly subscribe: (listener: WatchListener) => () => void;
  readonly turnOver: () => boolean;
  readonly end: () => void;
}

export interface GateWatch {
  // Looks at the files again.
  look(): void;
  stop(): void;
}

// Ends a planning run once the turn that showed the gate is over, or a while after the gate was shown.
export function watchGate({ project, fid, waitMs = GATE_MS, subscribe, turnOver, end }: GateWatchOptions): GateWatch {
  let timer: NodeJS.Timeout | undefined;
  let done = false;
  const stop = (): void => {
    done = true;
    clearTimeout(timer);
    clearInterval(interval);
    unsubscribe();
  };
  const fire = (): void => {
    stop();
    end();
  };
  const look = (): void => {
    if (done || !gateReached(project, fid)) return;
    if (turnOver()) return fire();
    timer ??= setTimeout(fire, waitMs).unref();
  };
  const unsubscribe = subscribe(({ project: id, relPath }) => {
    if (id === project.id && touchesFeature(relPath, fid)) look();
  });
  const interval = setInterval(look, LOOK_MS).unref();
  return { look, stop };
}
