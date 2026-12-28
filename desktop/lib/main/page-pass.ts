// Puts the worker's pass on the page's requests, below the page, which never sees it. A request to the worker waits
// for a proven pass and is not sent without one.
import type { WebRequest } from 'electron';
import { closingHeader, isWorkerRequest, mayRequest } from './requests.js';
import { withPass } from './worker-key.js';
import type { WorkerProof } from './worker-proof.js';

// The two streams of worker/README.md's Interface: when one ends, its worker may have ended.
const isStream = (url: string): boolean => /\/api\/events$|\/stream$/.test(new URL(url).pathname);

// A connection kept from before may lead to a program other than the worker that proved itself: one that answered,
// stopped listening and kept the socket. So before the first request with a new pass goes, the open ones are closed,
// once for all that wait for that pass.
function freshConnections(close: () => Promise<void>): (pass: string) => Promise<void> {
  let last: { readonly pass: string; readonly closed: Promise<void> } | undefined;
  return (pass) => {
    if (last?.pass === pass) return last.closed;
    const before = last;
    // Before the first pass nothing was sent to the worker, so there is no connection to close.
    const closed = before === undefined ? Promise.resolve() : close().catch((error: unknown) => {
      // The next request tries again.
      last = before;
      throw error;
    });
    last = { pass, closed };
    return closed;
  };
}

export function sendWorkerPass(
  webRequest: WebRequest, proof: WorkerProof, workerAddress: () => string | null, closeConnections: () => Promise<void>,
): void {
  const connectionsFor = freshConnections(closeConnections);
  // The pass each request under way was sent with, so that a late failure of an old one does not drop a newer pass.
  const sent = new Map<number, string>();
  const takeSent = (id: number): string | undefined => {
    const pass = sent.get(id);
    sent.delete(id);
    return pass;
  };
  webRequest.onBeforeSendHeaders((details, send) => {
    const { url, id, requestHeaders } = details;
    const worker = workerAddress();
    if (worker === null || !isWorkerRequest(url, worker)) {
      // The app's own address goes on. The worker's address may have changed since the request was let through.
      send(mayRequest(url, null) ? { requestHeaders } : { cancel: true });
      return;
    }
    proof.passFor(worker).then(async (pass) => {
      if (pass === null) return send({ cancel: true });
      await connectionsFor(pass);
      sent.set(id, pass);
      const headers = withPass(url, worker, requestHeaders, () => pass);
      send({ requestHeaders: { ...headers, ...closingHeader(url, worker) } });
    }).catch((error: unknown) => {
      console.error(`a request to the worker was not sent: ${String(error)}`);
      send({ cancel: true });
    });
  });
  webRequest.onCompleted((details) => {
    const pass = takeSent(details.id);
    if (pass !== undefined && (details.statusCode === 401 || isStream(details.url))) proof.drop(pass);
  });
  webRequest.onErrorOccurred((details) => {
    const pass = takeSent(details.id);
    if (pass !== undefined) proof.drop(pass);
  });
}
