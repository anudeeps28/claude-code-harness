// The Board screen: the title row, what needs you, the four columns (prototype lines 202-291) and the Parked row.
import { useState } from 'react';
import type { Board as BoardData } from '../../worker-client/index.js';
import { Column } from './Column.js';
import { type ColumnId, shownOn } from '../shared/shown.js';
import { linksOf } from './hover.js';
import { NeedsYou } from './NeedsYou.js';
import { ParkedRow } from './ParkedRow.js';
import { TitleRow } from './TitleRow.js';
import './board.css';

interface ColumnWords {
  readonly id: ColumnId;
  readonly title: string;
  readonly dot: string;
  readonly hint: (slots: BoardData['slots']) => string;
  readonly empty: string;
}

const COLUMNS: readonly ColumnWords[] = [
  {
    id: 'upNext', title: 'Up next', dot: 'dot-waiting', empty: 'Nothing queued.',
    hint: () => 'In order. Hover one to see what it waits on',
  },
  {
    id: 'running', title: 'Running', dot: 'dot-working', empty: 'Nothing running here.',
    hint: ({ inUse, total }) => `${inUse} of ${total} slots in use. One story at a time inside each`,
  },
  {
    id: 'inPr', title: 'In PR', dot: 'dot-pr', empty: 'No open PRs.',
    hint: () => 'Checked every 5 min until you merge',
  },
  {
    id: 'merged', title: 'Merged', dot: 'dot-done', empty: 'Nothing merged today.',
    hint: () => 'Moves to Completed after a day',
  },
];

export function Board({ board, scope }: { readonly board: BoardData; readonly scope: string | null }) {
  const [hovered, setHovered] = useState<string | null>(null);
  const shown = shownOn(board, scope);
  const linkOf = linksOf(COLUMNS.flatMap(({ id }) => shown.columns[id]), hovered);
  return (
    <div className="board">
      <TitleRow scope={shown.scope} counts={shown.counts} />
      <NeedsYou cards={shown.needs} />
      <section className="columns" aria-label="Board">
        {COLUMNS.map(({ id, hint, ...words }) => (
          <Column
            key={id}
            {...words}
            hint={hint(board.slots)}
            cards={shown.columns[id]}
            linkOf={linkOf}
            onPoint={setHovered}
          />
        ))}
      </section>
      <ParkedRow cards={shown.parked} />
    </div>
  );
}
