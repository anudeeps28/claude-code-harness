// One saved step or running call (prototype lines 597-604): a tool call is a row that opens to its detail, a message
// is the agent's words, drawn as Markdown. What a tool was given and answered is shown as text.
import { memo } from 'react';
import type { StepRecord } from '../../worker-client/index.js';
import { ChevronIcon } from '../shared/icons.js';
import { SafeMarkdown } from '../shared/SafeMarkdown.js';
import { clockOf, firstLine, targetOf, textOf } from './step-text.js';
import type { PendingCall } from './step-store.js';

interface RowProps {
  readonly verb: string;
  readonly target: string;
  readonly result: string;
  readonly time: string;
  readonly failed?: boolean;
  readonly children: React.ReactNode;
}

function ToolRow({ verb, target, result, time, failed = false, children }: RowProps) {
  return (
    <details className="tool">
      <summary className="tool-summary num">
        <ChevronIcon />
        <span className="tool-verb">{verb}</span>
        <span className="tool-target">{target}</span>
        <span className={failed ? 'tool-result tool-failed' : 'tool-result'}>{result}</span>
        <span className="tool-time">{time}</span>
      </summary>
      <div className="tool-body">{children}</div>
    </details>
  );
}

const inputText = (input: unknown): string => {
  const command = (input as { readonly command?: unknown } | null)?.command;
  return typeof command === 'string' ? command : textOf(input);
};

function Detail({ step }: { readonly step: StepRecord }) {
  return (
    <>
      {step.input !== null && <pre>{inputText(step.input)}</pre>}
      {step.result === null ? <p>The run ended before the tool answered.</p> : <pre>{textOf(step.result)}</pre>}
      {(step.files?.length ?? 0) > 0 && <p>Changed: {step.files.join(', ')}</p>}
      {step.trimmed === true && <p>Cut at 8 KB when it was saved.</p>}
    </>
  );
}

export const StepRow = memo(function StepRow({ step }: { readonly step: StepRecord }) {
  if (step.kind === 'message') return <SafeMarkdown className="said said-message" text={textOf(step.result)} keepLines />;
  const answer = step.result === null ? 'no answer' : firstLine(textOf(step.result));
  return (
    <ToolRow
      verb={step.tool ?? step.kind}
      target={targetOf(step.input)}
      result={step.isError && answer === '' ? 'failed' : answer}
      time={clockOf(step.ts)}
      failed={step.isError}
    >
      <Detail step={step} />
    </ToolRow>
  );
});

export function RunningRow({ call }: { readonly call: PendingCall }) {
  return (
    <ToolRow verb={call.tool} target={targetOf(call.input)} result="running" time={clockOf(call.ts)}>
      <pre>{inputText(call.input)}</pre>
    </ToolRow>
  );
}
