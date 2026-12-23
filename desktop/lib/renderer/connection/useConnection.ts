// What the page knows about the worker: what Electron writes after "#", and its own health checks.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createWorkerClient } from '../../worker-client/index.js';
import type { ConnectionProps, ConnectionState } from './Connection.js';

const ASK_EVERY_MS = 2_000;
const ANSWER_LIMIT_MS = 5_000;

const STATES: readonly ConnectionState[] = ['starting', 'ready', 'reconnecting'];

function onHashChange(changed: () => void): () => void {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
}

export function useToldConnection(): ConnectionProps {
  const hash = useSyncExternalStore(onHashChange, () => window.location.hash);
  const told = new URLSearchParams(hash.slice(1));
  const state = STATES.find((known) => known === told.get('state')) ?? 'starting';
  const reason = told.get('reason');
  const error = told.get('error');
  const worker = told.get('worker');
  const log = told.get('log');
  return {
    state,
    ...(reason === null ? {} : { reason }),
    ...(error === null ? {} : { error }),
    ...(worker === null ? {} : { worker }),
    ...(log === null ? {} : { log }),
  };
}

export interface OwnCheck {
  // Whether the worker at this address answers the page; undefined until the page has an answer.
  readonly answers: boolean | undefined;
  // The page has had an answer from a worker since it was loaded.
  readonly everAnswered: boolean;
}

// The page asks the worker itself, so it says Connected only on its own answer and never waits for
// Electron to notice that the worker has gone.
export function useWorkerCheck(address: string | undefined): OwnCheck {
  const [answers, setAnswers] = useState<boolean>();
  const [everAnswered, setEverAnswered] = useState(false);
  useEffect(() => {
    setAnswers(undefined);
    if (address === undefined) return undefined;
    let over = false;
    let next: ReturnType<typeof setTimeout> | undefined;
    let slow: ReturnType<typeof setTimeout> | undefined;
    const client = createWorkerClient(address);
    // One request at a time: a slow one counts as down and is waited for, so none pile up.
    const ask = async () => {
      slow = setTimeout(() => setAnswers(false), ANSWER_LIMIT_MS);
      const answer = await client.getJson('/api/health');
      clearTimeout(slow);
      if (over) return;
      setAnswers(answer.ok);
      if (answer.ok) setEverAnswered(true);
      next = setTimeout(() => void ask(), ASK_EVERY_MS);
    };
    void ask();
    return () => {
      over = true;
      clearTimeout(slow);
      clearTimeout(next);
    };
  }, [address]);
  return { answers, everAnswered };
}
