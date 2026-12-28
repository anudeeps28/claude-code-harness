// Keeps the reader's place: the keyboard stays on its control when a live board draws it somewhere else, and the
// scroll position and keyboard focus come back with a screen that was hidden.
import { useLayoutEffect, useRef } from 'react';

// A control that can be found again after being drawn anew carries this attribute.
const PLACE = 'data-place';

const placeOf = (element: Element | null): string | null => element?.getAttribute(PLACE) ?? null;

// Only when nothing else has the keyboard.
function focusAgain(place: string | null): void {
  if (place === null || document.activeElement !== document.body) return;
  const found = Array.from(document.querySelectorAll<HTMLElement>(`[${PLACE}]`)).find((e) => placeOf(e) === place);
  found?.focus({ preventScroll: true });
}

// `inSight` says whether the screen is shown.
export function useKeptPlace(inSight: boolean): void {
  const last = useRef<{ scroll: number; place: string | null }>({ scroll: 0, place: null });
  // Read while rendering: after the change is drawn, a control that moved has already lost the keyboard.
  const focused = placeOf(document.activeElement);

  useLayoutEffect(() => {
    if (inSight) focusAgain(focused);
  });

  useLayoutEffect(() => {
    if (!inSight) return undefined;
    if (last.current.scroll > 0) window.scrollTo(0, last.current.scroll);
    focusAgain(last.current.place);
    const onScroll = () => { last.current = { ...last.current, scroll: window.scrollY }; };
    const onFocus = (event: FocusEvent) => {
      last.current = { ...last.current, place: placeOf(event.target as Element) };
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('focusin', onFocus);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('focusin', onFocus);
    };
  }, [inSight]);
}
