// The shell around every screen: header, project rail and the content, which the connection guards.
import { useState } from 'react';
import { Board } from './board/Board.js';
import { type BoardState, useBoard } from './board/useBoard.js';
import { ConnectionView, useShownState } from './connection/Connection.js';
import { useToldConnection } from './connection/useConnection.js';
import { systemName, wording } from './shared/platform.js';
import { useLook } from './shared/theme.js';
import { Header, type HomeScreen } from './shell/Header.js';
import { Rail } from './shell/Rail.js';

interface View {
  // 'run' is one feature's run; nothing opens it yet.
  readonly screen: 'home' | 'run';
  // Which home screen Home goes back to.
  readonly home: HomeScreen;
}

interface HomeBoardProps {
  readonly state: BoardState;
  readonly scope: string | null;
  // Whether the Board is the screen in front.
  readonly showing: boolean;
}

// The board, or why there is none although the worker answers.
function HomeBoard({ state: { board, problem }, scope, showing }: HomeBoardProps) {
  return (
    <>
      {problem !== undefined && (
        <p className="connection-box" data-board-problem role="status">The board cannot be read. Trying again. {problem}</p>
      )}
      {board !== undefined && showing && <Board board={board} scope={scope} />}
    </>
  );
}

export function App() {
  const connection = useToldConnection();
  const { look, toggleTheme } = useLook();
  const [view, setView] = useState<View>({ screen: 'home', home: 'board' });
  const { searchKey, projects } = wording(systemName());
  // The chosen project's id; null is all of them.
  const [scope, setScope] = useState<string | null>(null);
  const shown = useShownState(connection);
  const state = useBoard(shown === 'ready' ? connection.worker : undefined);
  const { board } = state;
  const goHome = () => setView({ ...view, screen: 'home' });
  const chooseProject = (id: string | null) => {
    setScope(id);
    goHome();
  };
  return (
    <div className="app">
      <Header
        searchKey={searchKey}
        theme={look.theme}
        home={view.home}
        {...(board === undefined ? {} : { needCount: board.columns.needsYou.length })}
        onHome={goHome}
        onScreen={(home) => setView({ screen: 'home', home })}
        onToggleTheme={toggleTheme}
      />
      <div className="app-body">
        <Rail
          title={projects}
          home={view.home}
          scope={scope}
          {...(board === undefined ? {} : { board })}
          onScope={chooseProject}
          onHome={goHome}
        />
        <main className="content">
          <ConnectionView {...connection} shown={shown}>
            <div data-screen={view.screen === 'home' ? view.home : view.screen}>
              <HomeBoard
                state={state}
                scope={scope}
                showing={view.screen === 'home' && view.home === 'board'}
              />
            </div>
          </ConnectionView>
        </main>
      </div>
    </div>
  );
}
