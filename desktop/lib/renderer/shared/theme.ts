// The look of the app: theme, tone and density, the classes they set, and the theme choice kept in the
// page's own storage.
import { useLayoutEffect, useState } from 'react';

export type Theme = 'dark' | 'light';
export type Tone = 'modern' | 'soft';
export type Density = 'comfortable' | 'compact';

export interface Look {
  readonly theme: Theme;
  readonly tone: Tone;
  readonly density: Density;
}

const DEFAULT_LOOK: Look = { theme: 'dark', tone: 'modern', density: 'comfortable' };
const THEME_KEY = 'harness.theme';

export function lookClasses({ theme, tone, density }: Look): string {
  return [`t-${theme}`, tone === 'soft' ? 'tone-soft' : '', `density-${density}`].filter(Boolean).join(' ');
}

// Storage that cannot be read, or holds something else, gives the default look.
function loadLook(): Look {
  try {
    const theme = window.localStorage.getItem(THEME_KEY);
    return theme === 'light' || theme === 'dark' ? { ...DEFAULT_LOOK, theme } : DEFAULT_LOOK;
  } catch (error) {
    console.warn('The theme choice cannot be read:', error);
    return DEFAULT_LOOK;
  }
}

function saveTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch (error) {
    console.warn('The theme choice cannot be kept:', error);
  }
}

// The classes go on <html>, so that the page behind the app and its scrollbar take the theme too.
function applyLook(look: Look): void {
  document.documentElement.className = lookClasses(look);
}

// Before the first render, so that the wrong look is not shown first.
export function applyStoredLook(): void {
  applyLook(loadLook());
}

export function useLook(): { readonly look: Look; readonly toggleTheme: () => void } {
  const [look, setLook] = useState(loadLook);
  useLayoutEffect(() => applyLook(look), [look]);
  const toggleTheme = () => {
    const theme: Theme = look.theme === 'dark' ? 'light' : 'dark';
    saveTheme(theme);
    setLook({ ...look, theme });
  };
  return { look, toggleTheme };
}
