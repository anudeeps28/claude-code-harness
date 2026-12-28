// A real program on a free port stands in for the worker, with a board the test changes and an event stream
// the test writes, drops or refuses.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { board, EventData } from './board-worker.js';

export type StandInBoard = ReturnType<typeof board>;

const frame = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

export async function liveWorker(first: StandInBoard) {
  let held = first;
  let events: readonly EventData[] = [];
  let refusing = false;
  let boardAsked = 0;
  // While holding, the stream is asked for and not answered.
  let holding = false;
  const unanswered = new Set<http.ServerResponse>();
  let activityDelay = 0;
  // While hanging, the activity list is asked for and never answered.
  let hanging = false;
  let activityAsked = 0;
  let activityOpen = 0;
  let activityMostAtOnce = 0;
  const streams = new Set<http.ServerResponse>();
  const cors = { 'access-control-allow-origin': '*' };
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (pathname === '/api/events' && holding) return void unanswered.add(res);
    if (pathname === '/api/activity') {
      activityAsked += 1;
      activityOpen += 1;
      activityMostAtOnce = Math.max(activityMostAtOnce, activityOpen);
      res.on('close', () => { activityOpen -= 1; });
      if (hanging) return;
      const answer = JSON.stringify({ events });
      if (activityDelay > 0) await new Promise((done) => setTimeout(done, activityDelay));
      return void res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(answer);
    }
    if (pathname === '/api/events' && !refusing) {
      res.writeHead(200, { ...cors, 'content-type': 'text/event-stream' });
      res.write(frame('board', held));
      streams.add(res);
      res.on('close', () => streams.delete(res));
      return;
    }
    if (pathname === '/api/board') boardAsked += 1;
    const bodies: Record<string, unknown> = {
      '/api/health': { ok: true, version: '0.1.0' }, '/api/board': held,
    };
    const body = bodies[pathname];
    const status = pathname === '/api/events' ? 503 : body === undefined ? 404 : 200;
    res.writeHead(status, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify(body ?? { error: 'no' }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    address,
    ready: `state=ready&worker=${encodeURIComponent(address)}`,
    // What the worker would answer from now on; nothing is sent.
    set: (next: StandInBoard) => { held = next; },
    setEvents: (next: readonly EventData[]) => { events = next; },
    send: (name: string, data: unknown) => streams.forEach((res) => res.write(frame(name, data))),
    // Ends every stream, and with `true` answers no new one until it is allowed again.
    drop: (refuse: boolean) => {
      refusing = refuse;
      holding = false;
      unanswered.forEach((res) => res.writeHead(503, cors).end());
      unanswered.clear();
      streams.forEach((res) => res.end());
      streams.clear();
    },
    allow: () => { refusing = false; },
    hold: () => { holding = true; },
    delayActivity: (ms: number) => { activityDelay = ms; },
    hangActivity: (on: boolean) => { hanging = on; },
    activityAsked: () => activityAsked,
    activityMostAtOnce: () => activityMostAtOnce,
    streams: () => streams.size,
    boardAsked: () => boardAsked,
    close: async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}
