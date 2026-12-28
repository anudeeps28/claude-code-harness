// The orchestrator and, below it, each sub-agent with what it is doing (prototype lines 548-561). Looking into one
// comes with the next story.
import type { AgentRow, AgentState } from '../../worker-client/index.js';
import { ChatIcon, EyeIcon } from '../shared/icons.js';
import { NotYet } from '../shared/NotYet.js';

const WORDS: Readonly<Record<AgentState, string>> = { live: 'working', ask: 'needs you', done: 'done', todo: 'not working' };

function Agent({ row, main }: { readonly row: AgentRow; readonly main: boolean }) {
  return (
    <li className={`agent agent-${row.state}${main ? ' agent-main' : ''}`}>
      <span className="agent-light" aria-hidden="true" />
      <span className="agent-words">
        <span className="agent-name">{row.name}</span>
        <span className="agent-line num" title={row.line}>{row.line}</span>
        <span className="sr-only">{WORDS[row.state]}</span>
      </span>
      {main ? <ChatIcon /> : <EyeIcon />}
    </li>
  );
}

export function Agents({ rows }: { readonly rows: readonly AgentRow[] }) {
  const [main, ...subs] = rows;
  if (main === undefined) return null;
  return (
    <div className="agents">
      <div className="agents-head">
        <h2>Agents</h2>
        <NotYet className="agents-time">See them over time ›</NotYet>
      </div>
      <ul aria-label="Main agent"><Agent row={main} main /></ul>
      <div className="agents-subhead"><span>Sub-agents</span><span>view only</span></div>
      <ul aria-label="Sub-agents">{subs.map((row) => <Agent key={row.agent} row={row} main={false} />)}</ul>
    </div>
  );
}
