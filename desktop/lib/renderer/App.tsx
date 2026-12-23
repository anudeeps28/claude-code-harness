// The shell around every screen: header, project rail and the content, which the connection guards.
import { useState } from 'react';
import { Connection } from './connection/Connection.js';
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

export function App() {
  const connection = useToldConnection();
  const { look, toggleTheme } = useLook();
  const [view, setView] = useState<View>({ screen: 'home', home: 'board' });
  const { searchKey, projects } = wording(systemName());
  const goHome = () => setView({ ...view, screen: 'home' });
  return (
    <div className="app">
      <Header
        searchKey={searchKey}
        theme={look.theme}
        home={view.home}
        onHome={goHome}
        onScreen={(home) => setView({ screen: 'home', home })}
        onToggleTheme={toggleTheme}
      />
      <div className="app-body">
        <Rail title={projects} home={view.home} onHome={goHome} />
        <main className="content">
          <Connection {...connection}>
            <div data-screen={view.screen === 'home' ? view.home : view.screen} />
          </Connection>
        </main>
      </div>
    </div>
  );
}
