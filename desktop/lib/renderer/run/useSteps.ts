// The steps of the Feature on the run screen: all pages of them once, then each one the stream tells of. What was
// saved while no stream was open is read from where the steps held end, never from the start again.
import { useEffect, useRef, useState } from 'react';
import { asStepPage, createWorkerClient, openRunStream, type StepRecord, stepsPath, type WorkerClient } from '../../worker-client/index.js';
import { printPageError } from '../page-errors.js';
import { createAsker } from '../shared/asker.js';
import { addSteps, afterNews, dropped, NO_STEPS, type RunSteps } from './step-store.js';

interface Read {
  readonly steps: readonly StepRecord[];
  // Every step up to this number has been read.
  readonly upTo: number;
  readonly problem?: string;
}

// The pages after `after`, up to the last one or the first that fails.
async function readFrom(client: WorkerClient, project: string, fid: string, after: number): Promise<Read> {
  const pages: (readonly StepRecord[])[] = [];
  let upTo = after;
  for (;;) {
    const answer = await client.getJson(stepsPath(project, fid, upTo));
    const page = answer.ok ? asStepPage(answer.data) : undefined;
    if (page === undefined) {
      const problem = answer.ok ? "the worker's answer is not steps this app understands" : answer.message;
      return { steps: pages.flat(), upTo, problem };
    }
    pages.push(page.steps);
    upTo = page.next ?? page.steps[page.steps.length - 1]?.n ?? upTo;
    if (page.next === null) return { steps: pages.flat(), upTo };
  }
}

const read = (state: RunSteps, { steps, problem }: Read): RunSteps => {
  const { problem: _before, ...held } = addSteps(state, steps);
  return problem === undefined ? { ...held, loaded: true } : { ...held, problem };
};

// `address` is the worker's, only while the window says it is connected.
export function useSteps(address: string | undefined, project: string, fid: string): RunSteps {
  const [state, setState] = useState<RunSteps>(NO_STEPS);
  const upTo = useRef(0);
  useEffect(() => {
    if (address === undefined) return undefined;
    const client = createWorkerClient(address);
    let over = false;
    const asker = createAsker(async () => {
      const found = await readFrom(client, project, fid, upTo.current);
      if (over) return false;
      upTo.current = Math.max(upTo.current, found.upTo);
      setState((now) => read(now, found));
      return found.problem !== undefined;
    });
    asker.request();
    const stream = openRunStream(address, project, fid, {
      onOpen: asker.request,
      onLost: () => {
        setState(dropped);
        asker.request();
      },
      onStep: (step) => {
        if (step.n === upTo.current + 1) upTo.current = step.n;
        else if (step.n > upTo.current + 1) asker.request();
        setState((now) => addSteps(now, [step]));
      },
      onNews: (news) => setState((now) => afterNews(now, news)),
    });
    return () => {
      over = true;
      asker.stop();
      stream.close();
      setState(dropped);
    };
  }, [address, project, fid]);
  useEffect(() => {
    if (state.problem !== undefined) printPageError(new Error(`a feature's steps cannot be read: ${state.problem}`));
  }, [state.problem]);
  return state;
}
