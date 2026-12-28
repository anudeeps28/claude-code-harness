// The middle of the run screen: the tabs, what the chosen one shows, and the box below it.
import type { AgentRow, BoardCard, FeatureDetail } from '../../worker-client/index.js';
import { Changes } from './Changes.js';
import { Composer } from './Composer.js';
import { Peek } from './Peek.js';
import { PeekComposer } from './PeekComposer.js';
import { PlanTab } from './PlanTab.js';
import { Session } from './Session.js';
import type { RunSteps } from './step-store.js';
import { PANEL_ID, tabId, type TabName, Tabs } from './Tabs.js';
import './session.css';

export interface CentreProps {
  readonly card: BoardCard | null;
  readonly detail: FeatureDetail;
  readonly run: RunSteps;
  readonly tab: TabName;
  // The sub-agent looked into, if one is.
  readonly peek: AgentRow | undefined;
  // Nothing of the Feature has run, so there is no session to show.
  readonly noRun: boolean;
  readonly onTab: (tab: TabName) => void;
  readonly onBack: () => void;
}

function Shown({ card, detail, run, tab, peek, noRun, onBack }: CentreProps) {
  if (tab === 'changes') return <Changes detail={detail} />;
  if (tab === 'plan') return <PlanTab detail={detail} />;
  if (peek !== undefined) return <Peek key={peek.agent} row={peek} detail={detail} run={run} onBack={onBack} />;
  return noRun ? null : <Session card={card} detail={detail} run={run} />;
}

export function Centre(props: CentreProps) {
  const { tab, peek, onTab } = props;
  return (
    <>
      <Tabs tab={tab} onTab={onTab} />
      <div className="run-panel" role="tabpanel" id={PANEL_ID} aria-labelledby={tabId(tab)}>
        <Shown {...props} />
      </div>
      <div className="run-foot">{peek === undefined ? <Composer /> : <PeekComposer />}</div>
    </>
  );
}
