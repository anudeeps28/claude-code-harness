// What stands where the box is while a sub-agent is looked into (prototype lines 2334-2340).
import { NotYet } from '../shared/NotYet.js';

export function PeekComposer() {
  return (
    <div className="peek-composer">
      <span>Sub-agents can't be messaged. Tell the orchestrator and it passes it on at the next step.</span>
      <NotYet className="peek-message">Message the orchestrator</NotYet>
    </div>
  );
}
