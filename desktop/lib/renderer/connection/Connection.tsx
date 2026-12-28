// The three states of the connection, and why the worker is not there. Everything is shown as text.
import type { ReactNode } from 'react';
import { type OwnCheck, useWorkerCheck } from './useConnection.js';
import './connection.css';

export type ConnectionState = 'starting' | 'ready' | 'reconnecting';

export interface ConnectionProps {
  readonly state: ConnectionState;
  // Why the worker is not there. One the page does not know shows the state alone.
  readonly reason?: string;
  // The worker's last error line, when there is one.
  readonly error?: string;
  // With state 'ready': the worker's address, whose /api/health the page also asks itself.
  readonly worker?: string;
  // Where the app's log is; without it there is none.
  readonly log?: string;
  // The screen. Until the worker answers it is hidden, not thrown away, so that its place is kept.
  readonly children?: ReactNode;
}

const REASONS: ReadonlyMap<string, ReactNode> = new Map<string, ReactNode>([
  ['crashed', 'The worker stopped. Starting it again.'],
  ['keeps-stopping', 'The worker keeps stopping. Harness keeps trying.'],
  ['frozen', 'The worker stopped answering. Starting it again.'],
  ['start-failed', 'The worker could not start. Harness keeps trying.'],
  ['not-built', (
    <>The worker is not built. Run <code>npm --prefix worker run build</code>, and Harness connects by itself.</>
  )],
  ['settings', 'The settings file cannot be read. Correct it, and Harness connects by itself.'],
  ['port-variable', 'HARNESS_WORKER_PORT is not a port number. Correct it, and open Harness again.'],
  ['no-worker', 'No worker answers, and this window does not start one.'],
  ['too-old', 'The worker that is running is older than this app. Stop it, and Harness starts its own.'],
  ['gone', 'Your worker stopped. Starting one.'],
  ['not-answering', 'The worker that is running does not answer. Stop it, and Harness starts its own.'],
  ['not-proven', "A program answers in the worker's place, but cannot prove that it is yours. "
    + 'Harness did not give it your key. If you started it, for example an older worker, stop it, and Harness starts '
    + 'its own. If you did not, set another port in settings.json, and Harness uses that one.'],
]);

// The reasons that say a worker is already being started; below every other one the log is named.
const ON_ITS_WAY: ReadonlySet<string> = new Set(['crashed', 'frozen', 'gone']);

const whereLogged = (log: string | undefined) =>
  (log === undefined ? 'No log could be written.' : `What happened is in ${log}.`);

// Electron's "ready" counts as connected only once the page has had its own answer.
function shownState(state: ConnectionState, { answers, everAnswered }: OwnCheck): ConnectionState {
  if (state !== 'ready' || answers === true) return state;
  return answers === false || everAnswered ? 'reconnecting' : 'starting';
}

type MessageProps = Omit<ConnectionProps, 'state' | 'worker' | 'children'> & {
  readonly shown: Exclude<ConnectionState, 'ready'>;
};

function Message({ shown, reason, error, log }: MessageProps) {
  const why = reason === undefined ? undefined : REASONS.get(reason);
  return (
    <section className="connection-box" aria-live="polite">
      <p className="connection-word">{shown === 'starting' ? 'Starting' : 'Reconnecting'}</p>
      {why !== undefined && <p>{why}</p>}
      {why !== undefined && error !== undefined && <p className="connection-error">{error}</p>}
      {why !== undefined && !ON_ITS_WAY.has(reason!) && <p>{whereLogged(log)}</p>}
    </section>
  );
}

// Whether the screen may be shown, by what Electron says and the page's own check of the worker.
export function useShownState({ state, worker }: ConnectionProps): ConnectionState {
  return shownState(state, useWorkerCheck(state === 'ready' ? worker : undefined));
}

export type ConnectionViewProps = Omit<ConnectionProps, 'worker'> & { readonly shown: ConnectionState };

export function ConnectionView({ shown, state, reason, error, log, children }: ConnectionViewProps) {
  // What Electron said about an earlier loss is not repeated while it says "ready".
  const said = state === 'ready' || reason === undefined ? {} : { reason };
  return (
    <>
      {shown === 'ready'
        // Not in the design, so it is told to a screen reader only.
        ? <p className="connection-word sr-only">Connected</p>
        : (
          <Message
            shown={shown}
            {...said}
            {...(error === undefined ? {} : { error })}
            {...(log === undefined ? {} : { log })}
          />
        )}
      <div hidden={shown !== 'ready'}>{children}</div>
    </>
  );
}
