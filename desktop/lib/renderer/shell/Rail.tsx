// The project rail: the projects, then the other places of the app.
import type { Board, Summary } from '../../worker-client/index.js';
import { chosenIn } from '../shared/shown.js';
import { dotOf } from '../shared/dots.js';
import { Button } from '../shared/Button.js';
import { Dot } from '../shared/Dot.js';
import { GearIcon, PlusIcon } from '../shared/icons.js';
import { NotYet } from '../shared/NotYet.js';
import type { HomeScreen } from './Header.js';
import './shell.css';

export interface RailProps {
  // The rail's title, in the system's own words.
  readonly title: string;
  readonly home: HomeScreen;
  // Whether a home screen is in front.
  readonly atHome: boolean;
  // The chosen project's id; null is all of them.
  readonly scope: string | null;
  // Absent while there is no board: then there are no dots, counts or projects.
  readonly board?: Board;
  readonly onScope: (id: string | null) => void;
  readonly onHome: () => void;
}

const HOME_NAMES: Record<HomeScreen, string> = { board: 'Board', focus: 'Focus' };

interface ProjectRowProps {
  readonly name: string;
  readonly summary: Summary | undefined;
  readonly chosen: boolean;
  readonly onClick: () => void;
}

function ProjectRow({ name, summary, chosen, onClick }: ProjectRowProps) {
  return (
    <Button className="project" aria-current={chosen ? 'true' : undefined} onClick={onClick}>
      {summary === undefined
        ? <span className="project-light" aria-hidden="true" />
        : <Dot {...dotOf(summary.dot)} />}
      <span className="project-name">{name}</span>
      {summary !== undefined && <span className="project-count num">{summary.open}</span>}
    </Button>
  );
}

export function Rail({ title, home, atHome, scope, board, onScope, onHome }: RailProps) {
  const chosen = board === undefined ? null : chosenIn(board, scope).id;
  return (
    <nav className="rail" aria-label="Projects">
      <div className="rail-title">{title}</div>
      <ProjectRow name="All projects" summary={board?.all} chosen={chosen === null} onClick={() => onScope(null)} />
      {board?.projects.map((project) => (
        <ProjectRow
          key={project.id}
          name={project.id}
          summary={project}
          chosen={chosen === project.id}
          onClick={() => onScope(project.id)}
        />
      ))}
      <NotYet className="new-project"><PlusIcon />New project</NotYet>
      <div className="rail-end">
        <div className="places">
          <Button className="place" aria-current={atHome ? 'page' : undefined} onClick={onHome}>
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
