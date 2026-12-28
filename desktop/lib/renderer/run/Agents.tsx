// The orchestrator and, below it, each sub-agent with what it is doing (prototype lines 548-561). A click on a
// sub-agent shows its steps; a click on the orchestrator goes back to the session.
import { useId } from 'react';
import type { AgentRow, AgentState } from '../../worker-client/index.js';
import { ChatIcon, EyeIcon } from '../shared/icons.js';
import { Button } from '../shared/Button.js';
import { NotYet } from '../shared/NotYet.js';

const WORDS: Readonly<Record<AgentState, string>> = { live: 'working', ask: 'needs you', done: 'done', todo: 'not working' };

interface AgentProps {
  readonly row: AgentRow;
  readonly main: boolean;
  readonly chosen: boolean;
  readonly onPick: (agent: string) => void;
}

function Agent({ row, main, chosen, onPick }: AgentProps) {
  const says = useId();
  return (
    <li>
      <Button
        className={`agent agent-${row.state}${chosen ? ' agent-on' : ''}`}
        aria-label={main ? 'Chat with the orchestrator' : `Peek at ${row.name}, view only`}
        aria-describedby={says}
        aria-current={chosen}
        onClick={() => onPick(row.agent)}
      >
        <span className="agent-light" aria-hidden="true" />
        <span className="agent-words" id={says}>
          <span className="agent-name">{row.name}</span>
          <span className="agent-line num" title={row.line}>{row.line}</span>
          <span className="sr-only">{WORDS[row.state]}</span>
        </span>
        {main ? <ChatIcon /> : <EyeIcon />}
      </Button>
    </li>
  );
}

export interface AgentsProps {
  readonly rows: readonly AgentRow[];
  // The agent in front.
  readonly chosen: string;
  readonly onPick: (agent: string) => void;
}

export function Agents({ rows, chosen, onPick }: AgentsProps) {
  const [main, ...subs] = rows;
  if (main === undefined) return null;
  const agent = (row: AgentRow, isMain: boolean) =>
    <Agent key={row.agent} row={row} main={isMain} chosen={row.agent === chosen} onPick={onPick} />;
  return (
    <div className="agents">
      <div className="agents-head">
        <h2>Agents</h2>
        <NotYet className="agents-time">See them over time ›</NotYet>
      </div>
      <ul aria-label="Main agent">{agent(main, true)}</ul>
      <div className="agents-subhead"><span>Sub-agents</span><span>view only</span></div>
      <ul aria-label="Sub-agents">{subs.map((row) => agent(row, false))}</ul>
    </div>
  );
}
