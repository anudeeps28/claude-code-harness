// The run screen of one Feature: the run bar, the feature line and agents, and At a glance. The tabs between them
// come with the next story.
import type { Board, BoardCard } from '../../worker-client/index.js';
import { keyOf } from '../shared/shown.js';
import { Agents } from './Agents.js';
import { FeatureLine } from './FeatureLine.js';
import { Glance } from './Glance.js';
import { hasNoRun, NoRun } from './NoRun.js';
import { RunBar } from './RunBar.js';
import { useDetail } from './useDetail.js';
import './run.css';

export interface RunProps {
  // "<project>/<fid>"
  readonly run: string;
  readonly homeName: 'Board' | 'Focus';
  readonly board: Board | undefined;
  // The worker's address.
  readonly address: string | undefined;
  // Goes up with each event about this Feature.
  readonly revision: number;
  readonly onBack: () => void;
}

const cardOn = (board: Board | undefined, run: string): BoardCard | undefined =>
  Object.values(board?.columns ?? {}).flat().find((card) => keyOf(card) === run);

export function Run({ run, homeName, board, address, revision, onBack }: RunProps) {
  const { data: detail, problem, absent = false } = useDetail(address, run, revision);
  const [project = '', fid = ''] = run.split('/');
  // The board's card, so that the two screens cannot disagree; a Feature off the board keeps the detail's.
  const card = cardOn(board, run) ?? detail?.card ?? null;
  return (
    <div className="run">
      <RunBar homeName={homeName} project={project} title={card?.title ?? (detail?.title || fid)} card={card} onBack={onBack} />
      <div className="run-body">
        {detail !== undefined && (
          <nav className="run-side run-threads" aria-label="Feature line and threads">
            <FeatureLine entries={detail.featureLine} />
            <Agents rows={detail.agents} />
          </nav>
        )}
        <div className="run-centre">
          {problem !== undefined && (
            <p className="run-note" role="alert">The details of this feature cannot be read. Trying again. {problem}</p>
          )}
          {hasNoRun(card, detail, absent) && <NoRun card={card} absent={absent} />}
        </div>
        {detail !== undefined && <Glance detail={detail} />}
      </div>
    </div>
  );
}
