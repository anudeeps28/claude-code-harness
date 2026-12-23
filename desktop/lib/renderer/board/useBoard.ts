// The board of the worker the window is connected to. It is fetched each time the window connects, and
// dropped as soon as the connection goes, so an old board is never shown.
import { useEffect, useState } from 'react';
import { asBoard, type Board, createWorkerClient } from '../../worker-client/index.js';

const RETRY_MS = 2_000;

export interface BoardState {
  readonly board?: Board;
  // Why there is no board although the worker answers.
  readonly problem?: string;
}

const NONE: BoardState = {};

// `address` is the worker's, only while the window says it is connected.
export function useBoard(address: string | undefined): BoardState {
  const [held, setHeld] = useState<BoardState & { readonly address?: string }>(NONE);
  useEffect(() => {
    if (address === undefined) return undefined;
    let over = false;
    let next: ReturnType<typeof setTimeout> | undefined;
    const client = createWorkerClient(address);
    // One request at a time, so a late answer never overwrites a newer one.
    const ask = async () => {
      const answer = await client.getJson('/api/board');
      if (over) return;
      const board = answer.ok ? asBoard(answer.data) : undefined;
      if (board !== undefined) return setHeld({ address, board });
      const problem = answer.ok ? "the worker's answer is not a board this app understands" : answer.message;
      setHeld({ address, problem });
      next = setTimeout(() => void ask(), RETRY_MS);
    };
    void ask();
    return () => {
      over = true;
      clearTimeout(next);
      setHeld(NONE);
    };
  }, [address]);
  return address !== undefined && held.address === address ? held : NONE;
}
