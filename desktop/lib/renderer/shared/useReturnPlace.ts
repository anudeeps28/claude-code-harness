// Back from a Feature's run, the keyboard returns to the control that opened it.
import { useLayoutEffect, useRef } from 'react';

const PLACE = 'data-place';

// The places a control stands in, itself first: the next one out serves when the control itself has gone.
function placesOf(control: Element | null): readonly string[] {
  const place = control?.closest(`[${PLACE}]`) ?? null;
  return place === null ? [] : [place.getAttribute(PLACE) as string, ...placesOf(place.parentElement)];
}

// Returns what to call as a run is opened.
export function useReturnPlace(atHome: boolean): () => void {
  const opener = useRef<readonly string[]>([]);
  useLayoutEffect(() => {
    if (!atHome || opener.current.length === 0) return;
    const elements = Array.from(document.querySelectorAll<HTMLElement>(`[${PLACE}]`));
    const found = opener.current
      .map((place) => elements.find((element) => element.getAttribute(PLACE) === place))
      .find((element) => element !== undefined);
    opener.current = [];
    found?.focus();
  }, [atHome]);
  return () => {
    opener.current = placesOf(document.activeElement);
  };
}
