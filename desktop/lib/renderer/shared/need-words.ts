// The words of a need that the Board, Focus and the run screen say alike.
import type { BoardCard } from '../../worker-client/index.js';

type Answer = NonNullable<BoardCard['need']>['answers'][number];

export const answerWords = ({ label, recommended }: Answer): string => (recommended ? `${label} · recommended` : label);

// What a stuck story's first button says.
export const RETRY = 'I added it · retry';
