// The bars that stay in sight on the run screen: the run bar, the tabs under it and the box below the session. What
// stays in view under the run bar is placed by its height, and a row reached by keyboard is scrolled clear of them
// all. The bars wrap with the window, so they are measured.
import { type RefObject, useLayoutEffect, useRef } from 'react';

const GAP = 4;

const heightOf = (run: HTMLElement, selector: string): number => run.querySelector<HTMLElement>(selector)?.offsetHeight ?? 0;

// The tabs, and the side columns where they stand beside the session, start under the run bar.
function place(run: HTMLElement): void {
  const top = `${heightOf(run, '.run-bar')}px`;
  run.querySelector<HTMLElement>('.run-tabs')?.style.setProperty('top', top);
  run.querySelectorAll<HTMLElement>('.run-stick').forEach((column) => {
    const stays = getComputedStyle(column).position === 'sticky';
    column.style.top = top;
    column.style.maxHeight = stays ? `calc(100vh - ${top})` : '';
  });
}

// Every control of the run's body but the bars' own. A side column that stays in sight is already placed clear of them.
function keepClear(run: HTMLElement, target: HTMLElement): void {
  if (target.closest('.run-body') === null || target.closest('.run-tabs, .run-foot') !== null) return;
  if (!target.matches(':focus-visible')) return;
  const column = target.closest('.run-stick');
  if (column !== null && getComputedStyle(column).position === 'sticky') return;
  // The tabs and the box below the session stand over their own column only.
  const centre = target.closest('.run-centre') !== null;
  target.style.scrollMarginTop = `${heightOf(run, '.run-bar') + (centre ? heightOf(run, '.run-tabs') : 0) + GAP}px`;
  target.style.scrollMarginBottom = `${(centre ? heightOf(run, '.run-foot') : 0) + GAP}px`;
  target.scrollIntoView({ block: 'nearest' });
}

export function useBars(): RefObject<HTMLDivElement | null> {
  const root = useRef<HTMLDivElement>(null);
  // After every drawing, as the tabs and the side columns come with the Feature's details.
  useLayoutEffect(() => {
    const run = root.current;
    // Without it nothing is laid out, so there is nothing to measure.
    if (run === null || typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(() => place(run));
    run.querySelectorAll('.run-bar, .run-body').forEach((part) => watch.observe(part));
    place(run);
    const onFocus = (event: FocusEvent) => keepClear(run, event.target as HTMLElement);
    run.addEventListener('focusin', onFocus);
    return () => {
      watch.disconnect();
      run.removeEventListener('focusin', onFocus);
    };
  });
  return root;
}
