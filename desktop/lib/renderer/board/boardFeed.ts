// The board of one worker, kept up to date by its event stream. A `board` event is shown as it is; a `feature` or
// `issue` event asks for the board again. Once a board has come by the stream, losing it leaves no board at all.
import {
  asBoard, type Board, createWorkerClient, openStream, type StreamEvent, type StreamListener, type WorkerClient,
} from '../../worker-client/index.js';
import { type Asker, createAsker } from '../shared/asker.js';

export interface Feed {
  readonly data?: Board;
  // Why there is no board although the worker answers.
  readonly problem?: string;
  // 'connecting' until the stream has given a first board or failed; 'failing' when it failed and never gave one,
  // so the board asked for stands; 'lost' when it failed after giving one.
  readonly stream: 'connecting' | 'failing' | 'live' | 'lost';
  // Goes up with every event, for what is read again after one.
  readonly revision: number;
}

export const NO_FEED: Feed = { stream: 'connecting', revision: 0 };

const ASKS_AGAIN: ReadonlySet<string> = new Set(['feature', 'issue']);

interface Store {
  readonly feed: () => Feed;
  readonly tell: (feed: Feed) => void;
  // Goes up when what a request on its way will answer is already out of date: a newer board, or the stream lost.
  epoch: number;
}

// Asks for the board once; true when it has to be asked again.
async function askBoard(client: WorkerClient, store: Store): Promise<boolean> {
  const from = store.epoch;
  const answer = await client.getJson('/api/board');
  if (from !== store.epoch) return false;
  const { stream, revision } = store.feed();
  const data = answer.ok ? asBoard(answer.data) : undefined;
  if (data !== undefined) {
    store.tell({ stream, revision, data });
    return false;
  }
  const problem = answer.ok ? "the worker's answer is not a board this app understands" : answer.message;
  store.tell({ stream, revision, problem });
  return true;
}

// A newer board, or none at all: what was to be asked is out of date.
function supersede(store: Store, asker: Asker, feed: Feed): void {
  store.epoch += 1;
  asker.cancel();
  store.tell(feed);
}

function onEvent(store: Store, asker: Asker, { name, data }: StreamEvent): void {
  const feed = store.feed();
  const revision = feed.revision + 1;
  if (name === 'board') {
    const board = asBoard(data);
    if (board !== undefined) return supersede(store, asker, { stream: 'live', revision, data: board });
    console.warn("The worker's board event is not a board this app understands.");
    asker.request();
  } else if (ASKS_AGAIN.has(name)) {
    store.tell({ ...feed, revision });
    asker.request();
  } else if (name === 'detail') {
    store.tell({ ...feed, revision });
  }
}

function onLost(store: Store, asker: Asker): void {
  const feed = store.feed();
  if (feed.stream === 'live' || feed.stream === 'lost') {
    return supersede(store, asker, { stream: 'lost', revision: feed.revision });
  }
  // A stream that never gave a board has nothing newer than the one asked for: it stands, and is asked for again.
  store.tell({ ...feed, stream: 'failing', revision: feed.revision + 1 });
  asker.request();
}

export function openBoardFeed(address: string, publish: (feed: Feed) => void): () => void {
  const client = createWorkerClient(address);
  let feed = NO_FEED;
  let closed = false;
  const store: Store = {
    epoch: 0,
    feed: () => feed,
    tell: (changed) => {
      if (closed) return;
      feed = changed;
      publish(feed);
    },
  };
  const asker = createAsker(() => askBoard(client, store));
  const listener: StreamListener = {
    onEvent: (event) => onEvent(store, asker, event),
    onLost: () => onLost(store, asker),
  };
  asker.request();
  const stream = openStream(address, listener);
  return () => {
    closed = true;
    asker.stop();
    stream.close();
  };
}
