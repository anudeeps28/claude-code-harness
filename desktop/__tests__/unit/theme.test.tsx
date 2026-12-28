// The classes that theme, tone and density set, and that the theme button's choice is kept.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from '../../lib/renderer/App.js';
import { type Density, lookClasses, type Theme, type Tone } from '../../lib/renderer/shared/theme.js';

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const words = (classes: string) => classes.split(/\s+/).filter(Boolean).sort();

test('theme, tone and density set their classes (AC6)', () => {
  const themes: [Theme, string][] = [['dark', 't-dark'], ['light', 't-light']];
  const tones: [Tone, string[]][] = [['modern', []], ['soft', ['tone-soft']]];
  const densities: [Density, string][] = [['comfortable', 'density-comfortable'], ['compact', 'density-compact']];
  for (const [theme, themeClass] of themes) {
    for (const [tone, toneClasses] of tones) {
      for (const [density, densityClass] of densities) {
        expect(words(lookClasses({ theme, tone, density })), `${theme} ${tone} ${density}`)
          .toEqual(words([themeClass, ...toneClasses, densityClass].join(' ')));
      }
    }
  }
});

// The one element that carries the theme.
function root(): Element {
  const roots = document.querySelectorAll('.t-dark, .t-light');
  expect(roots.length, 'one element carries the theme').toBe(1);
  return roots[0]!;
}

function themeButton(label: 'Switch to light mode' | 'Switch to dark mode'): HTMLElement {
  const button = document.querySelector<HTMLElement>(`header button[aria-label="${label}"]`);
  expect(button, `the button "${label}"`).not.toBeNull();
  return button!;
}

test('the theme choice survives a restart (AC6)', () => {
  const first = render(<App />);
  expect(words(root().className)).toEqual(expect.arrayContaining(['t-dark', 'density-comfortable']));
  expect(root().classList.contains('tone-soft'), 'the modern tone at first').toBe(false);
  fireEvent.click(themeButton('Switch to light mode'));
  expect(root().classList.contains('t-light')).toBe(true);
  first.unmount();

  const second = render(<App />);
  expect(root().classList.contains('t-light'), 'light again after a restart').toBe(true);
  fireEvent.click(themeButton('Switch to dark mode'));
  second.unmount();

  render(<App />);
  expect(root().classList.contains('t-dark'), 'and dark is kept too').toBe(true);
});

// The default look, and a theme button that still switches it.
function darkAndSwitches(): void {
  render(<App />);
  expect(words(root().className), 'the default look').toContain('t-dark');
  fireEvent.click(themeButton('Switch to light mode'));
  expect(words(root().className), 'the button still switches').toContain('t-light');
}

test('storage that throws gives the dark look and a working theme button (AC6)', () => {
  const refuse = () => { throw new Error('storage is not allowed'); };
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  darkAndSwitches();
  // Both were really tried, so the throwing storage is the one the app uses.
  expect(read).toHaveBeenCalled();
  expect(write).toHaveBeenCalled();
  expect(warned).toHaveBeenCalled();
});

test('a stored theme that is not one of the two gives the dark look and a working theme button (AC6)', () => {
  window.localStorage.setItem('harness.theme', 'purple');
  darkAndSwitches();
});
