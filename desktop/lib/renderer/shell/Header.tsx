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
  // Whether the screen follows the worker; absent before it does.
  readonly link?: 'live' | 'reconnecting';
  // How many Features need you, over all projects; absent while there is no board.
  readonly needCount?: number;
  readonly onHome: () => void;
  readonly onScreen: (screen: HomeScreen) => void;
  readonly onToggleTheme: () => void;
}

const SCREENS: readonly (readonly [HomeScreen, string])[] = [['board', 'Board'], ['focus', 'Focus']];

function NeedPill({ count, onClick }: { readonly count: number; readonly onClick: () => void }) {
  return (
    <Button className={count > 0 ? 'need-pill need-pill-on' : 'need-pill'} onClick={onClick}>
      <span className={count > 0 ? 'dot dot-needs ask' : 'dot dot-done'} aria-hidden="true" />
      {count > 0 ? `${count} need you` : 'All clear'}
    </Button>
  );
}

// Prototype line 112.
function LinkState({ link }: { readonly link: NonNullable<HeaderProps['link']> }) {
  return (
    <span className="link-state">
      <span className={link === 'live' ? 'link-dot link-dot-on' : 'link-dot'} aria-hidden="true" />
      <span>{link === 'live' ? 'Live' : 'Reconnecting'}</span>
    </span>
  );
}

export function Header({ searchKey, theme, home, link, needCount, onHome, onScreen, onToggleTheme }: HeaderProps) {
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
        {link !== undefined && <LinkState link={link} />}
        <NotYet className="new-feature"><PlusIcon />New feature</NotYet>
        {needCount !== undefined && <NeedPill count={needCount} onClick={() => onScreen('board')} />}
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
