// The feature line: plan gate, each story, the review panel, Prove it and the PR (prototype lines 540-547). Each
// state has its own shape or word, never a colour alone.
import type { LineEntry, LineState } from '../../worker-client/index.js';

const WORDS: Readonly<Record<LineState, string>> = {
  done: 'done', ask: 'needs you', live: 'in progress', stuck: 'stuck', pr: 'PR open', todo: 'to do', gate: 'later',
};

function Entry({ entry, last }: { readonly entry: LineEntry; readonly last: boolean }) {
  return (
    <li className={`line-entry line-${entry.state}`}>
      <span className="line-rail" aria-hidden="true">
        <span className="line-mark" />
        {!last && <span className="line-wire" />}
      </span>
      <span className="line-words">
        <span className="sr-only">{WORDS[entry.state]}: </span>
        <span className="line-label">{entry.label}</span>
        <span className="line-sub num">{entry.sub}</span>
      </span>
    </li>
  );
}

export function FeatureLine({ entries }: { readonly entries: readonly LineEntry[] }) {
  return (
    <ol className="line">
      {entries.map((entry, at) => <Entry key={entry.key} entry={entry} last={at === entries.length - 1} />)}
    </ol>
  );
}
