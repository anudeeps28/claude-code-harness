// The drawn stretch of some steps under story dividers, with the way to the ones before and after it.
import { Fragment } from 'react';
import type { FeatureStory, StepRecord } from '../../worker-client/index.js';
import { Button } from '../shared/Button.js';
import { Divider, storyName } from './dividers.js';
import { StepRow } from './StepRow.js';
import type { StepWindow } from './useStepWindow.js';

export interface StepListProps {
  readonly steps: readonly StepRecord[];
  readonly stories: readonly FeatureStory[];
  readonly view: StepWindow;
  // With it, what the agent was thinking stands above each step.
  readonly thinking?: boolean;
}

// The story of the newest step before `at` that has one.
function storyBefore(steps: readonly StepRecord[], at: number): string | null {
  for (let i = at - 1; i >= 0; i -= 1) {
    const story = steps[i]?.story;
    if (typeof story === 'string') return story;
  }
  return null;
}

export function StepList({ steps, stories, view: { start, end, list, earlier, later }, thinking = false }: StepListProps) {
  let story = storyBefore(steps, start);
  return (
    <>
      {start > 0 && <Button className="steps-more" onClick={earlier}>Show earlier steps</Button>}
      <div ref={list} className="steps">
        {steps.slice(start, end).map((step) => {
          const begins = typeof step.story === 'string' && step.story !== story;
          if (begins) story = step.story;
          return (
            <Fragment key={step.n}>
              {begins && <Divider name={storyName(stories, step.story as string)} ts={step.ts} />}
              {thinking && step.thinking !== null && step.thinking !== undefined && <p className="said">{step.thinking}</p>}
              <StepRow step={step} />
            </Fragment>
          );
        })}
      </div>
      {end < steps.length && <Button className="steps-more" onClick={later}>Show later steps</Button>}
    </>
  );
}
