// The event stream of one Feature's run: `event: run` per common event, to the clients connected at that moment.
import type { Writable } from 'node:stream';
import type { RunEvent } from './agents/events.js';
import { createFanout } from './events-fanout.js';
import { DEFAULT_PING_MS } from './events.js';
import { runKey } from './runs-file.js';

export interface RunStreams {
  add(project: string, fid: string, client: Writable): void;
  publish(event: RunEvent): void;
  close(): void;
}

type Fanout = ReturnType<typeof createFanout>;

export function createRunStreams(): RunStreams {
  const streams = new Map<string, Fanout>();
  const ping = setInterval(() => {
    for (const fanout of streams.values()) fanout.send([': ping\n\n']);
  }, DEFAULT_PING_MS);
  ping.unref();
  return {
    add: (project, fid, client) => {
      const key = runKey(project, fid);
      const fanout = streams.get(key) ?? createFanout();
      streams.set(key, fanout);
      fanout.add(client);
      client.once('close', () => {
        if (fanout.size() === 0) streams.delete(key);
      });
    },
    publish: (event) => streams.get(runKey(event.project, event.fid))?.send([`event: run\ndata: ${JSON.stringify(event)}\n\n`]),
    close: () => {
      clearInterval(ping);
      for (const fanout of streams.values()) fanout.close();
      streams.clear();
    },
  };
}
