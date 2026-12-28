// The diff of one file: each hunk's lines, added, removed and kept drawn apart. Every line is shown as text.
import type parseDiff from 'parse-diff';
import { useMemo, useState } from 'react';
import { Button } from '../shared/Button.js';
import { readSection } from './diff-files.js';

// A file of a 1 MB patch can have tens of thousands of lines.
const STRETCH = 2000;

const SIGNS = { add: '+', del: '−', normal: ' ' } as const;

// git's "\ No newline at end of file" is about the line above it: a note, not a line of the file.
function lineOf({ type, content }: parseDiff.Change) {
  return content.startsWith('\\') ? { kind: 'eof' as const, text: content.slice(2) } : { kind: type, text: content.slice(1) };
}

export function FileDiff({ section }: { readonly section: string }) {
  const { binary, chunks } = useMemo(() => readSection(section), [section]);
  const lines = useMemo(() => chunks.flatMap((chunk) => [
    { kind: 'hunk' as const, text: chunk.content },
    ...chunk.changes.map(lineOf),
  ]), [chunks]);
  const [most, setMost] = useState(STRETCH);
  if (binary) return <p className="diff-note">Binary file: there are no lines to show.</p>;
  if (lines.length === 0) return <p className="diff-note">No line of this file changed.</p>;
  return (
    <div className="diff">
      {lines.slice(0, most).map((line, at) => (
        <div key={at} className={`diff-line diff-${line.kind}`}>
          {line.kind !== 'hunk' && line.kind !== 'eof' && <span className="diff-sign">{SIGNS[line.kind]}</span>}
          <span className="diff-text">{line.text}</span>
        </div>
      ))}
      {lines.length > most && (
        <Button className="steps-more" onClick={() => setMost(most + STRETCH)}>Show more lines</Button>
      )}
    </div>
  );
}
