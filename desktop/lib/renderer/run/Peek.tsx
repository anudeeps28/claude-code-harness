// One sub-agent's steps, read only: what it was thinking, then each call, the running one last (prototype lines
// 575-582 and 2334-2356).
import { useMemo } from 'react';
import type { AgentRow, FeatureDetail } from '../../worker-client/index.js';
import { Button } from '../shared/Button.js';
import { EyeIcon } from '../shared/icons.js';
import { StepsNotes } from './Session.js';
import { StepList } from './StepList.js';
import { RunningRow } from './StepRow.js';
import type { RunSteps } from './step-store.js';
import { useStepWindow } from './useStepWindow.js';

const ROLES: Readonly<Record<string, string>> = {
  'story-builder': 'Writes the tests, then the code',
  'suite-runner': 'Runs the tests',
  'story-reviewer': 'Two reviewers read each change',
};

export interface PeekProps {
  readonly row: AgentRow;
  readonly detail: FeatureDetail;
  readonly run: RunSteps;
  readonly onBack: () => void;
}

function Banner({ row, onBack }: Pick<PeekProps, 'row' | 'onBack'>) {
  return (
    <div className="peek-banner">
      <EyeIcon />
      <span className="peek-words">
        Peeking at <strong>{row.name}</strong> · view only. {ROLES[row.agent] ?? 'A sub-agent of this run'}.
      </span>
      <Button className="peek-back" onClick={onBack}>Back to orchestrator</Button>
    </div>
  );
}

function Nothing({ row, run }: Pick<PeekProps, 'row' | 'run'>) {
  if (run.steps.length === 0) {
    return <p className="said">This run has no saved steps, so there is nothing to show of {row.name}.</p>;
  }
  return (
    <p className="said">
      {row.name} hasn’t done anything in this run yet. Its steps show up here as soon as the orchestrator hands it work.
    </p>
  );
}

export function Peek({ row, detail, run, onBack }: PeekProps) {
  const own = useMemo(() => run.steps.filter((step) => step.agent === row.agent), [run.steps, row.agent]);
  const running = run.pending.filter((call) => call.agent === row.agent);
  const view = useStepWindow(own.length);
  return (
    <>
      <Banner row={row} onBack={onBack} />
      <StepsNotes run={run} />
      {run.loaded && own.length === 0 && running.length === 0 && <Nothing row={row} run={run} />}
      <StepList steps={own} stories={detail.stories} view={view} thinking />
      {view.end === own.length && running.map((call) => <RunningRow key={call.callId} call={call} />)}
    </>
  );
}
