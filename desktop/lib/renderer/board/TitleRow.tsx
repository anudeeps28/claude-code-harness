// What is shown, and how much of it is where.
import type { Counts } from '../../worker-client/index.js';

export function TitleRow({ scope, counts }: { readonly scope: string | null; readonly counts: Counts }) {
  const parked = counts.parked === undefined || counts.parked === 0 ? '' : ` · ${counts.parked} parked`;
  const summary = `${counts.running} running · ${counts.needsYou} need you · ${counts.upNext} up next · ${counts.inPr} in PR${parked}`;
  return (
    <div className="title-row">
      <h1>{scope ?? 'All projects'}</h1>
      <p className="num">{summary}</p>
    </div>
  );
}
