// The status dot of DESIGN.md §2. Its shape or motion goes with a word, never colour alone.
export type Status = 'needs' | 'working' | 'stuck' | 'pr' | 'waiting' | 'done';

// The motion classes are tokens.css's.
const MOTION: Partial<Record<Status, string>> = { needs: 'ask', working: 'live' };

export function Dot({ status, word }: { readonly status: Status; readonly word: string }) {
  return (
    <>
      <span className={['dot', `dot-${status}`, MOTION[status]].filter(Boolean).join(' ')} aria-hidden="true" />
      <span className="sr-only">{word}</span>
    </>
  );
}
