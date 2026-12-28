// Above the run: back, the project and the Feature, its status, and the controls (prototype lines 521-537). The
// controls come with a later Feature.
import { useEffect, useRef } from 'react';
import type { BoardCard } from '../../worker-client/index.js';
import { Button } from '../shared/Button.js';
import { BackIcon, DigIcon } from '../shared/icons.js';
import { NotYet } from '../shared/NotYet.js';
import { pillOf } from './pill.js';

export interface RunBarProps {
  // The home screen that back returns to.
  readonly homeName: 'Board' | 'Focus';
  readonly project: string;
  readonly title: string;
  readonly card: BoardCard | null;
  readonly onBack: () => void;
}

function StatusPill({ card }: { readonly card: BoardCard }) {
  const { words, tone } = pillOf(card);
  return (
    <span className={`run-pill run-pill-${tone}`} role="status">
      <span className={`run-light run-light-${tone}`} aria-hidden="true" />
      {words}
    </span>
  );
}

function Controls({ card }: { readonly card: BoardCard | null }) {
  const held = card?.control === 'paused' || card?.control === 'parked';
  return (
    <div className="run-controls">
      <NotYet className="run-dig"><DigIcon />Dig deeper</NotYet>
      {held && <NotYet className="run-control">Resume</NotYet>}
      <NotYet className="run-control">Pause</NotYet>
      <NotYet className="run-control">Park</NotYet>
    </div>
  );
}

export function RunBar({ homeName, project, title, card, onBack }: RunBarProps) {
  const back = useRef<HTMLSpanElement>(null);
  // What was pressed to come here has gone: the keyboard starts at the way back.
  useEffect(() => back.current?.querySelector('button')?.focus({ preventScroll: true }), []);
  return (
    <div className="run-bar">
      <span ref={back} className="run-back">
        <Button onClick={onBack}><BackIcon />{homeName}</Button>
      </span>
      <span className="run-project">{project}</span>
      <span className="run-slash" aria-hidden="true">/</span>
      <h1 className="run-title">{title}</h1>
      {card !== null && <StatusPill card={card} />}
      <Controls card={card} />
    </div>
  );
}
