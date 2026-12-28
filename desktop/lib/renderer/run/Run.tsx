// The run screen of one Feature: the run bar, the feature line and agents, the tabs, and At a glance.
import { useState } from 'react';
import type { Board, BoardCard, FeatureDetail } from '../../worker-client/index.js';
import { keyOf } from '../shared/shown.js';
import { Agents } from './Agents.js';
import { Centre } from './Centre.js';
import { FeatureLine } from './FeatureLine.js';
import { Glance } from './Glance.js';
import { hasNoRun, NoRun } from './NoRun.js';
import { RunBar } from './RunBar.js';
import { ORCHESTRATOR } from './step-store.js';
import { tabId, type TabName } from './Tabs.js';
import { useBars } from './useBars.js';
import { useDetail } from './useDetail.js';
import { useSteps } from './useSteps.js';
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

// The chosen tab and the agent looked into. The first tab is chosen once, when the Feature is first known, so that
// it never changes under the person.
function useChoice(card: BoardCard | null, detail: FeatureDetail | undefined) {
  const [tab, setTab] = useState<TabName>();
  const [peek, setPeek] = useState<string>();
  if (tab === undefined && detail !== undefined) setTab(card?.need?.kind === 'planGate' ? 'plan' : 'session');
  const back = () => {
    setPeek(undefined);
    // The button that was pressed goes: the keyboard goes to the tab it stood under.
    document.getElementById(tabId('session'))?.focus({ preventScroll: true });
  };
  const pick = (agent: string) => {
    setPeek(agent === ORCHESTRATOR ? undefined : agent);
    setTab('session');
  };
  return { tab: tab ?? 'session', setTab, peek, pick, back };
}

export function Run({ run, homeName, board, address, revision, onBack }: RunProps) {
  const { data: detail, problem, absent = false } = useDetail(address, run, revision);
  const [project = '', fid = ''] = run.split('/');
  const steps = useSteps(address, project, fid);
  // The board's card, so that the two screens cannot disagree; a Feature off the board keeps the detail's.
  const card = cardOn(board, run) ?? detail?.card ?? null;
  const { tab, setTab, peek, pick, back } = useChoice(card, detail);
  const peeked = detail?.agents.find((row) => row.agent === peek);
  const noRun = hasNoRun(card, detail, absent);
  const root = useBars();
  return (
    <div ref={root} className="run">
      <RunBar homeName={homeName} project={project} title={card?.title ?? (detail?.title || fid)} card={card} onBack={onBack} />
      <div className="run-body">
        {detail !== undefined && (
          <nav className="run-side run-threads" aria-label="Feature line and threads">
            <div className="run-stick">
              <FeatureLine entries={detail.featureLine} />
              <Agents rows={detail.agents} chosen={peeked?.agent ?? ORCHESTRATOR} onPick={pick} />
            </div>
          </nav>
        )}
        <div className="run-centre">
          {problem !== undefined && (
            <p className="run-note run-alone" role="alert">The details of this feature cannot be read. Trying again. {problem}</p>
          )}
          {noRun && <div className="run-alone"><NoRun card={card} absent={absent} /></div>}
          {detail !== undefined && (
            <Centre
              card={card}
              detail={detail}
              run={steps}
              tab={tab}
              peek={peeked}
              noRun={noRun}
              onTab={setTab}
              onBack={back}
            />
          )}
        </div>
        {detail !== undefined && <Glance detail={detail} />}
      </div>
    </div>
  );
}
