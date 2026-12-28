// The Session tab: the run's steps under story dividers, what it says and does now, the to-do list of the story
// being built and what it asks (prototype lines 574-636).
import { useMemo } from 'react';
import type { BoardCard, FeatureDetail } from '../../worker-client/index.js';
import { AskCard } from './AskCard.js';
import { liveLine } from './live-line.js';
import { StepList } from './StepList.js';
import { RunningRow } from './StepRow.js';
import { ORCHESTRATOR, type RunSteps, typingShown } from './step-store.js';
import { TerminalEvents } from './TerminalEvents.js';
import { TodoList } from './TodoList.js';
import { useStepWindow } from './useStepWindow.js';

const IN_TERMINAL = 'This run was started in a terminal, so its steps are not saved.';
const NEWEST_IN_TERMINAL = 'The newest steps are not saved: the run was carried on in a terminal.';
// A run of the worker's saves its last step after the last line of its log: only a later event is a terminal's work.
const LATER_MS = 60_000;

function newestUnsaved({ readOnly, activity = [] }: FeatureDetail, { steps }: RunSteps): boolean {
  const saved = steps[steps.length - 1];
  const event = activity[activity.length - 1];
  return readOnly && saved !== undefined && event !== undefined && Date.parse(event.ts) - Date.parse(saved.ts) > LATER_MS;
}

export function StepsNotes({ run }: { readonly run: RunSteps }) {
  if (run.problem !== undefined) {
    return <p className="run-note" role="alert">The steps of this run cannot be read. Trying again. {run.problem}</p>;
  }
  return run.loaded ? null : <p className="run-note">Loading steps …</p>;
}

function NoSteps({ detail }: { readonly detail: FeatureDetail }) {
  return (
    <>
      <p className="run-note">{detail.readOnly ? IN_TERMINAL : 'No step is saved yet.'}</p>
      <TerminalEvents events={detail.activity ?? []} stories={detail.stories} />
    </>
  );
}

export interface SessionProps {
  readonly card: BoardCard | null;
  readonly detail: FeatureDetail;
  readonly run: RunSteps;
}

export function Session({ card, detail, run }: SessionProps) {
  // A sub-agent's words are its report to the orchestrator: they are in its own view.
  const shown = useMemo(() => run.steps.filter((s) => s.kind !== 'message' || s.agent === ORCHESTRATOR), [run.steps]);
  const view = useStepWindow(shown.length);
  const atEnd = view.end === shown.length;
  const typing = typingShown(run);
  const live = liveLine(card, detail);
  return (
    <>
      <StepsNotes run={run} />
      {run.loaded && run.steps.length === 0 && <NoSteps detail={detail} />}
      <StepList steps={shown} stories={detail.stories} view={view} />
      {atEnd && run.pending.map((call) => <RunningRow key={call.callId} call={call} />)}
      {atEnd && typing !== '' && (
        <p className="said">{typing}{run.typing?.done === false && <span className="caret" aria-hidden="true" />}</p>
      )}
      {newestUnsaved(detail, run) && <p className="run-note">{NEWEST_IN_TERMINAL}</p>}
      {detail.todo !== null && detail.todo !== undefined && <TodoList todo={detail.todo} />}
      <AskCard card={card} />
      {live !== null && (
        <p className="live-line">
          {live.moving && <span className="live-dot live" aria-hidden="true" />}
          {live.words}
        </p>
      )}
    </>
  );
}
