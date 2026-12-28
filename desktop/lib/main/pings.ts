// The system's notification for each need the worker announces, on the main process's own stream.
import { asNeed, createKnown, type EventStream, type NeedNews, openStream, type StreamEvent } from '../worker-client/index.js';
import { passHeader } from './worker-key.js';
import { createWorkerProof } from './worker-proof.js';

// The part of Electron's Notification that the pings use.
export interface Ping {
  show(): void;
  close(): void;
  on(event: 'click' | 'close', listener: () => void): unknown;
  on(event: 'failed', listener: (event: unknown, error: string) => void): unknown;
}

export interface PingsOptions {
  readonly create: (words: { readonly title: string; readonly body: string }) => Ping;
  // A notification was clicked: its card, as "<project>/<fid>".
  readonly open: (card: string) => void;
  // One line on the app's standard output.
  readonly log: (line: string) => void;
  // The worker's access key. This stream does not go through the page's session, so it proves the worker itself.
  readonly key?: () => string | null;
}

export interface Pings {
  // Listens to the worker at this address, going on with the ids it already knows.
  readonly follow: (address: string) => void;
  // Stops listening; the ids are kept for the next follow.
  readonly stop: () => void;
}

// A notification is held until it is closed, or its click would be lost; the oldest are let go after this many.
const MOST_HELD = 100;
const TITLE_LIMIT = 100;
const TEXT_LIMIT = 240;

// Control characters, line breaks and the marks that turn the direction of text.
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g;

// The words come from a project's files: shown as plain text, on one line and not too long.
function plain(text: string, limit: number): string {
  const line = text.replace(UNPRINTABLE, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
}

function createShower({ create, open, log }: PingsOptions) {
  let held: readonly Ping[] = [];
  const drop = (ping: Ping) => { held = held.filter((other) => other !== ping); };
  return (news: NeedNews): void => {
    try {
      const ping = create({ title: plain(news.title, TITLE_LIMIT), body: plain(news.text, TEXT_LIMIT) });
      ping.on('click', () => open(`${news.project}/${news.fid}`));
      ping.on('close', () => drop(ping));
      ping.on('failed', (_event, error) => {
        log(`notification refused by the system: ${plain(String(error), TEXT_LIMIT)}`);
        drop(ping);
      });
      held = [...held, ping].slice(-MOST_HELD);
      ping.show();
    } catch (error) {
      log(`notification not shown: ${plain(String(error), TEXT_LIMIT)}`);
    }
  };
}

export function createPings(options: PingsOptions): Pings {
  const show = createShower(options);
  const known = createKnown();
  const proof = createWorkerProof(options.key ?? (() => null));
  // Asked for each connection; null, and so no connection, without a proof made now.
  const headers = async (address: string) => {
    proof.drop();
    const pass = await proof.passFor(address);
    // Never on a connection kept from before, nor kept for later: it may lead to another program than the one that
    // has just proved itself.
    return pass === null ? null : { ...passHeader(pass), Connection: 'close' };
  };
  let stream: EventStream | undefined;
  // Said once for each follow, when the worker has greeted the stream: from then on a new need pings.
  let greeted = false;
  const listening = (address: string) => {
    if (!greeted) options.log(`notifications: listening to ${address}`);
    greeted = true;
  };
  const onEvent = (address: string, { name, data }: StreamEvent) => {
    if (name === 'board') listening(address);
    if (name !== 'need') return;
    const news = asNeed(data);
    if (news === undefined) options.log("the worker's need event is not one this app understands");
    else show(news);
  };
  const stop = () => {
    stream?.close();
    stream = undefined;
  };
  return {
    follow: (address) => {
      stop();
      greeted = false;
      // The stream opens itself again when it is lost.
      stream = openStream(
        address, { onEvent: (event) => onEvent(address, event), onLost: () => undefined }, undefined, known,
        () => headers(address),
      );
    },
    stop,
  };
}
