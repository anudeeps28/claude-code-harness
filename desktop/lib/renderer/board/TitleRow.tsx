// What is shown, and how much of it is where.
import type { Counts } from '../../worker-client/index.js';

export function TitleRow({ scope, counts }: { readonly scope: string | null; readonly counts: Counts }) {
  const summary = `${counts.running} running · ${counts.needsYou} need you · ${counts.upNext} up next · ${counts.inPr} in PR`;
  return (
    <div className="title-row">
      <h1>{scope ?? 'All projects'}</h1>
      <p className="num">{summary}</p>
    </div>
  );
}
