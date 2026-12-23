// What a need is called and what can be done about it, read-only: answering and opening are later stories.
// The Board and Focus each give these buttons their own size.
import type { BoardCard, NeedKind } from '../../worker-client/index.js';
import { NotYet } from './NotYet.js';

type Need = NonNullable<BoardCard['need']>;

interface Action {
  readonly label: string;
  readonly className?: string;
}

const KINDS: Readonly<Record<NeedKind, { readonly name: string; readonly actions: readonly Action[] }>> = {
  question: { name: 'Question', actions: [{ label: 'Open chat' }] },
  planGate: { name: 'Plan gate', actions: [{ label: 'Review the plan', className: 'primary-amber' }] },
  stuck: {
    name: 'Stuck',
    actions: [{ label: 'I added it · retry', className: 'primary' }, { label: 'Park it, free the slot' }, { label: 'Open' }],
  },
};

const kindOf = (need: Need) => KINDS[need.kind] ?? KINDS.question;

// A card the worker says needs you, without saying what for, still has a name for it.
export const kindName = (need: BoardCard['need']): string => (need === null ? 'Needs you' : kindOf(need).name);

// The answers a question offers, then what can be done about this kind of need.
export function NeedActions({ need }: { readonly need: Need }) {
  return (
    <div className="need-actions">
      {need.answers.length > 0 && (
        <div className="need-answers" role="group" aria-label="Answers">
          {need.answers.map((answer) => (
            <NotYet key={answer.id} className="need-button">
              {answer.recommended ? `${answer.label} · recommended` : answer.label}
            </NotYet>
          ))}
        </div>
      )}
      {kindOf(need).actions.map((action) => (
        <NotYet key={action.label} className={['need-button', action.className].filter(Boolean).join(' ')}>
          {action.label}
        </NotYet>
      ))}
    </div>
  );
}
