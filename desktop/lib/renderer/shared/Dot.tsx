// The status dot of DESIGN.md §2. Its shape or motion goes with a word, never colour alone.
export type Status = 'needs' | 'working' | 'stuck' | 'pr' | 'waiting' | 'done';

// The motion classes are tokens.css's.
const MOTION: Partial<Record<Status, string>> = { needs: 'ask', working: 'live' };

interface DotProps {
  readonly status: Status;
  readonly word: string;
  // Without the status's motion: for something that happened, not something that is so now.
  readonly still?: boolean;
}

export function Dot({ status, word, still = false }: DotProps) {
  return (
    <>
      <span className={['dot', `dot-${status}`, still ? undefined : MOTION[status]].filter(Boolean).join(' ')} aria-hidden="true" />
      <span className="sr-only">{word}</span>
    </>
  );
}
