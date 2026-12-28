// The box that messages the run (prototype lines 665-676). Messages and the side chat are of later Features, so all
// of it is greyed out.
import { SideChatIcon } from '../shared/icons.js';
import { NOT_YET, NotYet } from '../shared/NotYet.js';

const SIDE_CHAT = 'Side chat: ask without interrupting the run';

export function Composer() {
  return (
    <div className="composer">
      <textarea
        aria-label="Message the run"
        rows={2}
        disabled
        title={NOT_YET}
        placeholder="Message the run. The orchestrator reads it at its next step."
      />
      <span className="composer-foot">
        <span>To the orchestrator · read at its next step</span>
        <span className="composer-enter">Enter sends</span>
        <NotYet className="composer-side" aria-label={SIDE_CHAT}><SideChatIcon /></NotYet>
        <NotYet className="composer-send">Send</NotYet>
      </span>
    </div>
  );
}
