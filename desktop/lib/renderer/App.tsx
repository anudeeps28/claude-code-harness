// The shell around every screen: header, project rail and the content, which the connection guards.
import { useState } from 'react';
import type { Board as BoardData } from '../worker-client/index.js';
import { Board } from './board/Board.js';
import { MovedCards, useMarks } from './board/moved.js';
import { useShownCard } from './board/showCard.js';
import { useBoard } from './board/useBoard.js';
import { ConnectionView, useShownState } from './connection/Connection.js';
import { useToldConnection } from './connection/useConnection.js';
import { Focus, type FocusProps } from './focus/Focus.js';
import type { Kept } from './focus/place.js';
import { Run } from './run/Run.js';
import { OpenRun } from './shared/openRun.js';
import { Buttons, buttonsFor } from './shared/ActionButton.js';
import { systemName, wording } from './shared/platform.js';
import { useLook } from './shared/theme.js';
import type { Asked } from './shared/useAsked.js';
import { useKeptPlace } from './shared/useKeptPlace.js';
import { useReturnPlace } from './shared/useReturnPlace.js';
import { Header, type HomeScreen } from './shell/Header.js';
import { Rail } from './shell/Rail.js';

interface View {
  // 'run' is one feature's run.
  readonly screen: 'home' | 'run';
  // Which home screen Home goes back to.
  readonly home: HomeScreen;
  // Which run, as "<project>/<fid>", on the run screen.
  readonly run?: string;
}

interface HomeContentProps {
  readonly state: Asked<BoardData>;
  // The home screen in front; absent while another screen is.
  readonly screen?: HomeScreen;
  readonly focus: Omit<FocusProps, 'board'>;
}

// The home screen in front, or why there is no board although the worker answers.
function HomeContent({ state: { data: board, problem }, screen, focus }: HomeContentProps) {
  return (
    <>
      {problem !== undefined && (
        <p className="connection-box" data-board-problem role="status">The board cannot be read. Trying again. {problem}</p>
      )}
      {board !== undefined && screen === 'board' && <Board board={board} scope={focus.scope} />}
      {board !== undefined && screen === 'focus' && <Focus board={board} {...focus} />}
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
  // The decision Focus shows; kept while another screen is in front.
  const [kept, setKept] = useState<Kept | null>(null);
  const connected = useShownState(connection);
  const address = connected === 'ready' ? connection.worker : undefined;
  const state = useBoard(address);
  const { data: board } = state;
  // A lost stream is a lost connection, also while the worker still answers.
  const shown = state.stream === 'lost' ? 'reconnecting' : connected;
  const live = shown === 'ready' && state.stream === 'live';
  // A stream that never gave a board says so too, above the board that was asked for.
  const reconnecting = shown === 'reconnecting' || (shown === 'ready' && state.stream === 'failing');
  const marks = useMarks(board, JSON.stringify([view.screen, view.home, scope]));
  useKeptPlace(shown === 'ready' && board !== undefined);
  // After a click on a notification: the Board, with a filter taken off that does not show the card.
  const pointed = useShownCard(board, (card) => {
    setView({ screen: 'home', home: 'board' });
    if (scope === null || card?.project === scope) return;
    setScope(null);
    setKept(null);
  });
  const atHome = view.screen === 'home';
  const goHome = () => setView({ screen: 'home', home: view.home });
  const keepOpener = useReturnPlace(atHome);
  const chooseProject = (id: string | null) => {
    setScope(id);
    setKept(null);
    goHome();
  };
  const openRun = (run: string) => {
    keepOpener();
    setView({ screen: 'run', home: view.home, run });
  };
  const revisionOf = (run: string) => Math.max(state.touched?.[''] ?? 0, state.touched?.[run] ?? 0);
  const focus = { address, revision: state.revision, scope, kept, onKeep: setKept };
  return (
    <div className="app">
      <Header
        searchKey={searchKey}
        theme={look.theme}
        home={view.home}
        {...(live ? { link: 'live' as const } : reconnecting ? { link: 'reconnecting' as const } : {})}
        {...(board === undefined ? {} : { needCount: board.columns.needsYou.length })}
        onHome={goHome}
        onScreen={(home) => setView({ screen: 'home', home })}
        onToggleTheme={toggleTheme}
      />
      <div className="app-body">
        <Rail
          title={projects}
          home={view.home}
          atHome={atHome}
          scope={scope}
          {...(board === undefined ? {} : { board })}
          onScope={chooseProject}
          onHome={goHome}
        />
        <main className={atHome ? 'content' : 'content content-run'}>
          <ConnectionView {...connection} shown={shown}>
            <div data-screen={atHome ? view.home : view.screen} data-run={view.run}>
              <Buttons.Provider value={buttonsFor(address, board)}>
                <MovedCards.Provider value={{ ...marks, pointed }}>
                  <OpenRun.Provider value={openRun}>
                    <HomeContent state={state} {...(atHome ? { screen: view.home } : {})} focus={focus} />
                  </OpenRun.Provider>
                </MovedCards.Provider>
              </Buttons.Provider>
              {!atHome && view.run !== undefined && (
                <Run
                  key={view.run}
                  run={view.run}
                  homeName={view.home === 'board' ? 'Board' : 'Focus'}
                  board={board}
                  address={address}
                  revision={revisionOf(view.run)}
                  onBack={goHome}
                />
              )}
            </div>
          </ConnectionView>
        </main>
      </div>
    </div>
  );
}
