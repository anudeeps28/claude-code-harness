// The open question, stuck story or wait, in the session (prototype lines 618-626). It is answered from here in a
// later Feature.
import type { BoardCard } from '../../worker-client/index.js';
import { answerWords, RETRY } from '../shared/need-words.js';
import { NotYet } from '../shared/NotYet.js';

// The needs that are shown here, each with its heading. No heading says what the run bar's pill already does.
const HEADINGS: Readonly<Record<string, string>> = {
  question: 'Question', stuck: 'Stuck story', waiting: 'The run waits for you',
};
const STUCK_ACTIONS = [RETRY, 'Park it'];

type Need = NonNullable<BoardCard['need']>;

function labelsOf({ kind, answers }: Need): readonly string[] {
  const offered = answers.map(answerWords);
  return kind === 'stuck' ? [...offered, ...STUCK_ACTIONS] : offered;
}

export function AskCard({ card }: { readonly card: BoardCard | null }) {
  const need = card?.need ?? null;
  const heading = need === null ? undefined : HEADINGS[need.kind];
  if (need === null || heading === undefined) return null;
  const labels = labelsOf(need);
  return (
    <section className={`ask-card ask-card-${need.kind === 'stuck' ? 'stuck' : 'ask'}`} aria-label={heading}>
      <h2><span className="ask-dot" aria-hidden="true" />{heading}</h2>
      <p>{need.text}</p>
      {need.body !== '' && need.body !== need.text && <p className="ask-body">{need.body}</p>}
      {labels.length > 0 && (
        <div className="ask-actions">
          {labels.map((label) => <NotYet key={label} className="ask-button">{label}</NotYet>)}
        </div>
      )}
    </section>
  );
}
