// One answer of the worker the window is connected to. It is fetched each time the window connects or the
// path changes, and dropped as soon as either goes, so an old answer is never shown.
import { useEffect, useState } from 'react';
import { createWorkerClient } from '../../worker-client/index.js';

const RETRY_MS = 2_000;

export interface Asked<T> {
  readonly data?: T;
  // Why there is no answer although the worker is there.
  readonly problem?: string;
}

const NONE = {};

// `address` is the worker's, only while the window says it is connected. `read` must be the same function
// every time; `what` names what it reads.
export function useAsked<T>(
  address: string | undefined,
  path: string,
  read: (data: unknown) => T | undefined,
  what: string,
): Asked<T> {
  const [held, setHeld] = useState<Asked<T> & { readonly from?: string }>(NONE);
  const from = address === undefined ? undefined : `${address}${path}`;
  useEffect(() => {
    if (address === undefined) return undefined;
    let over = false;
    let next: ReturnType<typeof setTimeout> | undefined;
    const client = createWorkerClient(address);
    // One request at a time, so a late answer never overwrites a newer one.
    const ask = async () => {
      const answer = await client.getJson(path);
      if (over) return;
      const data = answer.ok ? read(answer.data) : undefined;
      if (data !== undefined) return setHeld({ from: `${address}${path}`, data });
      const problem = answer.ok ? `the worker's answer is not ${what} this app understands` : answer.message;
      setHeld({ from: `${address}${path}`, problem });
      next = setTimeout(() => void ask(), RETRY_MS);
    };
    void ask();
    return () => {
      over = true;
      clearTimeout(next);
      setHeld(NONE);
    };
  }, [address, path, read, what]);
  return from !== undefined && held.from === from ? held : NONE;
}
