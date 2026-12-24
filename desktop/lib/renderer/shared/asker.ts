// Asks one thing of the worker again and again: one request at a time, at most one every 250 ms, and once more
// after the one in flight when it was asked for meanwhile. So a late answer never overwrites a newer one, and a
// steady stream of events never keeps an answer from arriving.
const RETRY_MS = 2_000;
const EVERY_MS = 250;

export interface Asker {
  readonly request: () => void;
  // Drops what is waiting to be asked.
  readonly cancel: () => void;
  // Asks nothing ever again.
  readonly stop: () => void;
}

// `ask` resolves to true when it wants to be asked again after a while.
export function createAsker(ask: () => Promise<boolean>): Asker {
  let stopped = false;
  let asking = false;
  let again = false;
  let askedAt = -EVERY_MS;
  let next: ReturnType<typeof setTimeout> | undefined;

  const run = async (): Promise<void> => {
    asking = true;
    askedAt = Date.now();
    const retry = await ask();
    asking = false;
    if (stopped) return;
    if (retry) next = setTimeout(() => void run(), RETRY_MS);
    if (again) {
      again = false;
      request();
    }
  };
  const request = (): void => {
    if (stopped) return;
    if (asking) {
      again = true;
      return;
    }
    clearTimeout(next);
    const wait = askedAt + EVERY_MS - Date.now();
    if (wait > 0) next = setTimeout(() => void run(), wait);
    else void run();
  };
  const cancel = (): void => {
    clearTimeout(next);
    again = false;
  };

  return {
    request,
    cancel,
    stop: () => {
      stopped = true;
      cancel();
    },
  };
}
