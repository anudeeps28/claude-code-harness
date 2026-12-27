// A button that does something: one press sends the worker one request, the button is off until the answer, and a
// refusal stands beside it in the worker's words, and goes to the app's log. Off, it keeps the keyboard: it is only
// marked so and its presses are ignored.
import { createContext, useContext, useRef, useState } from 'react';
import { type Board, createWorkerClient } from '../../worker-client/index.js';
import { printPageError } from '../page-errors.js';
import { Button } from './Button.js';
import { keyOf } from './shown.js';

export interface ButtonsContext {
  // The worker's, while the window says it is connected.
  readonly address?: string | undefined;
  // `<project>/<fid>` of each Feature a terminal session is building now, which no button here can pause.
  readonly inTerminal: ReadonlySet<string>;
  // `<project>/<fid>` of each Feature with a Needs you card, which alone has its buttons then.
  readonly needing: ReadonlySet<string>;
}

export const Buttons = createContext<ButtonsContext>({ inTerminal: new Set(), needing: new Set() });

export function buttonsFor(address: string | undefined, board: Board | undefined): ButtonsContext {
  // A terminal build that is at work is in Running and not quiet: the worker marks one `stale` after 30 minutes.
  const atWork = board?.columns.running.filter((card) => card.readOnly && card.stale !== true) ?? [];
  return { address, inTerminal: new Set(atWork.map(keyOf)), needing: new Set(board?.columns.needsYou.map(keyOf)) };
}

// `action` is the last part of the worker's route for that Feature.
export const routeOf = (project: string, fid: string, action: string): string =>
  `/api/features/${encodeURIComponent(project)}/${encodeURIComponent(fid)}/${action}`;

const NO_ANSWER = 'No answer yet. Look at the card again before you press once more.';

export interface ActionButtonProps {
  readonly label: string;
  readonly path: string;
  readonly className: string;
}

export function ActionButton({ label, path, className }: ActionButtonProps) {
  const { address } = useContext(Buttons);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string>();
  // Also holds a second press that comes before the button is drawn as off.
  const busy = useRef(false);
  const press = async (): Promise<void> => {
    if (address === undefined || busy.current) return;
    busy.current = true;
    setSending(true);
    setProblem(undefined);
    const answer = await createWorkerClient(address).post(path);
    busy.current = false;
    setSending(false);
    if (answer.ok) return;
    // With no answer there are no words of the worker's to show; what happened goes to the log.
    setProblem(answer.status === 0 ? NO_ANSWER : answer.message);
    printPageError(new Error(`a button's request was not done (status ${answer.status}): ${answer.message}`));
  };
  return (
    <>
      <Button className={className} aria-disabled={sending || address === undefined} onClick={() => void press()}>{label}</Button>
      {problem !== undefined && <span className="action-problem" role="alert">{problem}</span>}
    </>
  );
}
