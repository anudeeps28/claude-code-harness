// One answer of the worker the window is connected to. It is fetched each time the window connects or the
// path changes, and dropped as soon as either goes, so an old answer is never shown. It is fetched again when
// `revision` goes up, and the answer held stays in sight meanwhile, and also when it cannot be read again.
import { useEffect, useRef, useState } from 'react';
import { createWorkerClient } from '../../worker-client/index.js';
import { type Asker, createAsker } from './asker.js';

export interface Asked<T> {
  readonly data?: T;
  // Why there is no answer although the worker is there.
  readonly problem?: string;
  // The worker has nothing of that name; told only to who asked for it to be.
  readonly absent?: boolean;
}

const NONE = {};

// `address` is the worker's, only while the window says it is connected. `read` must be the same function
// every time; `what` names what it reads.
export function useAsked<T>(
  address: string | undefined,
  path: string,
  read: (data: unknown) => T | undefined,
  what: string,
  revision = 0,
  // A 404 is an answer of its own, not asked again until the revision goes up.
  mayBeAbsent = false,
): Asked<T> {
  const [held, setHeld] = useState<Asked<T> & { readonly from?: string }>(NONE);
  const from = address === undefined ? undefined : `${address}${path}`;
  const asker = useRef<Asker>(undefined);
  const askedFor = useRef(revision);
  useEffect(() => {
    if (address === undefined) return undefined;
    let over = false;
    const client = createWorkerClient(address);
    const made = createAsker(async () => {
      const answer = await client.getJson(path);
      if (over) return false;
      if (mayBeAbsent && !answer.ok && answer.status === 404) {
        setHeld({ from: `${address}${path}`, absent: true });
        return false;
      }
      const data = answer.ok ? read(answer.data) : undefined;
      if (data !== undefined) {
        setHeld({ from: `${address}${path}`, data });
        return false;
      }
      const problem = answer.ok ? `the worker's answer is not ${what} this app understands` : answer.message;
      // What was read before under the same address and path stays beside the problem.
      setHeld((before) => ({
        from: `${address}${path}`,
        problem,
        ...(before.from === `${address}${path}` && before.data !== undefined ? { data: before.data } : {}),
      }));
      return true;
    });
    asker.current = made;
    made.request();
    return () => {
      over = true;
      made.stop();
      setHeld(NONE);
    };
  }, [address, path, read, what, mayBeAbsent]);
  useEffect(() => {
    if (askedFor.current === revision) return;
    askedFor.current = revision;
    asker.current?.request();
  }, [revision]);
  return from !== undefined && held.from === from ? held : NONE;
}
