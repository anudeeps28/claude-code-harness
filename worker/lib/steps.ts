// Turns a run's events into step records: one per tool call and per message, saved in the order they finish.
import path from 'node:path';
import type { ToolEffect } from './agents/adapter.js';
import type { RunEvent } from './agents/events.js';
import { watchFolder } from './changed-files.js';
import type { FolderWatch } from './changed-files.js';
import { workFolder } from './detail.js';
import { checkedFolder, readFeatureText } from './feature-file.js';
import type { Project } from './projects.js';
import { readFeatureState } from './readers/feature-state.js';
import { runKey } from './runs-file.js';
import { draftOf } from './step-record.js';
import type { StepContent, StepOrigin, StepRecord } from './step-record.js';
import { appendStep } from './steps-file.js';

export type EffectOf = (tool: string, input: unknown) => ToolEffect;

export interface Steps {
  // Takes every event of one run.
  forRun(project: Project, fid: string, effectOf: EffectOf): (event: RunEvent) => void;
  // Settles once every record taken so far is saved or refused.
  drain(): Promise<void>;
}

interface Call {
  readonly event: RunEvent;
  readonly tool: string;
  readonly input: unknown;
  readonly thinking: string | null;
  readonly startedAt: number;
  readonly effect: ToolEffect;
}

interface Moment {
  readonly story: string | null;
  readonly step: string | null;
  readonly worktree: string;
}

// The running story, its saved step and the Feature worktree, as feature-state.md says now.
function momentOf(projectDir: string, fid: string): Moment {
  const folder = checkedFolder(projectDir, 'features', fid);
  const text = folder.dir === null ? null : readFeatureText(path.join(folder.dir, 'feature-state.md'), 'feature-state.md').text;
  const state = readFeatureState(text ?? '');
  const running = state.stories.find((s) => s.status === 'running');
  return { story: running?.sid ?? null, step: running?.step ?? null, worktree: state.header['feature-worktree'] ?? '' };
}

interface Ending {
  readonly answered: boolean;
  readonly isError: boolean;
}

// The paths the step changed. Asks `watch` before its first await, so that looks are taken in the order steps end.
async function filesOf(call: Call, watch: FolderWatch, { answered, isError }: Ending): Promise<readonly string[]> {
  if (call.effect.kind === 'shell') return watch.changed();
  if (call.effect.kind === 'writes' && answered && !isError) return watch.wrote(call.effect.paths);
  if (answered) await watch.refresh();
  return [];
}

type Save = (origin: StepOrigin, content: () => Promise<StepContent>) => void;

function originOf(projectDir: string, fid: string, event: RunEvent): StepOrigin {
  const { story, step } = momentOf(projectDir, fid);
  return { ts: new Date().toISOString(), run: event.run, agent: event.agent, agentId: event.agentId ?? null, story, step };
}

interface Thoughts {
  add(event: RunEvent, text: string): void;
  // What the event's agent has thought since its last step, which is then forgotten.
  take(event: RunEvent): string | null;
}

function createThoughts(): Thoughts {
  const thoughts = new Map<string, string>();
  const agentOf = (event: RunEvent): string => event.agentId ?? event.agent;
  return {
    add: (event, text) => {
      const earlier = thoughts.get(agentOf(event));
      thoughts.set(agentOf(event), earlier === undefined ? text : `${earlier}\n${text}`);
    },
    take: (event) => {
      const thought = thoughts.get(agentOf(event)) ?? null;
      thoughts.delete(agentOf(event));
      return thought;
    },
  };
}

// What one run has begun and not yet finished.
function createRun(projectDir: string, fid: string, effectOf: EffectOf, save: Save): (event: RunEvent) => void {
  const calls = new Map<string, Call>();
  const thoughts = createThoughts();
  // Looked at now, at the run's start: a command may be over before its line is read.
  const watch = watchFolder(() => workFolder(projectDir, momentOf(projectDir, fid).worktree));
  watch.ensure();

  const begin = (event: RunEvent & { readonly kind: 'tool-call' }): void => {
    const effect = effectOf(event.tool, event.input);
    if (effect.kind === 'shell') watch.began();
    const call = { event, tool: event.tool, input: event.input, thinking: thoughts.take(event), startedAt: Date.now(), effect };
    calls.set(event.callId, call);
  };

  const end = (callId: string, result: unknown, isError: boolean): void => {
    const call = calls.get(callId);
    if (call === undefined) return;
    calls.delete(callId);
    const ms = Date.now() - call.startedAt;
    const answered = result !== null;
    // Started now, not when the records before this one are saved: the folder is compared as it is at this moment.
    const files = filesOf(call, watch, { answered, isError }).catch((error: unknown) => {
      console.warn(`steps: the files changed by a ${call.tool} step of ${fid} are not known: ${(error as Error).message}`);
      return [];
    });
    const { tool, input, thinking } = call;
    save(originOf(projectDir, fid, call.event), async () => ({ kind: 'tool', tool, input, result, isError, files: await files, thinking, ms }));
  };

  const message = (event: RunEvent, text: string): void => {
    const content: StepContent = { kind: 'message', tool: null, input: null, result: text, isError: false, files: [], thinking: thoughts.take(event), ms: 0 };
    const looked = watch.settled();
    save(originOf(projectDir, fid, event), async () => {
      await looked;
      return content;
    });
  };

  return (event) => {
    if (event.kind === 'thinking' && !event.partial) thoughts.add(event, event.text);
    else if (event.kind === 'text' && !event.partial && event.text !== '') message(event, event.text);
    else if (event.kind === 'tool-call') begin(event);
    else if (event.kind === 'tool-result') end(event.callId, event.result ?? '', event.isError);
    else if (event.kind === 'ended') for (const callId of [...calls.keys()]) end(callId, null, false);
  };
}

// `saved` is told of each record once it is in the file.
export function createSteps(saved: (project: string, fid: string, record: StepRecord) => void): Steps {
  // One writer per Feature: each record waits for the one before.
  const queues = new Map<string, Promise<void>>();
  return {
    forRun: (project, fid, effectOf) => {
      const key = runKey(project.id, fid);
      const save: Save = (origin, content) => {
        const next = (queues.get(key) ?? Promise.resolve())
          .then(async () => {
            const record = await appendStep(project.path, fid, draftOf(origin, await content()));
            if (record !== null) saved(project.id, fid, record);
          })
          .catch((error: unknown) => console.warn(`steps: a step of ${key} was not saved: ${(error as Error).message}`));
        queues.set(key, next);
      };
      const take = createRun(project.path, fid, effectOf, save);
      return (event) => {
        try {
          take(event);
        } catch (error) {
          // The history never stops a run.
          console.warn(`steps: an event of ${key} was not recorded: ${(error as Error).message}`);
        }
      };
    },
    drain: async () => void (await Promise.all(queues.values())),
  };
}
