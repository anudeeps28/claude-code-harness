// The Changes tab: one row for each file of the branch with its counts, which opens to its diff (prototype lines
// 638-646).
import { useMemo, useState } from 'react';
import type { FeatureChanges, FeatureDetail } from '../../worker-client/index.js';
import { Button } from '../shared/Button.js';
import { ChevronIcon } from '../shared/icons.js';
import { bare, isBinary, sectionsOf } from './diff-files.js';
import { FileDiff } from './FileDiff.js';

type BranchFile = FeatureChanges['files'][number];

interface FileRowProps {
  readonly file: BranchFile;
  readonly section: string | undefined;
  // The cut of the patch fell inside this file's section.
  readonly cut: boolean;
}

// git's numstat has no counts for a binary file, and the worker gives 0: the patch says which it is. With the
// section cut off, in part or whole, 0 and 0 may be either, so neither is said.
function Counts({ file, section, cut }: FileRowProps) {
  if (section !== undefined && isBinary(section)) return <span className="file-binary">binary</span>;
  if ((section === undefined || cut) && file.added === 0 && file.removed === 0) return null;
  return (
    <>
      <span className="file-added">+{file.added}</span>
      <span className="file-removed">−{file.removed}</span>
    </>
  );
}

function FileRow({ file, section, cut }: FileRowProps) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <Button className="file-row num" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronIcon />
        <span className="file-path" title={file.path}>{file.path}</span>
        <Counts file={file} section={section} cut={cut} />
      </Button>
      {open && (section === undefined
        ? <p className="diff-note">The diff of this file is not in the patch, which was cut.</p>
        : <FileDiff section={section} />)}
    </li>
  );
}

export function Warnings({ warnings }: { readonly warnings: readonly string[] }) {
  return <>{warnings.map((warning) => <p key={warning} className="run-note">{warning}</p>)}</>;
}

export function Changes({ detail: { changes, warnings } }: { readonly detail: FeatureDetail }) {
  const patch = changes?.patch ?? '';
  const sections = useMemo(() => sectionsOf(patch), [patch]);
  if (changes === null) {
    return (
      <>
        <p className="run-note">There are no changes to show.</p>
        <Warnings warnings={warnings} />
      </>
    );
  }
  const row = (file: BranchFile) => {
    const section = sections.get(bare(file.path));
    const cut = changes.truncated && section !== undefined && patch.endsWith(section);
    return <FileRow key={file.path} file={file} section={section} cut={cut} />;
  };
  return (
    <>
      {changes.truncated &&<p className="run-note">The diff was cut at 1 MB, so not all of it is shown here.</p>}
      {changes.files.length === 0 ? <p className="run-note">The branch changes no file yet.</p> : (
        <ul className="files" aria-label="Changed files">
          {changes.files.map(row)}
        </ul>
      )}
    </>
  );
}
