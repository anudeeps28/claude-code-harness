// The header: home, search, Board or Focus, New feature and the theme button.
import { Button } from '../shared/Button.js';
import { Mark, MoonIcon, PlusIcon, SearchIcon, SunIcon } from '../shared/icons.js';
import { NotYet } from '../shared/NotYet.js';
import type { Theme } from '../shared/theme.js';
import './shell.css';

export type HomeScreen = 'board' | 'focus';

export interface HeaderProps {
  readonly searchKey: string;
  readonly theme: Theme;
  readonly home: HomeScreen;
  readonly onHome: () => void;
  readonly onScreen: (screen: HomeScreen) => void;
  readonly onToggleTheme: () => void;
}

const SCREENS: readonly (readonly [HomeScreen, string])[] = [['board', 'Board'], ['focus', 'Focus']];

export function Header({ searchKey, theme, home, onHome, onScreen, onToggleTheme }: HeaderProps) {
  return (
    <header className="header">
      <Button className="home" aria-label="Harness home" onClick={onHome}>
        <Mark />Harness
      </Button>
      <NotYet className="search">
        <SearchIcon />
        <span>Jump to, answer, or run…</span>
        <kbd>{searchKey}</kbd>
      </NotYet>
      <div className="screens" role="group" aria-label="Home screen">
        {SCREENS.map(([screen, label]) => (
          <Button key={screen} aria-pressed={home === screen} onClick={() => onScreen(screen)}>{label}</Button>
        ))}
      </div>
      <div className="header-end">
        <NotYet className="new-feature"><PlusIcon />New feature</NotYet>
        <Button
          className="theme"
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
        </Button>
      </div>
    </header>
  );
}
