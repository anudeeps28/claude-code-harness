// What a need is called and what can be done about it. Only the answers to "Is it finished?" and Park work; answering the
// rest and opening are later stories. The Board and Focus each give these buttons their own size.
import type { BoardCard, NeedKind } from '../../worker-client/index.js';
import { ActionButton, routeOf } from './ActionButton.js';
import { NotYet } from './NotYet.js';
import { ParkButton } from './ParkButton.js';

type Need = NonNullable<BoardCard['need']>;

interface Action {
  readonly label: string;
  readonly className?: string;
  // It parks the Feature; the other actions are of later stories.
  readonly parks?: boolean;
}

const KINDS: Readonly<Record<NeedKind, { readonly name: string; readonly actions: readonly Action[] }>> = {
  question: { name: 'Question', actions: [{ label: 'Open chat' }] },
  planGate: { name: 'Plan gate', actions: [{ label: 'Review the plan', className: 'primary-amber' }] },
  stuck: {
    name: 'Stuck',
    actions: [{ label: 'I added it · retry', className: 'primary' }, { label: 'Park it, free the slot', parks: true }, { label: 'Open' }],
  },
  finished: { name: 'Is it finished?', actions: [] },
  waiting: { name: 'Waiting on you', actions: [{ label: 'Open' }] },
};

const kindOf = (need: Need) => KINDS[need.kind] ?? KINDS.question;

// A card the worker says needs you, without saying what for, still has a name for it.
export const kindName = (need: BoardCard['need']): string => (need === null ? 'Needs you' : kindOf(need).name);

type Answer = Need['answers'][number];

const words = ({ label, recommended }: Answer): string => (recommended ? `${label} · recommended` : label);

// An answer to "Is it finished?" goes to the worker, naming the question that was on the card.
function answerButton({ project, fid }: BoardCard, need: Need, answer: Answer) {
  if (need.kind !== 'finished') return <NotYet key={answer.id} className="need-button">{words(answer)}</NotYet>;
  const route = `${answer.id === 'yes' ? 'finished' : 'more'}?need=${encodeURIComponent(need.ids?.[0] ?? '')}`;
  return <ActionButton key={answer.id} className="need-button" label={words(answer)} path={routeOf(project, fid, route)} />;
}

function actionButton(card: BoardCard, { label, className, parks }: Action) {
  const classes = ['need-button', className].filter(Boolean).join(' ');
  if (parks) return <ParkButton key={label} card={card} label={label} className={classes} />;
  return <NotYet key={label} className={classes}>{label}</NotYet>;
}

// The answers a question offers, then what can be done about this kind of need.
export function NeedActions({ card, need }: { readonly card: BoardCard; readonly need: Need }) {
  return (
    <div className="need-actions">
      {need.answers.length > 0 && (
        <div className="need-answers" role="group" aria-label="Answers">
          {need.answers.map((answer) => answerButton(card, need, answer))}
        </div>
      )}
      {kindOf(need).actions.map((action) => actionButton(card, action))}
    </div>
  );
}
