// One decision that waits for you, read-only: answering and opening are later stories.
import type { BoardCard, NeedKind } from '../../worker-client/index.js';
import { Dot } from '../shared/Dot.js';
import { NotYet } from '../shared/NotYet.js';
import { dotOf } from './dots.js';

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

// The answers a question offers, then what can be done about this kind of need.
function Actions({ need }: { readonly need: NonNullable<BoardCard['need']> }) {
  const kind = KINDS[need.kind] ?? KINDS.question;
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
      {kind.actions.map((action) => (
        <NotYet key={action.label} className={['need-button', action.className].filter(Boolean).join(' ')}>
          {action.label}
        </NotYet>
      ))}
    </div>
  );
}

// A card the worker says needs you, without saying what for, still shows with its line.
export function NeedCard({ card }: { readonly card: BoardCard }) {
  const { need } = card;
  const { status, word } = dotOf(card.dot);
  return (
    <article className={need === null ? 'need' : `need need-${need.kind}`}>
      <div className="need-head">
        <Dot status={status} word={word} />
        <span className="need-kind">{need === null ? 'Needs you' : (KINDS[need.kind] ?? KINDS.question).name}</span>
        <span className="need-project">{card.project}</span>
      </div>
      <NotYet className="need-name">{card.title}</NotYet>
      {need?.kind === 'question' && <span className="need-ask">{need.text}</span>}
      <p className="need-body">{need === null ? card.line : need.body}</p>
      {need !== null && <Actions need={need} />}
    </article>
  );
}
