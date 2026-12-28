// The board of the worker the window is connected to, following its event stream.
import { useEffect, useState } from 'react';
import { type Feed, NO_FEED, openBoardFeed } from './boardFeed.js';

// `address` is the worker's, only while the window says it is connected. What was held for it is dropped as soon
// as it goes, so an old board is never shown.
export function useBoard(address: string | undefined): Feed {
  const [held, setHeld] = useState<{ readonly from?: string; readonly feed: Feed }>({ feed: NO_FEED });
  useEffect(() => {
    if (address === undefined) return undefined;
    const close = openBoardFeed(address, (feed) => setHeld({ from: address, feed }));
    return () => {
      close();
      setHeld({ feed: NO_FEED });
    };
  }, [address]);
  return address !== undefined && held.from === address ? held.feed : NO_FEED;
}
