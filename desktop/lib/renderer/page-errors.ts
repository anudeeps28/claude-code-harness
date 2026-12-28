// Prints an error nobody caught with the page's own mark, which is how it reaches the app's log. The page
// sends nothing: Electron reads its console.
import { errorText } from '../main/log-filter.js';

const PAGE_MARK = 'Harness page error:';

export function printPageError(error: unknown): void {
  console.error(`${PAGE_MARK} ${errorText(error)}`);
}

// The browser would print the same error again, without the mark.
function printInstead(event: Event, error: unknown): void {
  event.preventDefault();
  printPageError(error);
}

export function watchUncaughtErrors(): void {
  window.addEventListener('error', (event) => printInstead(event, event.error ?? event.message));
  window.addEventListener('unhandledrejection', (event) => printInstead(event, event.reason));
}
