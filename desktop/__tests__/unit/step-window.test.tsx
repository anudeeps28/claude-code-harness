// Who is at the end of the session and who has left it, when rows go and come before any scroll event (story
// 6j2VRX4JVGrRFvMR). jsdom lays nothing out, so the page here has rows of one height, and its scroll place is taken
// back when the page gets shorter, as a browser does.
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useStepWindow } from '../../lib/renderer/run/useStepWindow.js';

const ROW = 52;
const WINDOW = 838;

let place = 0;
// What stands under the session column: nothing in a wide window.
let under = 0;

const columnHeight = () => document.querySelectorAll('.row').length * ROW;
const pageHeight = () => columnHeight() + under;

// The place on the page, never past its foot.
function scrollY(): number {
  place = Math.max(0, Math.min(place, pageHeight() - window.innerHeight));
  return place;
}

beforeEach(() => {
  place = 0;
  under = 0;
  vi.stubGlobal('innerHeight', WINDOW);
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(scrollY);
  vi.spyOn(window, 'scrollTo').mockImplementation(((_x: number, y: number) => { place = y; }) as typeof window.scrollTo);
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(pageHeight);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, -scrollY(), 700, columnHeight()));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Column({ steps, running }: { readonly steps: number; readonly running: boolean }) {
  const { start, end, list } = useStepWindow(steps);
  return (
    <div className="run-centre">
      <div ref={list}>{Array.from({ length: end - start }, (_, i) => <div key={start + i} className="row" />)}</div>
      {running && <div className="row" />}
    </div>
  );
}

// A session of 100 steps and a running row, opened at its end.
function openAtEnd() {
  const { rerender } = render(<Column steps={100} running />);
  expect(scrollY(), 'companion: it opens at the end').toBe(101 * ROW - WINDOW);
  return (steps: number, running: boolean) => rerender(<Column steps={steps} running={running} />);
}

test('in a wide window the page getting shorter is not taken for the person leaving the end (AC8)', () => {
  const draw = openAtEnd();
  draw(100, false);
  draw(101, false);
  expect(scrollY(), 'at the end after the step').toBe(101 * ROW - WINDOW);
  draw(101, true);
  expect(scrollY(), 'still followed').toBe(102 * ROW - WINDOW);
});

test('in a narrow window the end is followed while the running row goes and its step comes (AC8)', () => {
  under = 600;
  const draw = openAtEnd();
  draw(100, false);
  expect(scrollY(), 'at the end after the row went').toBe(100 * ROW - WINDOW);
  draw(101, false);
  expect(scrollY(), 'at the end after the step').toBe(101 * ROW - WINDOW);
});

test.each([['wide', 0], ['narrow', 600]])('in a %s window a scroll up as the running row goes is the person leaving (AC8)', (_name, below) => {
  under = below;
  const draw = openAtEnd();
  place -= 300;
  const read = place;
  draw(100, false);
  draw(101, false);
  expect(scrollY(), 'what is read stays').toBe(read);
});

// The window gets another height; the browser says so before any scroll event.
function resizeTo(height: number): void {
  vi.stubGlobal('innerHeight', height);
  window.dispatchEvent(new Event('resize'));
}

test.each([['wide', 0], ['narrow', 600]])('in a %s window someone at the end stays there when the window is resized (AC8)', (_name, below) => {
  under = below;
  openAtEnd();
  resizeTo(WINDOW - 300);
  expect(scrollY(), 'at the end of the lower window').toBe(101 * ROW - (WINDOW - 300));
  resizeTo(WINDOW);
  expect(scrollY(), 'at the end of the higher window').toBe(101 * ROW - WINDOW);
});

test.each([['wide', 0], ['narrow', 600]])('in a %s window someone who moved away is not taken to the end by a resize (AC8)', (_name, below) => {
  under = below;
  openAtEnd();
  place -= 300;
  const read = place;
  resizeTo(WINDOW - 15);
  resizeTo(WINDOW + 15);
  expect(scrollY(), 'what is read stays').toBe(read);
});
