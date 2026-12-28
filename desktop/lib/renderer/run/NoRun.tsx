// A Feature with no run says so, and why, in the worker's words.
import type { BoardCard, FeatureDetail } from '../../worker-client/index.js';

const MOVED: ReadonlySet<string> = new Set(['committed', 'running', 'stuck', 'skipped']);

// Nothing of it has run: the worker has no files of it, or it waits at its plan gate or in Up next with no story begun.
export function hasNoRun(card: BoardCard | null, detail: FeatureDetail | undefined, absent: boolean): boolean {
  if (absent) return true;
  if (detail === undefined || card === null) return false;
  const waits = card.need?.kind === 'planGate' || card.lane === 'upNext';
  return waits && !detail.stories.some((story) => MOVED.has(story.status));
}

const sentence = (words: string): string => (words === '' || /[.!?]$/.test(words) ? words : `${words}.`);

// `absent`: the worker has no folder of it, which a Feature in Up next need not have yet.
export function NoRun({ card, absent }: { readonly card: BoardCard | null; readonly absent: boolean }) {
  if (card === null) {
    return <p className="run-note">This feature is not there any more: its folder or its project has gone.</p>;
  }
  if (card.need?.kind === 'planGate') return <p className="run-note">Its plan is ready for you.</p>;
  const why = absent && card.lane !== 'upNext' ? 'The worker has no folder of this feature.' : 'Not started.';
  return <p className="run-note">{why} {sentence(card.line)}</p>;
}
