// The event stream of one Feature's run: `event: run` per common event, to the clients connected at that moment.
import type { Writable } from 'node:stream';
import type { RunEvent } from './agents/events.js';
import { createFanout } from './events-fanout.js';
import { DEFAULT_PING_MS } from './events.js';
import { runKey } from './runs-file.js';
import type { StepRecord } from './step-record.js';

export interface RunStreams {
  add(project: string, fid: string, client: Writable): void;
  publish(event: RunEvent): void;
  // `event: step`, to the same clients.
  step(project: string, fid: string, record: StepRecord): void;
  close(): void;
}

type Fanout = ReturnType<typeof createFanout>;

// Every event is a flush, and a program may print many at once, before any client has had the time to read one. So
// their number says nothing here: a client is dropped only by the drain timeout or the size of what it is owed.
const NO_BACKLOG_LIMIT = Number.POSITIVE_INFINITY;

export function createRunStreams(): RunStreams {
  const streams = new Map<string, Fanout>();
  const ping = setInterval(() => {
    for (const fanout of streams.values()) fanout.send([': ping\n\n']);
  }, DEFAULT_PING_MS);
  ping.unref();
  return {
    add: (project, fid, client) => {
      const key = runKey(project, fid);
      const fanout = streams.get(key) ?? createFanout(NO_BACKLOG_LIMIT);
      streams.set(key, fanout);
      fanout.add(client);
      client.once('close', () => {
        if (fanout.size() === 0) streams.delete(key);
      });
    },
    publish: (event) => streams.get(runKey(event.project, event.fid))?.send([`event: run\ndata: ${JSON.stringify(event)}\n\n`]),
    step: (project, fid, record) => streams.get(runKey(project, fid))?.send([`event: step\ndata: ${JSON.stringify(record)}\n\n`]),
    close: () => {
      clearInterval(ping);
      for (const fanout of streams.values()) fanout.close();
      streams.clear();
    },
  };
}
