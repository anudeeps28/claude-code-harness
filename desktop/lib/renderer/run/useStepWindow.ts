// A run has tens of thousands of steps, so only a stretch of them is drawn. It follows the newest while the person
// is at the end of the session column (its steps, live line and composer); away from it, what is read stays where
// it is. In a narrow window more of the page stands below that column.
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const NEWEST = 300;
const MORE = 200;
const MOST = 600;
// How close to the end of the column still counts as being there, and how close to the stretch's edge loads more.
const AT_END = 40;
const EDGE = 600;

export interface StepWindow {
  readonly start: number;
  readonly end: number;
  readonly list: RefObject<HTMLDivElement | null>;
  readonly earlier: () => void;
  readonly later: () => void;
}

interface Anchor {
  readonly element: Element;
  readonly top: number;
}

// Where the session column ends on the page.
function columnEnd(list: HTMLDivElement | null): number {
  const column = list?.closest('.run-centre') ?? list;
  return column ? column.getBoundingClientRect().bottom + window.scrollY : 0;
}

// How far the page is scrolled when the column's end stands at the window's: 0 while the whole column is in sight.
const endOf = (list: HTMLDivElement | null): number => Math.max(0, columnEnd(list) - window.innerHeight);

// The column's end and the page's height, as they were last seen.
interface Seen {
  readonly end: number;
  readonly page: number;
}

const seenIn = (list: HTMLDivElement | null): Seen => ({ end: columnEnd(list), page: document.documentElement.scrollHeight });

// Whether what is read stands below the column: its end is above the middle of the window, or above the window's foot
// with the page at its own. In a wide window the column ends where the page does, so never.
function readsBelow({ end, page }: Seen, scrollY: number): boolean {
  const inSight = end - scrollY;
  if (inSight < window.innerHeight / 2) return true;
  return inSight < window.innerHeight - AT_END && scrollY + window.innerHeight >= page - 1;
}

// Whatever grew or went above what is read below the column would move it: the page goes along. An absolute place, so
// that it is not done twice where the browser has already moved the page.
function holdBelow(seen: Seen | null, now: Seen, scrollY: number): void {
  if (seen === null || now.end === seen.end || !readsBelow(seen, scrollY)) return;
  window.scrollTo(0, scrollY + now.end - seen.end);
}

// Whether the person has moved away from the end since the last look, by a scroll whose event may be still to come:
// up, or down past the column. Where the end itself went up, the browser takes the page back with it: that is not them.
function leftEnd(list: HTMLDivElement | null, before: number): boolean {
  const end = endOf(list);
  if (window.scrollY < Math.min(before, end) - AT_END) return true;
  return window.scrollY > before + AT_END && window.scrollY > end + AT_END;
}

// The first drawn row in sight, to hold it still while rows come and go above it.
function anchorIn(list: HTMLDivElement | null): Anchor | null {
  const rows = Array.from(list?.children ?? []);
  const element = rows.find((row) => row.getBoundingClientRect().bottom > 0);
  return element === undefined ? null : { element, top: element.getBoundingClientRect().top };
}

// Keeps the person's place at the end of the column, or below it. What it returns is asked after a scroll of theirs:
// whether they are at the end.
function usePlace(list: RefObject<HTMLDivElement | null>): () => boolean {
  const following = useRef(true);
  const scrolled = useRef(0);
  const seen = useRef<Seen | null>(null);

  // Whatever grew, the end stays in sight for who was there: judged by the last place seen, not by how far the end
  // is now.
  const keep = useCallback(() => {
    if (leftEnd(list.current, scrolled.current)) following.current = false;
    const to = following.current ? endOf(list.current) : 0;
    if (to > 0) window.scrollTo(0, to);
    else if (!following.current) holdBelow(seen.current, seenIn(list.current), scrolled.current);
    scrolled.current = window.scrollY;
    seen.current = seenIn(list.current);
  }, [list]);

  // After every drawing, and when the window is resized, which the browser says before any scroll event of it.
  useLayoutEffect(keep);
  useEffect(() => {
    window.addEventListener('resize', keep);
    return () => window.removeEventListener('resize', keep);
  }, [keep]);

  return useCallback(() => {
    scrolled.current = window.scrollY;
    seen.current = seenIn(list.current);
    following.current = Math.abs(window.scrollY - endOf(list.current)) <= AT_END;
    return following.current;
  }, [list]);
}

export function useStepWindow(length: number): StepWindow {
  // null while the newest are followed.
  const [from, setFrom] = useState<number | null>(null);
  const start = from === null ? Math.max(0, length - NEWEST) : Math.min(from, Math.max(0, length - 1));
  const end = from === null ? length : Math.min(length, start + MOST);
  const list = useRef<HTMLDivElement>(null);
  const anchor = useRef<Anchor | null>(null);

  const move = useCallback((to: number) => {
    anchor.current = anchorIn(list.current);
    setFrom(to);
  }, []);
  const earlier = useCallback(() => move(Math.max(0, start - MORE)), [move, start]);
  const later = useCallback(() => move(Math.min(Math.max(0, length - NEWEST), start + MORE)), [move, length, start]);

  useLayoutEffect(() => {
    const held = anchor.current;
    anchor.current = null;
    if (held === null || !held.element.isConnected) return;
    const moved = held.element.getBoundingClientRect().top - held.top;
    if (moved !== 0) window.scrollBy(0, moved);
  }, [start]);

  const atEnd = usePlace(list);

  useEffect(() => {
    const onScroll = () => {
      const following = atEnd();
      const box = list.current?.getBoundingClientRect();
      if (following && end === length) return setFrom(null);
      if (!following) setFrom((held) => held ?? start);
      if (box !== undefined && start > 0 && box.top > -EDGE) earlier();
      else if (box !== undefined && end < length && box.bottom < window.innerHeight + EDGE) later();
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    // A row that opens or closes moves the end; its toggle does not bubble, so it is heard on the way down.
    document.addEventListener('toggle', onScroll, true);
    return () => {
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('toggle', onScroll, true);
    };
  }, [start, end, length, earlier, later, atEnd]);

  return { start, end, list, earlier, later };
}
