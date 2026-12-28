// The errors nobody caught, in the app's main process and in the page. The page has no way to send anything:
// it prints to its console, and Electron shows the main process that console.
import type { EventEmitter } from 'node:events';
import { errorText } from './log-filter.js';
import type { AppLog } from './log.js';

// The page's own mark. Only a console error that starts with it is kept whole.
const PAGE_MARK = 'Harness page error:';

export interface MainErrorOptions {
  readonly log: Pick<AppLog, 'write'>;
  // In the app, `process`.
  readonly process: Pick<EventEmitter, 'on'>;
  readonly windowOpen: () => boolean;
  // Used only when no window is open yet.
  readonly exit: (code: number) => void;
}

export function watchMainErrors({ log, process, windowOpen, exit }: MainErrorOptions): void {
  const caught = (error: unknown) => {
    log.write('app-error', {}, error);
    console.error(`an error nobody caught: ${errorText(error)}`);
    if (!windowOpen()) exit(1);
  };
  process.on('uncaughtException', caught);
  process.on('unhandledRejection', caught);
}

interface ConsoleMessage {
  readonly level: string;
  readonly message: string;
  readonly lineNumber: number;
  readonly sourceId: string;
}

// contents: the window's webContents.
export function watchPageErrors(contents: Pick<EventEmitter, 'on'>, log: Pick<AppLog, 'write'>): void {
  contents.on('console-message', ({ level, message, lineNumber, sourceId }: ConsoleMessage) => {
    if (level !== 'error') return;
    if (message.startsWith(PAGE_MARK)) return log.write('page-error', {}, message.slice(PAGE_MARK.length).trim());
    // Its text could quote a title or a plan, and the page's address holds what the page was told.
    log.write('page-error', { file: sourceId.split(/[?#]/)[0]!, line: lineNumber });
  });
  contents.on('render-process-gone', (_event: unknown, { reason, exitCode }: { reason: string; exitCode: number }) => {
    if (reason !== 'clean-exit') log.write('page-gone', { reason, 'exit-code': exitCode });
  });
}
