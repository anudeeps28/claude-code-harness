// The project rail: the projects, then the other places of the app.
import { Button } from '../shared/Button.js';
import { GearIcon, PlusIcon } from '../shared/icons.js';
import { NotYet } from '../shared/NotYet.js';
import type { HomeScreen } from './Header.js';
import './shell.css';

export interface RailProps {
  // The rail's title, in the system's own words.
  readonly title: string;
  readonly home: HomeScreen;
  readonly onHome: () => void;
}

const HOME_NAMES: Record<HomeScreen, string> = { board: 'Board', focus: 'Focus' };

export function Rail({ title, home, onHome }: RailProps) {
  return (
    <nav className="rail" aria-label="Projects">
      <div className="rail-title">{title}</div>
      {/* The only project choice there is so far, so it is the chosen one. */}
      <Button className="project" aria-current="true" onClick={onHome}>
        <span className="project-light" aria-hidden="true" />
        <span className="project-name">All projects</span>
      </Button>
      <NotYet className="new-project"><PlusIcon />New project</NotYet>
      <div className="rail-end">
        <div className="places">
          <Button className="place" aria-current="page" onClick={onHome}>
            Home<span className="place-note">{HOME_NAMES[home]}</span>
          </Button>
          <NotYet className="place">Vision &amp; roadmap</NotYet>
          <NotYet className="place">Completed</NotYet>
          <NotYet className="place">Settings<GearIcon /></NotYet>
        </div>
      </div>
    </nav>
  );
}
